from datetime import datetime

import sqlalchemy as sa

from sqlalchemy.orm import Mapped, mapped_column

from backend.common.model import Base, TimeZone, UniversalStr, UniversalText, id_key


# 一个「应用」= 一个对接的外部系统，**外部系统只在这里登记一次**（#515）。它可以分别开通两种接入：
#
# - **开放接口**（`open_api_enabled`）：AK/SK + HMAC 签名调 `/api/open/v1/*`，身份是**应用自己**
# - **MCP**（`mcp_enabled`，`mcp_*` 列）：Bearer 令牌调 MCP 网关，身份是**应用代表某个用户**（`mcp_act_as` 白名单）
#
# 两种身份分开配置、分开启停；`status` / `expire_time` / `rate_per_minute` 是应用这一份，两边都认。
# MCP 列由 `plugin/mcp` 读写（网关鉴权、开通 / 换令牌），这张表的主人仍是 `plugin/open`。
#
# 🔴 **SK 是加密存的，不是哈希**：验签要拿 SK 重算一遍 HMAC，所以必须能还原
# （同 AI 供应商密钥，`utils/encrypt.py: AESCipher`，密钥取 `OPEN_SECRET_KEY`）。
# 详情 / 列表里**连密文都不出**，只有 `secret_hint` 给人辨认 —— 密文 + 一次代码泄露 = 明文。
#
# `scopes` / `ip_whitelist` / `mcp_act_as` / `mcp_tools` 是 JSON 数组存成文本：
# 三个方言的原生 JSON 类型各不相同，而这两列只有这里读。
#
# ⚠️ 类 docstring 保持一行（会原样成为表注释）
class OpenApp(Base):
    """能力开放应用表"""

    __tablename__ = 'open_app'
    # 🔴 写了 `__table_args__` 就要显式带 comment：docstring 自动成为表注释那一步会被这里覆盖掉（同 sys_user）
    __table_args__ = (
        sa.UniqueConstraint('code', 'deleted', name='uk_open_app_code_deleted'),
        {'comment': '能力开放应用表'},
    )

    id: Mapped[id_key] = mapped_column(init=False)
    name: Mapped[str] = mapped_column(UniversalStr(64), comment='应用名称')
    code: Mapped[str] = mapped_column(UniversalStr(32), index=True, comment='应用编码（调用日志里显示为 app:<code>）')
    access_key: Mapped[str] = mapped_column(UniversalStr(64), unique=True, comment='Access Key（公开标识，明文）')
    secret_cipher: Mapped[str] = mapped_column(UniversalText, comment='Secret Key 密文（AES）')
    secret_hint: Mapped[str] = mapped_column(UniversalStr(24), comment='Secret Key 前几位（只用于辨认）')
    scopes: Mapped[str] = mapped_column(UniversalText, comment='授权调用的开放接口 JSON 数组')
    ip_whitelist: Mapped[str | None] = mapped_column(
        UniversalText, default=None, comment='来源 IP 白名单 JSON 数组（NULL = 不限）'
    )
    rate_per_minute: Mapped[int | None] = mapped_column(default=None, comment='每分钟请求上限（NULL = 用全局默认）')
    expire_time: Mapped[datetime | None] = mapped_column(TimeZone, default=None, comment='失效时间（NULL = 不过期）')
    status: Mapped[int] = mapped_column(default=1, comment='状态（0：停用、1：正常）')
    last_used_time: Mapped[datetime | None] = mapped_column(TimeZone, default=None, comment='最近一次调用的时间')
    remark: Mapped[str | None] = mapped_column(UniversalText, default=None, comment='备注')
    created_by: Mapped[int | None] = mapped_column(sa.BigInteger, default=None, comment='创建者 ID')

    # ── 开放接口（#515 起可以单独关：只开 MCP 的应用没有 SK，`secret_cipher` / `secret_hint` 为空串）──
    # 关着时开放接口鉴权当「AK 无效」拒（不加新的错误码：开放接口的错误码在 1.0 兼容承诺里）
    open_api_enabled: Mapped[bool] = mapped_column(default=True, comment='是否开通开放接口（AK/SK 签名）')

    # ── MCP（#515，原 `ai_mcp_client` 表）──
    # 🔴 **明文令牌不存在**：只存 sha256，外加前几位 `mcp_token_hint` 给人辨认。`mcp_token_sha256` 非空 = 开通过 MCP
    mcp_enabled: Mapped[bool] = mapped_column(default=False, comment='是否开通 MCP（停用后令牌立即失效）')
    mcp_client_id: Mapped[str | None] = mapped_column(
        UniversalStr(48), default=None, index=True, comment='MCP 凭据标识（审计里显示为 mcp:<标识>，开通后不可改）'
    )
    mcp_token_sha256: Mapped[str | None] = mapped_column(
        UniversalStr(64), default=None, index=True, comment='MCP 令牌的 sha256'
    )
    mcp_token_hint: Mapped[str | None] = mapped_column(
        UniversalStr(24), default=None, comment='MCP 令牌前几位（只用于辨认）'
    )
    mcp_act_as: Mapped[str | None] = mapped_column(
        UniversalText, default=None, comment='MCP 可代表的用户名 JSON 数组（"*" = 任何普通用户）'
    )
    mcp_allow_superuser: Mapped[bool] = mapped_column(default=False, comment='MCP 是否允许代表超级管理员')
    # 🔴 打开后写操作也不由外部系统直接执行：网关只预演并返回确认链接，被代表的人本人在网页确认
    mcp_allow_write: Mapped[bool] = mapped_column(default=False, comment='MCP 是否允许发起写操作（仍需本人在网页确认）')
    mcp_tools: Mapped[str | None] = mapped_column(
        UniversalText, default=None, comment='MCP 工具白名单 JSON 数组（NULL = 不限）'
    )
    mcp_last_used_time: Mapped[datetime | None] = mapped_column(
        TimeZone, default=None, comment='MCP 最近一次成功鉴权的时间'
    )
