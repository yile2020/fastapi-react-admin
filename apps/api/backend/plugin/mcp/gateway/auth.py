"""MCP 网关的鉴权。两种凭证，按 Bearer 的形状分流：

- **委托 JWT**（#516，三段、带点）：agent 中枢代表**当前登录的那个人**现场签的短时令牌，见 `_authenticate_delegated`
- **M2M 凭据**（`fra_mcp_` 开头，不含点）+ `X-Acting-User`：服务账号 / 无人值守场景，下面这段说的都是它

🔴 **M2M 的代理用户是对方声明的，我们只能信到「这个凭据被允许代表谁」为止。** 所以：

- 每个外部系统一份凭据，**长在能力开放的应用上**（#515：`open_app` 的 `mcp_*` 列，「能力开放 → 应用管理」里开通），
  **只存 sha256**。应用停用 / 过期 / MCP 停用，令牌都即刻失效；限流额度用应用的那一份
- 每份凭据带一张 `act_as` 白名单：只能代表名单里的用户（`"*"` = 任何普通用户）
- **默认不能代表超管**（`allow_superuser` 显式打开才行）—— 超管绕过一切权限码和数据范围，
  一份泄露的凭据 + `X-Acting-User: admin` 就是整个系统
- 可选的 `tools` 白名单：只能**收窄**，不能放大 —— 声明的用户自己没权限的工具照样看不到
- 用户本身走和 JWT 完全相同的 `get_jwt_user()`：账号停用 / 部门停用 / 角色全停用，
  在网页上登不进来的人，经 MCP 也代表不了
- 凭据停用 / 删除 / 换令牌即刻生效：每个请求都按哈希现查，不缓存

**服务身份**（#517）：配置里点名的那一份 M2M 凭据（`WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT`）是外部审核引擎，
它**不代表任何用户**：身份是 `ServicePrincipal`，只能调 `service` 对得上的工具（dispatcher 双向隔离），
带了 `X-Acting-User` 直接 400 —— 一份凭据要么是服务、要么代表人，不能两样都是：凭据上带着 `act_as` / `allow_superuser`
的话直接 403（点名一换它就成了能代表这些人的普通凭据）。只有超管能管它，由 service 层按点名的标识判
"""

import json

from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import jwt

from pydantic import BaseModel
from sqlalchemy import select, update

from backend.common.enums import StatusType
from backend.common.exception import errors
from backend.common.security.data_scope import bypass_data_scope
from backend.common.security.jwt import get_jwt_user
from backend.core.conf import MCP_DELEGATED_CHANNEL_PREFIX, McpDelegationIssuer, settings
from backend.database.db import async_db_session
from backend.database.redis import redis_client
from backend.plugin.mcp.core.ports import REVIEW_ENGINE_SERVICE, ServicePrincipal
from backend.plugin.mcp.gateway.tokens import hash_token
from backend.plugin.status import get_plugin_enable
from backend.utils.timezone import timezone

ACTING_USER_HEADER = 'x-acting-user'
# 委托令牌 iat / exp 容许的时钟偏差（秒）。中枢和本系统不在一台机器上，差几秒很正常
DELEGATION_LEEWAY_SECONDS = 30
# `McpClient.id` 的前缀：channel 由 `mcp:<id>` 拼出来，正好是 `mcp:delegated:<iss>`
_DELEGATED_ID_PREFIX = MCP_DELEGATED_CHANNEL_PREFIX.removeprefix('mcp:')


def service_for_client(client_id: str) -> str | None:
    """这份 M2M 凭据是不是某个服务身份。按配置点名（不往凭据表加列：凭据管理在 #515 里要挪位置）"""
    engine = settings.WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT.strip()
    return REVIEW_ENGINE_SERVICE if engine and client_id == engine else None


class McpClient(BaseModel):
    """一个外部系统的凭据（从应用的 `mcp_*` 列投影出来，只带鉴权要用的字段）。

    `id` 是凭据标识（`mcp_client_id`），审计 channel 是 `mcp:<id>`：#515 迁移时原样搬过来，对接方和按它配的地方都不用改
    """

    id: str
    act_as: list[str]
    allow_superuser: bool = False
    allow_write: bool = False
    tools: list[str] | None = None
    rate_per_minute: int | None = None

    @property
    def effective_rate(self) -> int:
        return self.rate_per_minute or settings.MCP_RATE_PER_MINUTE

    def may_act_as(self, username: str) -> bool:
        return '*' in self.act_as or username in self.act_as

    def allows_tool(self, name: str) -> bool:
        return self.tools is None or name in self.tools


@dataclass(frozen=True, slots=True)
class McpPrincipal:
    """一次 MCP 请求的身份：哪个系统、代表谁"""

    client: McpClient
    user: Any

    @property
    def channel(self) -> str:
        return f'mcp:{self.client.id}'


class McpAuthError(Exception):
    """鉴权失败。`status` 是 HTTP 状态码，`message` 回给调用方（不带内部细节）"""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


# 最近使用时间只为「发现不再用的凭据」服务，精确到分钟足够；
# 每个请求都写一次的话，一个高频调用方就是一个高频写库的来源
_LAST_USED_RESOLUTION = timedelta(minutes=1)


async def _load_client(token: str) -> McpClient | None:
    """按令牌哈希查一份**能用**的凭据，顺手记一笔最近使用时间。

    能用 = 应用没删、应用启用、没过期、MCP 开着（#515：前三样是应用这一份，开放接口也认）。
    直接按哈希等值查（走索引）：比对的是哈希，响应时间泄露不出明文的任何信息。
    """
    from backend.plugin.open.model import OpenApp

    async with async_db_session() as db:
        row = await db.scalar(
            select(OpenApp).where(
                OpenApp.mcp_token_sha256 == hash_token(token),
                OpenApp.mcp_enabled == True,  # ruff: ignore[true-false-comparison]
                OpenApp.status == 1,
                OpenApp.deleted == 0,
            )
        )
        now = timezone.now()
        if row is None or (row.expire_time is not None and row.expire_time <= now):
            return None
        if row.mcp_last_used_time is None or now - row.mcp_last_used_time >= _LAST_USED_RESOLUTION:
            await db.execute(update(OpenApp).where(OpenApp.id == row.id).values(mcp_last_used_time=now))
            await db.commit()
        return McpClient(
            id=row.mcp_client_id,
            act_as=json.loads(row.mcp_act_as or '[]'),
            allow_superuser=row.mcp_allow_superuser,
            allow_write=row.mcp_allow_write,
            tools=json.loads(row.mcp_tools) if row.mcp_tools else None,
            rate_per_minute=row.rate_per_minute,
        )


async def _resolve_user(username: str) -> Any:
    from backend.app.admin.crud.crud_user import user_dao

    # 「这个人是谁」不是展示数据，按可见范围过滤会自锁（同 jwt.get_jwt_user 的豁免）
    with bypass_data_scope():
        async with async_db_session() as db:
            row = await user_dao.get_by_username(db, username)
    # 🔴 再比一次原值：MySQL / SQL Server 的默认排序规则大小写不敏感，`ZhangSan` 会查到 `zhangsan`。
    # 白名单 / 委托令牌点名的是前者，代表的却是后者 —— 一个没被点名的人（PG 区分大小写，测不出来）
    if row is None or row.username != username:
        return None
    try:
        return await get_jwt_user(row.id)
    except errors.BaseExceptionError:
        # 账号 / 部门 / 角色停用 —— 和网页登录同一套判据
        return None


async def authenticate(headers: Any) -> McpPrincipal:
    """从请求头解析出身份；任何一步不通过都抛 `McpAuthError`"""
    if not settings.MCP_ENABLED:
        raise McpAuthError(404, 'MCP 网关未开启')
    # 🔴 网关是 `hooks.py` 直接挂在主应用上的 Route，不经过插件路由那道 `PluginStatusChecker`：
    # 不在这里判，插件管理里停用了 MCP 插件，外部系统照样能调工具（要等重启才没有这条 Route）。
    # 看的是 **mcp** 插件（#513 之前看 ai）：停用网页对话不该把外部系统的接入一起关掉
    plugin_info = await redis_client.get(f'{settings.PLUGIN_REDIS_PREFIX}:mcp')
    if get_plugin_enable(plugin_info, StatusType.enable.value) != str(StatusType.enable.value):
        raise McpAuthError(404, 'MCP 插件已停用')

    scheme, _, token = (headers.get('authorization') or '').partition(' ')
    token = token.strip()
    if scheme.lower() != 'bearer' or not token:
        raise McpAuthError(401, '缺少凭据（Authorization: Bearer <token>）')

    # M2M 令牌是 `fra_mcp_` + urlsafe base64，不会有点；JWT 恰好三段
    if token.count('.') == 2:
        return await _authenticate_delegated(token, headers)

    return await _authenticate_m2m(token, headers)


async def _authenticate_m2m(token: str, headers: Any) -> McpPrincipal:
    """M2M 凭据 + `X-Acting-User`；点名成服务身份的那份不代表任何人（见模块说明）"""
    client = await _load_client(token)
    if client is None:
        # 不区分「令牌不对」和「凭据已停用」：区分了就告诉了持有旧令牌的人「这把曾经有效」
        raise McpAuthError(401, '凭据无效')

    username = (headers.get(ACTING_USER_HEADER) or '').strip()
    service = service_for_client(client.id)
    if service is not None:
        # 🔴 服务凭据不代表任何人：带了代理用户多半是接错了凭据，不猜它想干什么
        if username:
            raise McpAuthError(400, f'这个凭据是服务身份（{service}），不代表任何用户，不要带 {ACTING_USER_HEADER}')
        # 🔴 服务身份的凭据不能带任何代表人的配置（#517 评审）：带着「可代表的人 / 可代表超管」的话，
        # 配置里的点名一清空或换掉，这份凭据就成了能代表这些人的普通凭据（复现过：以 admin 身份调 11 个工具）。
        # 「只有超管能管它」由 service 层按点名的标识判，不再借这个勾
        # （`plugin/open/service/mcp_guard.py: check_review_engine_manageable`）
        if client.act_as or client.allow_superuser:
            raise McpAuthError(
                403,
                '审核引擎凭据不能带「可代表的用户」或「允许代表超级管理员」，否则不认：'
                '在应用管理的 MCP 设置里清空、关掉',
            )
        return McpPrincipal(client=client, user=ServicePrincipal(service=service, client_id=client.id))
    if not username:
        raise McpAuthError(400, f'缺少代理用户（{ACTING_USER_HEADER} 请求头）')
    # 不区分「用户不存在」和「不在白名单里」：区分了就成了一个枚举用户名的口子
    if not client.may_act_as(username):
        raise McpAuthError(403, '这个凭据不能代表该用户')

    user = await _resolve_user(username)
    if user is None:
        raise McpAuthError(403, '这个凭据不能代表该用户')
    if user.is_superuser and not client.allow_superuser:
        raise McpAuthError(403, '这个凭据不能代表超级管理员')

    return McpPrincipal(client=client, user=user)


def delegation_issuer_problems() -> list[str]:
    """签发方配置里 `tools` 白名单的问题（同 M2M 凭据保存时 `mcp_client_service._check` 的两条）。

    - 拼错的工具名 → 那个工具对谁都永远不出现，看起来像「权限不够」
    - 没开 `allow_write` 却放了写工具 → 入口只读，放进去也调不了，却让人以为能调

    配置在 `.env` 里、没有「保存」那一步可以拦，所以启动时核一遍、打错误日志
    （不拦启动：一个签发方配错不该把整个系统带下去）
    """
    from backend.plugin.mcp.core.registry import get_tool, load_builtin_tools

    load_builtin_tools()
    problems = []
    for iss, issuer in settings.MCP_DELEGATION_ISSUERS.items():
        names = issuer.tools or []
        unknown = [name for name in names if get_tool(name) is None]
        if unknown:
            problems.append(f'签发方 {iss} 的 tools 里有不存在的工具：{"、".join(unknown)}')
        mutating = [name for name in names if (tool := get_tool(name)) is not None and tool.mutating]
        if mutating and not issuer.allow_write:
            problems.append(f'签发方 {iss} 没开 allow_write，tools 里的写工具调不了：{"、".join(mutating)}')
    return problems


def _verification_key(issuer: McpDelegationIssuer) -> str:
    """验签用的密钥。现在是 HS256 共享密钥；以后接 JWKS 只改这里（按 `kid` 取公钥）"""
    return issuer.secret


def _verify_delegation(token: str) -> tuple[str, McpDelegationIssuer, dict[str, Any]]:
    """验签 + 校验声明，→ (签发方, 它的配置, 声明)。任何一步不过都是同一句 401。

    🔴 一律只回「委托令牌无效」，不说是过期、签名错还是 aud 错：说清楚了就是在帮伪造的人调试
    """
    invalid = McpAuthError(401, '委托令牌无效')
    try:
        # 先不验签读出 iss，才知道用哪一份密钥 —— 读出来的东西只用来查表，查不到就拒
        iss = jwt.decode(token, options={'verify_signature': False}).get('iss')
    except jwt.PyJWTError:
        raise invalid from None
    issuer = settings.MCP_DELEGATION_ISSUERS.get(iss) if isinstance(iss, str) else None
    if issuer is None:
        raise invalid
    try:
        claims = jwt.decode(
            token,
            _verification_key(issuer),
            # 🔴 算法钉死在签发方的配置上，不信令牌头里的 alg（`none` / 拿公钥当 HMAC 密钥那一类）
            algorithms=[issuer.algorithm],
            audience=settings.MCP_DELEGATION_AUDIENCE,
            issuer=iss,
            leeway=DELEGATION_LEEWAY_SECONDS,
            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub']},
        )
    except jwt.PyJWTError:
        raise invalid from None
    exp, iat = claims['exp'], claims['iat']
    # 🔴 PyJWT 只看 `int(exp)` 转不转得过去：`"1796802330"` 这种数字字符串照样放行，下面一减就 TypeError → 500。
    # RFC 7519 要求是 NumericDate（数），不是数就按无效令牌拒
    if not all(isinstance(v, int | float) and not isinstance(v, bool) for v in (exp, iat)):
        raise invalid
    # 🔴 有效期上限看的是签发方**签了多长**，不是「现在还剩多久」：一张签了一天的令牌，
    # 在前 5 分钟里用也要拒 —— 否则签发方把有效期配长了，这边一点察觉都没有
    if exp - iat > settings.MCP_DELEGATION_MAX_TTL_SECONDS:
        raise invalid
    return iss, issuer, claims


async def _authenticate_delegated(token: str, headers: Any) -> McpPrincipal:
    """委托 JWT：中枢替当前登录的人签的短时令牌（#516）。

    - `sub` = **本系统的用户名**（暂无统一登录，两边账号名靠人工对齐 —— 风险见 `plugin/mcp/README.md`）。
      对不上直接 401，**不自动建用户**
    - 用户照样走 `get_jwt_user()`：停用账号 / 部门 / 角色全停用都代表不了
    - 超管默认挡（签发方配置 `allow_superuser` 显式打开才行）
    - 写操作和 M2M 一样只预演 + 网页确认：`server.py` 对两种凭证都置 `user_present=False`
    """
    iss, issuer, claims = _verify_delegation(token)
    username = claims['sub'].strip()
    # 委托令牌已经说了是谁，再带一个不一样的 X-Acting-User 多半是中枢那边接错了线 —— 不猜信哪个
    declared = (headers.get(ACTING_USER_HEADER) or '').strip()
    if declared and declared != username:
        raise McpAuthError(400, f'{ACTING_USER_HEADER} 与委托令牌里的用户不一致')

    user = await _resolve_user(username) if username else None
    if user is None:
        # 不存在和停用说同一句话：区分了就成了一个枚举用户名的口子
        raise McpAuthError(401, '委托令牌里的用户在本系统中不存在或已停用')
    if user.is_superuser and not issuer.allow_superuser:
        raise McpAuthError(403, '委托令牌不能代表超级管理员')

    return McpPrincipal(
        client=McpClient(
            id=f'{_DELEGATED_ID_PREFIX}{iss}',
            act_as=[username],
            allow_superuser=issuer.allow_superuser,
            allow_write=issuer.allow_write,
            tools=issuer.tools,
            rate_per_minute=issuer.rate_per_minute,
        ),
        user=user,
    )
