"""ToolDispatcher —— 🔴 **整个设计里唯一不可插拔的那一层。**

引擎（进程内循环 / Node sidecar 里的 pi / 将来任何东西）对系统来说都是**不受信任的
建议者**：它只能提议调用某个工具，能不能真的落地由这里说了算。四道闸：

1. 权限码过滤——复用 `rbac_verify` 的判据（见 `core/permission.py`）
2. 数据范围继承——工具走 service 层，`jwt_auth_middleware` 已把当前用户写进
   `data_scope` 的 ContextVar，所以**什么都不用做就是对的**；反过来，
   任何地方图省事调 `bypass_data_scope()` 就会让受限用户通过 AI 看到全量数据
3. 二次确认——变更类工具先出预览 + 一次性令牌，用户点头才执行
4. 审计落库——**包括被拒绝的调用**

**为什么这层必须焊死在 Python 侧**：安全逻辑一旦下沉进引擎适配器，就会变成
"每接一个引擎写一遍"，而那正是 `common/security/AGENTS.md` 里反复出现的失败模式
（两套相似但独立的东西必然漂移），且漂移的表现是静默越权。
"""

import inspect
import json
import time
import uuid

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.common.data_change import data_change_source
from backend.common.enums import StatusType
from backend.common.exception.errors import BaseExceptionError
from backend.common.log import log
from backend.common.security.data_scope import scoped_to_user
from backend.core.conf import settings
from backend.database.redis import redis_client
from backend.plugin.mcp.core.permission import user_can, user_can_mutate
from backend.plugin.mcp.core.ports import RunContext, ToolCallRequest, ToolSchema, ToolSpec, service_of
from backend.plugin.mcp.core.registry import all_tools, get_tool, tools_in_domains
from backend.plugin.mcp.enums import ToolInvocationStatus
from backend.plugin.status import get_plugin_enable
from backend.utils.serializers import stringify_unsafe_ints

# 结果摘要落库/回给模型时的长度上限。工具可能返回几百行数据，
# 原样塞回对话历史会把上下文撑爆（而且下一轮还要再发一遍）。
_RESULT_MAX_CHARS = 4000


@dataclass(slots=True)
class DispatchOutcome:
    """一次分发的结果"""

    kind: Literal['ok', 'denied', 'failed', 'confirm_required']
    #  回给**模型**的内容（会进对话历史）
    payload: str
    # 回给**界面**的摘要（给人看）
    summary: str
    confirm_token: str | None = None
    preview: str | None = None
    perm: str | None = None
    duration_ms: int | None = None


def _redact(value: Any, _depth: int = 0) -> Any:
    """按 `OPERA_LOG_REDACT_KEYS` 递归打码。

    刻意复用操作日志那份**同一个配置**而不是另列一份：审计表本身不该变成泄露面，
    而"两份敏感字段清单"迟早有一份漏掉新加的字段。
    """
    if _depth > 6:
        return value
    if isinstance(value, dict):
        return {
            k: ('[REDACTED]' if k in settings.OPERA_LOG_REDACT_KEYS else _redact(v, _depth + 1))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact(v, _depth + 1) for v in value]
    return value


def _error_text(e: Exception) -> str:
    """给模型和用户看的失败原因。

    - 业务异常（`errors.BaseExceptionError`）的可读消息在 `.msg` 上，`str(e)` 可能是空串
    - pydantic 校验错误走全站同一套本地化（`localize_validation_errors`）。原来是 `str(e)`：
      「1 validation error for CreateDeptParam … For further information visit https://errors.pydantic.dev/…」
      整段英文连着链接一起出现在对话里（实测）
    - 工具里 `int(dept_id)` 失败是 `invalid literal for int() with base 10: 'abc'` —— 模型把 ID 填成了名字
    """
    if isinstance(e, ValidationError):
        from backend.common.exception.exception_handler import localize_validation_errors

        return '；'.join(
            f'{".".join(str(p) for p in err.get("loc") or ()) or "参数"} {err.get("msg")}'
            for err in localize_validation_errors(e)
        )
    if isinstance(e, ValueError) and str(e).startswith('invalid literal for int()'):
        return 'ID 格式不对：ID 是一串数字，请先用查询工具查到 ID 再调用'
    if isinstance(e, SQLAlchemyError):
        # 🔴 不能 `str(e)`（#372）：SQLAlchemy 的异常文本带 `[SQL: INSERT …] [parameters: ('研发部', '13800000000')]`，
        # 这句话会原样进工具结果（发给模型供应商）、确认卡片和 `ai_tool_invocation.error`。全文由调用方记进服务端日志
        orig = getattr(e, 'orig', None)
        if isinstance(orig, BaseExceptionError):
            # flush 里抛的业务异常（如雪花发号失败）被包成 StatementError，可读消息在里面那层
            return orig.msg
        if isinstance(e, IntegrityError):
            return '数据库拒绝了这次写入：违反唯一或关联约束，常见原因是已存在同名 / 同编码的记录'
        return '数据库操作失败，详情已记入服务端日志'
    if isinstance(e, TypeError):
        # 走到这里的 TypeError 是代码 bug，不是模型填错了参数（那种 `_argument_problem` 先拦下了）。
        # 原文（`dept_list() got an unexpected keyword argument …`）对模型和用户都没用，调用方已把堆栈记进日志（#498）
        return '工具内部出错，详情已记入服务端日志'
    return getattr(e, 'msg', None) or str(e) or type(e).__name__


class _SignatureMismatchError(TypeError):
    """实参和工具函数的签名对不上（`_invoke` 调用前 `bind` 出来的），和工具**内部**抛的 TypeError 分开"""


def _argument_problem(spec: ToolSpec, arguments: dict[str, Any]) -> str | None:
    """按工具声明的 JSON Schema 查必填项和多余项；类型 / 取值留给工具自己的校验"""
    schema = spec.parameters or {}
    properties = schema.get('properties') or {}
    missing = [name for name in schema.get('required') or () if name not in arguments]
    unknown = [name for name in arguments if properties and name not in properties]
    problems = []
    if missing:
        problems.append(f'缺少必填参数 {"、".join(missing)}')
    if unknown:
        problems.append(f'没有这些参数 {"、".join(unknown)}')
    return '；'.join(problems) or None


def _shape_error(spec: ToolSpec, arguments: dict[str, Any]) -> str | None:
    """按签名生成的模型校验类型 / 形状（#498）。只返回 `*_type` / `*_parsing` 类错误，取值范围的错误留给工具自己"""
    if spec.args_model is None:
        return None
    try:
        spec.args_model.model_validate(arguments)
    except ValidationError as e:
        if any(err['type'].endswith(('_type', '_parsing')) for err in e.errors()):
            return _error_text(e)
    return None


def _stringify(result: Any) -> str:
    """把工具返回值转成给模型看的字符串（截断，不是完整数据）"""
    if isinstance(result, str):
        text = result
    else:
        try:
            # 🔴 超出 JS 安全整数的 int 转成字符串（硬纪律 6，同 HTTP 接口的编码层）：工具里漏了一处 ID
            # （`dept_list` 嵌套的 `leader_id` 就漏过），接在后面的 JS 客户端 / 中枢解析时静默丢精度（#522）
            text = json.dumps(stringify_unsafe_ints(result), ensure_ascii=False, default=str)
        except (TypeError, ValueError):
            text = str(result)
    if len(text) > _RESULT_MAX_CHARS:
        return f'{text[:_RESULT_MAX_CHARS]}…（结果过长已截断，共 {len(text)} 字符）'
    return text


class ToolDispatcher:
    """工具可见性过滤 + 执行闸门 + 审计"""

    @staticmethod
    async def off_plugins(owners: set[str] | None = None) -> frozenset[str]:
        """带了工具、但现在被停用的插件（见 `ToolSpec.plugin`）。和 `PluginStatusChecker` 同一个判据；缓存丢了按启用算
        （检查器那边同样会把它修复成启用）。

        状态在 Redis 里、管理员随时能切，所以每次现查、不缓存；`visible_tools` 是同步的，由调用方查好传进去

        :param owners: 只查这几个；不传 = 所有带了工具的插件
        """
        owners = sorted(owners if owners is not None else {spec.plugin for spec in all_tools() if spec.plugin})
        infos = await redis_client.mget([f'{settings.PLUGIN_REDIS_PREFIX}:{p}' for p in owners]) if owners else []
        on = str(StatusType.enable.value)
        return frozenset(
            p for p, info in zip(owners, infos, strict=True) if get_plugin_enable(info, StatusType.enable.value) != on
        )

    def visible_tools(self, user: Any, off_plugins: frozenset[str] = frozenset()) -> list[ToolSpec]:
        """这个用户能看到哪些工具。`off_plugins` 是停用了的插件（`off_plugins()`），它们的工具整个不出现。

        🔴 **过滤发生在把工具清单交给引擎之前**——模型压根不知道存在它无权调用的工具。
        这不是为了省 token：让模型看见一个它调不动的工具，它会反复尝试并向用户解释
        "我没有权限"，而用户看到的是一个像是系统坏了的循环。
        """
        candidates = tools_in_domains(settings.MCP_TOOL_DOMAINS)
        caller_service = service_of(user)
        visible = []
        for spec in candidates:
            if spec.plugin in off_plugins:
                continue
            # 🔴 服务专用工具双向隔离（#517）：用户（含超管）看不到服务工具，服务身份只看得到自己的。
            # 服务身份没有角色，下面的权限码闸本来也过不了 —— 但不能指望它：`perm=None` 的工具（system_whoami 这类）
            # 对「有菜单的人」都可见，服务身份要是被当成普通用户判，换个形状就漏了
            if spec.service is not None or caller_service is not None:
                if spec.service == caller_service:
                    visible.append(spec)
                continue
            if not user_can(user, spec.perm):
                continue
            if spec.mutating and not spec.self_authorized and not user_can_mutate(user):
                continue
            visible.append(spec)
        return visible

    def visible_schemas(self, user: Any, off_plugins: frozenset[str] = frozenset()) -> list[ToolSchema]:
        """交给引擎的那一份：同 `visible_tools`，但去掉了可执行体（见 `ToolSchema`）"""
        return [spec.schema for spec in self.visible_tools(user, off_plugins)]

    async def dispatch(  # ruff: ignore[complex-structure]
        self,
        call: ToolCallRequest,
        ctx: RunContext,
        *,
        pre_approved: bool = False,
    ) -> DispatchOutcome:
        """执行一次**被提议的**工具调用。

        :param call: 引擎提议的调用
        :param ctx: 运行上下文（`ctx.user` 是真正的责任人）
        :param pre_approved: 是否已经过用户二次确认（走 `/mcp/confirm` 时为 True；
            旧路径 `/ai/chat/tools/confirm` 并存到 2.0）
        """
        started = time.perf_counter()
        spec = get_tool(call.name)

        # 模型给的工具名不可信：它会幻觉出不存在的工具。这不是异常，是一次失败的调用，
        # 要把失败**告诉模型**让它改口，而不是让整个对话 500。
        # 插件状态在这里现查（只查这个工具的）：清单是上一轮给的，确认令牌也可能是插件停用之前发的
        off = await self.off_plugins({spec.plugin}) if spec is not None and spec.plugin else frozenset()
        if spec is None or spec not in self.visible_tools(ctx.user, off):
            await self._audit(
                ctx, call, ToolInvocationStatus.DENIED, perm=None, error='工具不存在或无权调用', started=started
            )
            return DispatchOutcome(
                kind='denied',
                payload=f'工具 {call.name} 不存在或你没有调用它的权限。',
                summary=f'无权调用 {call.name}',
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        # 🔴 重新校验一次权限——绝不因为"它出现在可见清单里"就跳过。
        # 可见性是上一轮算的，而角色/菜单可能在这中间被改掉；更要紧的是：
        # 这条路径将来会被 sidecar 引擎直接打到，那时"可见清单"根本不在我们手上。
        # 服务专用工具没有权限码（`ai_tool` 不许声明），能不能调已经由上面的可见性按服务身份判过
        if spec.service is None and not user_can(ctx.user, spec.perm):
            await self._audit(ctx, call, ToolInvocationStatus.DENIED, perm=spec.perm, error='权限不足', started=started)
            return DispatchOutcome(
                kind='denied',
                payload=f'你没有执行 {spec.name} 所需的权限（{spec.perm}）。',
                summary='权限不足',
                perm=spec.perm,
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        # 参数形状先按工具自己声明的 schema 对一遍。不对的话直接调 handler / preview 拿到的是
        # `_preview_create() missing 2 required positional arguments: 'name' and 'code'` ——
        # 实测原样回给了模型和用户：Python 函数名对谁都没用，「缺少 name、code」才能让模型重填
        if problem := _argument_problem(spec, call.arguments):
            await self._audit(ctx, call, ToolInvocationStatus.FAILED, perm=spec.perm, error=problem, started=started)
            return DispatchOutcome(
                kind='failed',
                payload=f'参数不正确：{problem}。请按工具说明补齐后重新调用。',
                summary=f'{spec.name} 参数错误',
                perm=spec.perm,
                duration_ms=int((time.perf_counter() - started) * 1000),
            )
        # 类型也在调用前对一遍（#498）：必填 ID 传了 null / 传成数组时，工具里的 `int(role_id)` 抛的是 TypeError，
        # 而工具内部的 TypeError 现在按代码 bug 处理（记日志、回「工具内部出错」）—— 模型就没法据此改参数了
        # 只拦**类型 / 形状**不对的（`*_type` / `*_parsing`）；取值范围（枚举值不对之类）照旧交给工具自己报 ——
        # 工具的话更具体（「菜单类型只能是 …（内嵌页请在菜单管理里建）」），通用校验只会说「输入应为 …」
        shape_error = _shape_error(spec, call.arguments)
        if shape_error is not None:
            await self._audit(
                ctx, call, ToolInvocationStatus.FAILED, perm=spec.perm, error=shape_error, started=started
            )
            return DispatchOutcome(
                kind='failed',
                payload=f'参数不正确：{shape_error}。请按工具说明改正后重新调用。',
                summary=f'{spec.name} 参数错误',
                perm=spec.perm,
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        if spec.mutating:
            # 只读入口（MCP 第一版）：写操作要人确认，而外部客户端那一侧的「确认」我们验证不了
            # （客户端可以代答）。拦在这里而不是只拦在网关：以后加入口不用再记得这一条，且拒绝会进审计
            if ctx.read_only:
                await self._audit(
                    ctx,
                    call,
                    ToolInvocationStatus.DENIED,
                    perm=spec.perm,
                    error='只读入口不允许写操作',
                    started=started,
                )
                return DispatchOutcome(
                    kind='denied',
                    payload=f'{spec.name} 会改变系统数据，这个入口只开放查询；请到网页端操作。',
                    summary='只读入口',
                    perm=spec.perm,
                )
            if not spec.self_authorized and not user_can_mutate(ctx.user):
                await self._audit(
                    ctx, call, ToolInvocationStatus.DENIED, perm=spec.perm, error='非后台管理用户', started=started
                )
                return DispatchOutcome(kind='denied', payload='你不具备后台管理操作权限。', summary='无后台操作权限')

            # 写操作永远要本人确认（#314）。#514 之前网页对话里本人在场时可以用
            # `AI_CONFIRM_MUTATING_TOOLS = false` 免掉；对话删了，剩下的入口（MCP）都是替别人发起的，
            # `ctx.user_present` 不再有任何效果
            if not pre_approved:
                # 先预演再请人确认：预演就会失败的调用（部门不存在 / 不在你的数据范围 /
                # 同级重名…）不该先弹一张确认卡片，等人点了才报错
                try:
                    preview = await self._invoke(spec.preview, call, ctx) if spec.preview else None
                except Exception as e:
                    if isinstance(e, (SQLAlchemyError, TypeError)):
                        # `_error_text` 只给一句通用话，原文得留在日志里，不然没法查
                        log.exception(f'AI 工具 {spec.name} 预演失败')
                    reason = _error_text(e)
                    await self._audit(
                        ctx,
                        call,
                        ToolInvocationStatus.FAILED,
                        perm=spec.perm,
                        error=f'预演失败：{reason}',
                        started=started,
                    )
                    return DispatchOutcome(
                        kind='failed',
                        payload=f'无法执行：{reason}',
                        summary=f'{spec.name} 预演未通过',
                        perm=spec.perm,
                        duration_ms=int((time.perf_counter() - started) * 1000),
                    )
                if not preview:
                    safe_args = json.dumps(_redact(call.arguments), ensure_ascii=False)
                    preview = f'将执行：{spec.name}\n参数：{safe_args}'
                token = await self._stage_confirm(spec, call, ctx, preview)
                await self._audit(ctx, call, ToolInvocationStatus.PENDING_CONFIRM, perm=spec.perm, started=started)
                return DispatchOutcome(
                    kind='confirm_required',
                    payload='该操作会改变系统数据，已请用户确认；在用户确认前不要重复调用。',
                    summary=f'等待确认：{spec.name}',
                    confirm_token=token,
                    preview=preview,
                )

        task_count = len(ctx.background_tasks.tasks)
        try:
            # Flush and rollback the handler inside a savepoint before auditing its
            # outcome. A failed handler must not poison or partially commit the turn.
            async with ctx.db.begin_nested():
                result = await self._invoke(spec.handler, call, ctx)
                await ctx.db.flush()
        except Exception as e:
            del ctx.background_tasks.tasks[task_count:]
            if isinstance(e, _SignatureMismatchError) and not (spec.parameters or {}).get('properties'):
                # 工具不收参数、模型却传了（schema 是空的，`_argument_problem` 查不出多余项）：属于日常，回给它让它重填
                await self._audit(ctx, call, ToolInvocationStatus.FAILED, perm=spec.perm, error=str(e), started=started)
                return DispatchOutcome(
                    kind='failed',
                    payload=f'参数不正确：{e}',
                    summary=f'{spec.name} 参数错误',
                    perm=spec.perm,
                    duration_ms=int((time.perf_counter() - started) * 1000),
                )
            # 🔴 其余 TypeError 都是代码 bug（#498）：参数已经按工具 schema（从签名生成）查过了，剩下的是工具内部
            # 调错了函数之类。原来一律回「参数不正确」、不记日志：模型拿同样的参数重试到轮数上限，像模型笨、不像代码坏
            log.exception(f'AI 工具 {spec.name} 执行失败')
            reason = _error_text(e)
            await self._audit(ctx, call, ToolInvocationStatus.FAILED, perm=spec.perm, error=reason, started=started)
            return DispatchOutcome(
                kind='failed',
                payload=f'执行失败：{reason}',
                summary=f'{spec.name} 执行失败',
                perm=spec.perm,
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        payload = _stringify(result)
        await self._audit(ctx, call, ToolInvocationStatus.SUCCESS, perm=spec.perm, result=payload, started=started)
        return DispatchOutcome(
            kind='ok',
            payload=payload,
            summary=f'{spec.name} 执行成功',
            perm=spec.perm,
            duration_ms=int((time.perf_counter() - started) * 1000),
        )

    @staticmethod
    async def _invoke(fn: Callable[..., Awaitable[Any]], call: ToolCallRequest, ctx: RunContext) -> Any:
        """按签名注入 `db` / `ctx`，**在调用者的数据范围里**执行 handler 或 preview。

        🔴 行级数据权限由**这里**负责锚定，不依赖「中间件反正会设」。
        `_current_user` 为 None 时 `DataScopedCRUD` 不加任何过滤（= 看全部）——
        对 Celery / CLI 是对的，对「认证方式不是 JWT 的入口」就是静默越权。
        而 `set_current_user()` 全仓只有 `jwt_auth_middleware` 调：哪天接上
        API key / MCP / sidecar，忘了设就是受限用户通过 AI 拿到全量，没有任何现象。
        dispatch 是工具执行的**唯一**通路，在这里锚定 = 以后加入口不用再想这件事。
        预演也走这里：它读的是同一批数据，范围必须一致。
        """
        kwargs = dict(call.arguments)
        params = inspect.signature(fn).parameters
        if 'db' in params:
            kwargs['db'] = ctx.db
        if 'ctx' in params:
            kwargs['ctx'] = ctx
        try:
            inspect.signature(fn).bind(**kwargs)
        except TypeError as e:
            raise _SignatureMismatchError(str(e)) from e
        # 数据变更审计（#260）：AI 工具改的数据记成「AI 助手」来源，操作人是发起对话的人。
        # 操作人显式传：网页对话是流式响应，跑到这里时请求上下文可能已经收尾了
        ref = f'{ctx.channel} {call.name}' if ctx.channel else call.name
        with scoped_to_user(ctx.user), data_change_source('ai', ref, actor_id=getattr(ctx.user, 'id', None)):
            return await fn(**kwargs)

    async def _stage_confirm(self, spec: ToolSpec, call: ToolCallRequest, ctx: RunContext, preview: str) -> str:
        """把一次待确认的调用暂存到 Redis，返回一次性令牌。

        `channel` / `preview` 一起存：MCP 发起的写操作要在**网页**上确认，确认页得能
        读出「会变成什么」；执行时的审计也要还记得是哪个外部系统发起的。
        """
        # 🔴 带字母前缀：MCP 发起的写操作会把令牌放进网页链接（`/mcp/confirm?token=…`），而路由层对
        # search 值跑 JSON.parse（`apps/web/src/lib/search-params.ts`）。纯十六进制恰好只含数字和一个 e
        # 时（`123e4567…`）会被解析成数字，确认页拿到的令牌就不对了 —— 表现是一句查不出原因的「已过期」
        token = f'cf_{uuid.uuid4().hex}'
        await redis_client.set(
            f'{settings.MCP_CONFIRM_REDIS_PREFIX}:{token}',
            json.dumps(
                {
                    'tool': spec.name,
                    'arguments': call.arguments,
                    'user_id': str(ctx.user.id),
                    'conversation_id': None if ctx.conversation_id is None else str(ctx.conversation_id),
                    'channel': ctx.channel,
                    'preview': preview,
                    'pinned': ctx.pinned,
                },
                ensure_ascii=False,
            ),
            ex=settings.MCP_CONFIRM_TOKEN_EXPIRE_SECONDS,
        )
        return token

    async def _audit(
        self,
        ctx: RunContext,
        call: ToolCallRequest,
        status: ToolInvocationStatus,
        *,
        perm: str | None,
        result: str | None = None,
        error: str | None = None,
        started: float,
    ) -> None:
        """落一行审计。

        🔴 审计失败不能把业务也带崩：这里吞掉异常只记日志。
        代价是极端情况下会丢审计——但让一次数据库抖动把正在进行的对话整个打断，
        对用户是更糟的失败方式，而且丢的那条审计本来也写不进去。

        🔴 **光吞异常不够，必须放进 SAVEPOINT。** flush 失败之后 SQLAlchemy 会把
        整个事务标成待回滚，同一会话上后面的每个查询都是 `PendingRollbackError` ——
        吞掉的只是这一次的异常，这一轮对话里后面所有工具都「执行失败」。
        `begin_nested` 让失败只回滚审计这一行（`tests/test_ai_audit.py`，实测修复前红）。
        """
        from backend.plugin.mcp.crud.crud_tool_invocation import ai_tool_invocation_dao

        try:
            async with ctx.db.begin_nested():
                await ai_tool_invocation_dao.create(
                    ctx.db,
                    conversation_id=ctx.conversation_id,
                    user_id=ctx.user.id,
                    tool_name=call.name,
                    status=status.value,
                    params_redacted=json.dumps(_redact(call.arguments), ensure_ascii=False),
                    result_summary=result,
                    permission_code=perm,
                    error=error,
                    duration_ms=int((time.perf_counter() - started) * 1000),
                    channel=ctx.channel,
                )
        except Exception:
            log.exception('AI 工具审计落库失败（不影响本次调用结果）')


tool_dispatcher = ToolDispatcher()
