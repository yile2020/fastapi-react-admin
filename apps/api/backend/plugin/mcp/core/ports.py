"""工具层的核心类型（#513 从 `plugin/ai/core/ports.py` 搬来）。

🔴 **这个文件不许 import 任何调用方**（MCP 网关、以后的别的入口）。它是那条"接缝"本身：
入口和工具只通过这里的类型互相认识，入口（谁来调）不拿工具的可执行体，工具不知道是谁在调。
网页对话引擎的端口（`AgentRuntimePort`）#514 跟对话一起删了，这里本来就不依赖它。
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTasks

#: 每个写工具的描述末尾都补这一句（`ToolSpec.schema`）。原来每个工具各写一句「会先请用户确认再执行」：
#: 那是网页对话的说法，接 MCP 的中枢读到会以为调用一次就办完了（#522）
NEEDS_CONFIRM = (
    '不会立刻执行：先返回预演，由被代表的用户本人确认后才执行（经 MCP 调用会拿到一个网页确认链接，把它交给那个人）'
)


@dataclass(frozen=True, slots=True)
class ToolSchema:
    """交给引擎的工具描述——**纯数据，没有可执行体**。

    🔴 引擎只能拿到这个，拿不到 `ToolSpec`。原来端口收的是带 `handler` 的
    `ToolSpec`，「引擎只是建议者」就只是一句约定：pydantic-ai spike 实测，
    适配器里写一句 `Tool(spec.handler)` 框架就直接执行了，权限码 / 二次确认 /
    审计全部跳过，不报任何错。现在引擎手上没有能执行的东西，想执行只能
    提议一个 `ToolCallRequest` 交给 `tool_dispatcher.dispatch()`。
    守卫：`tests/test_ai_security.py::TestEnginesNeverHoldExecutables`。

    翻译成 OpenAI function schema / pydantic-ai 的 `ToolDefinition` / MCP tool
    是各个引擎适配器的责任。
    """

    name: str
    description: str
    parameters: dict[str, Any]
    mutating: bool = False
    """给引擎 / 入口做展示用（如 MCP 的 `readOnlyHint`）。**安全判定不看它**，看 dispatcher。"""


@dataclass(frozen=True, slots=True)
class ToolSpec:
    """一个工具的完整描述——**与用哪个引擎无关**，且**只在 dispatcher 手里**。

    工具作者只写这个（经 `@ai_tool`）；交给引擎的是它的 `schema` 投影。
    """

    name: str
    description: str
    parameters: dict[str, Any]
    """JSON Schema（object）。由 `registry` 从函数签名自动推断，不手写。"""

    handler: Callable[..., Awaitable[Any]]
    domain: str
    """所属工具域，对应 `MCP_TOOL_DOMAINS`。整域可开关。"""

    perm: str | None = None
    """权限码。`None` = 不要求业务权限（仅限**不读业务数据**的工具，如健康检查）。"""

    mutating: bool = False
    """是否会改变系统状态。`True` 的工具走二次确认，且额外要求 `is_staff`。"""

    self_authorized: bool = False
    """写操作的授权**由业务自己判定**，不要求 `is_staff`（只对 `mutating=True` 有意义）。

    给审批这类「普通员工本来就能做」的写操作用：审批中心的接口刻意不走 RBAC（挂了的话非员工连「同意」都点不了），
    能不能做由能力信封判。照搬 `is_staff` 那道闸，就成了「只有员工能在对话里审批」。
    🔴 声明了它的工具**自己**必须把授权判完（审批走 `execute()` 的能力信封），dispatcher 不再替它兜 ——
    所以只给登记过的工具开（`test_ai_security.py::test_self_authorized_tools_are_an_explicit_list`）。"""

    preview: Callable[..., Awaitable[str]] | None = None
    """变更类工具的**预演**：入参同 handler（`db` / `ctx` 同样注入），只读不写，
    返回给人看的「会变成什么」。抛异常 = 这次调用在请人确认之前就被拒掉。"""

    plugin: str | None = None
    """工具是哪个**别的**插件带来的（registry 按模块路径 `backend.plugin.<插件>.ai_tools` 填；AI 插件自己的是 `None`）。

    🔴 插件被停用时它的工具要一起消失：停用只拦得住插件自己的路由（`PluginStatusChecker`），
    而工具是 AI 插件直接调的 —— 原来停用了审批插件，对话里照样能同意 / 驳回 / 转交。
    dispatcher 按这个字段查插件状态（`ToolDispatcher.off_plugins`）"""

    wants_db: bool = False
    """handler 是否声明了 `db` 参数（由 registry 检测，dispatcher 据此注入会话）。"""

    wants_ctx: bool = False
    """handler 是否声明了 `ctx` 参数。

    要算数据范围（`filter_data_permission_for_user`）的工具必须声明它——
    数据范围是**按调用者**算的，拿不到 user 就只能退化成"看全部"，
    而那正是最不该静默发生的事。"""

    service: str | None = None
    """🔴 **服务专用工具**：只给这个服务身份（`ServicePrincipal.service`）用（#517，审核引擎）。

    可见性是**双向隔离**的（`ToolDispatcher.visible_tools`）：带 `service` 的工具任何用户（包括超管）都看不到、调不了；
    服务身份反过来只看得到自己那几个，别的工具一个都没有。服务身份没有角色、没有权限码，
    数据范围按它算是「什么都看不到」—— 授权完全由工具自己判（审核引擎：只碰「请求了外部审核、还在等结论」的那一单）"""

    args_model: type[BaseModel] | None = None
    """按签名生成的参数模型，dispatcher 调用前拿它校验一遍类型（#498）。不收参数的工具为 `None`。

    只校验、不替换实参：工具照旧收模型传来的原值（数字 ID 由工具自己转），校验只为让「传了 null / 传成数组」
    在调用前就回「参数不正确」，而不是在工具里 `int(None)` 抛 TypeError、被当成代码 bug。"""

    @property
    def schema(self) -> ToolSchema:
        """去掉可执行体的投影 —— 引擎 / MCP 客户端能看到的只有这些。写工具的描述末尾统一补上「怎么确认」（#522）"""
        description = f'{self.description.rstrip("。")}。{NEEDS_CONFIRM}' if self.mutating else self.description
        return ToolSchema(name=self.name, description=description, parameters=self.parameters, mutating=self.mutating)


@dataclass(frozen=True, slots=True)
class ServicePrincipal:
    """不代表任何用户的调用方（#517：外部审核引擎）。放在 `RunContext.user` 上。

    🔴 刻意长得像一个「什么都没有的用户」，让所有现成的闸都 fail-closed，而不是靠记得判它：
    - 没有角色 → `user_has_perm` 恒 False、`filter_data_permission_for_user` 给 `1 != 1`
      （数据范围 = 空，不是「看全部」）
    - 不是超管、不是员工 → 写工具的 `is_staff` 闸也不过
    - `id = 0`：审计表的 `user_id` 是非空列，0 占位（同 #521 之前 `conversation_id` 的做法），是谁看 `channel`

    能调什么只由 `ToolSpec.service` 决定（见那里）
    """

    service: str
    client_id: str
    id: int = 0
    is_superuser: bool = False
    is_staff: bool = False
    roles: tuple[Any, ...] = ()
    dept_id: int | None = None

    @property
    def username(self) -> str:
        return f'service:{self.service}'

    @property
    def nickname(self) -> str:
        return self.username


#: 外部审核引擎的服务身份（#517）。审批插件的两个审核引擎工具声明 `service=REVIEW_ENGINE_SERVICE`
REVIEW_ENGINE_SERVICE = 'workflow.review_engine'


def service_of(user: Any) -> str | None:
    """调用方是哪个服务身份；普通用户是 `None`"""
    return user.service if isinstance(user, ServicePrincipal) else None


@dataclass(slots=True)
class RunContext:
    """一次对话运行的上下文。

    `user` 是**发起这次对话的登录用户**——工具的权限校验和数据范围都以他为准，
    绝不是什么"系统账号"。
    """

    user: Any
    conversation_id: int | None
    """网页对话的会话 ID；MCP 等没有会话的入口是 `None`（#521 之前用 0 占位）"""
    db: AsyncSession
    provider: Any
    max_tool_rounds: int = 5
    background_tasks: BackgroundTasks = field(default_factory=BackgroundTasks)
    """工具挂的**提交后**动作（如清用户缓存）。由开会话的那一方在 commit 之后执行 ——
    提交前清缓存，并发请求会在提交前把旧数据重新缓存回去。"""
    channel: str | None = None
    """调用入口，原样进审计（`None` = 网页对话，`mcp:<client id>` = 外部系统）"""
    read_only: bool = False
    """只读入口：dispatcher 直接拒绝变更类工具（并审计），不出预演、不发确认令牌"""
    user_present: bool = False
    """⚠️ **#514 起不再有任何效果，2.0 删**（`RunContext` 是插件扩展点，字段先留着，第三方插件构造它时不报错）。

    原来是「被代表的那个人此刻就在会话里亲手发话」（只有网页对话是），配合 `AI_CONFIRM_MUTATING_TOOLS = false`
    免掉本人在场时的写操作确认（#314）。对话和那个开关一起删了：写操作现在一律要本人在网页确认"""
    user_said: list[str] | None = None
    """这段对话里用户**亲口**说过的话（网页对话从历史里取）。给「参数必须是用户原话」的工具核对用 ——
    审批意见：工具描述里写了「不要替他拟」，真模型（Qwen3-VL）照样填了一句「用户未提供驳回理由」。
    `None` = 这个入口拿不到原话（MCP：外部系统转述），那时靠网页确认页上原样显示的意见兜底"""
    extra: dict[str, Any] = field(default_factory=dict)
    pinned: dict[str, Any] = field(default_factory=dict)
    """预演时**钉住**的东西，跟着确认令牌存、确认后执行时原样带回（只放 JSON 能存的值）。

    🔴 确认卡片上写的是预演那一刻解析出来的结果（「转交给 张伟（zhangwei）」），而令牌里只存了模型给的参数（「张伟」）。
    执行时再按名字解析一遍，令牌有效的这几分钟里有人改了名 / 停了号，转给的就不是卡片上那个人了。
    预演把解析结果放进这里，执行时用它 —— 人确认的是什么就执行什么"""


@dataclass(frozen=True, slots=True)
class ToolCallRequest:
    """引擎**提议**的一次工具调用。

    ⚠️ 措辞是"提议"不是"调用"：引擎（不管是进程内的循环还是 sidecar 里的 pi）
    对系统来说都是不受信任的建议者，能不能真的执行由 `ToolDispatcher` 说了算。
    """

    call_id: str
    name: str
    arguments: dict[str, Any]
