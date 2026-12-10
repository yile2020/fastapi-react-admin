import ipaddress
import json

from datetime import datetime
from typing import Any

from pydantic import ConfigDict, Field, field_validator

from backend.common.schema import CustomCode, SchemaBase


def _is_network(entry: str) -> bool:
    try:
        ipaddress.ip_network(entry, strict=False)
    except ValueError:
        return False
    return True


class OpenAppSchemaBase(SchemaBase):
    """能力开放应用基础模型"""

    name: str = Field(min_length=1, max_length=64, description='应用名称')
    # 开通了开放接口时至少一个（service 里按开通状态判，#515）；只开 MCP 的应用可以为空 ——
    # scope 也管 Webhook 能订阅哪些事件，所以关了开放接口也照样存、照样生效
    scopes: list[str] = Field(default_factory=list, description='授权调用的开放接口（scope）；开通开放接口时至少一个')
    ip_whitelist: list[str] | None = Field(None, description='来源 IP 白名单（IP 或 CIDR）；不填表示不限')
    rate_per_minute: int | None = Field(None, ge=1, le=100000, description='每分钟请求上限；不填用全局默认')
    expire_time: datetime | None = Field(None, description='失效时间；不填表示不过期')
    status: int = Field(1, description='状态（0：停用、1：正常）')
    remark: str | None = Field(None, max_length=500, description='备注')

    @field_validator('scopes')
    @classmethod
    def strip_scopes(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(i.strip() for i in v if i.strip()))  # 去空、去重、保序

    @field_validator('ip_whitelist')
    @classmethod
    def strip_items(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        items = list(dict.fromkeys(i.strip() for i in v if i.strip()))  # 去空、去重、保序
        return items or None

    @field_validator('ip_whitelist')
    @classmethod
    def check_ips(cls, v: list[str] | None) -> list[str] | None:
        # 写错的条目能存进去的话，表现是对方一律 403「IP 不在白名单」，看起来像网络问题
        bad = [entry for entry in v or [] if not _is_network(entry)]
        if bad:
            raise ValueError(f'不是合法的 IP 或 CIDR：{"、".join(bad)}')
        return v


class CreateOpenAppParam(OpenAppSchemaBase):
    """新建应用"""

    code: CustomCode = Field(description='应用编码（大写字母开头，建后不可改）')
    open_api_enabled: bool = Field(
        True, description='是否开通开放接口（AK/SK 签名）。不开通就不发 SK —— 只接 MCP 的应用在「MCP」里开通'
    )

    @field_validator('code', mode='before')
    @classmethod
    def upper_code(cls, v: Any) -> Any:
        return v.strip().upper() if isinstance(v, str) else v


class UpdateOpenAppParam(OpenAppSchemaBase):
    """更新应用（不含编码：建后不可改；不含密钥：换密钥走「重置密钥」；不含 MCP：走 `/open-apps/{pk}/mcp`）"""

    # 不传 = 不变：旧客户端（桌面端安装包里的前端）不认识这个字段，PUT 时不带它，不能因此把开放接口打开或关掉
    open_api_enabled: bool | None = Field(None, description='是否开通开放接口；不传表示不变')


class GetOpenAppDetail(OpenAppSchemaBase):
    """应用详情

    🔴 **没有 SK，也没有密文** —— 只有 `secret_hint` 给人辨认。密文 + 一次代码泄露 = 明文。
    """

    model_config = ConfigDict(from_attributes=True)

    id: int = Field(description='记录 ID')
    code: str = Field(description='应用编码')
    access_key: str = Field(description='Access Key（公开标识）')
    secret_hint: str = Field(description='Secret Key 前几位（只用于辨认）；没发过 SK 时为空串')
    open_api_enabled: bool = Field(True, description='是否开通开放接口')
    # ── MCP（#515）：🔴 同样没有令牌、没有哈希，只有 `mcp_token_hint` ──
    mcp_enabled: bool = Field(False, description='是否开通 MCP')
    mcp_client_id: str | None = Field(None, description='MCP 凭据标识（审计里显示为 mcp:<标识>）；没开通过为空')
    mcp_token_hint: str | None = Field(None, description='MCP 令牌前几位（只用于辨认）；没开通过为空')
    mcp_act_as: list[str] | None = Field(None, description='MCP 可代表的用户名；"*" 表示任何普通用户')
    mcp_allow_superuser: bool = Field(False, description='MCP 是否允许代表超级管理员')
    mcp_allow_write: bool = Field(False, description='MCP 是否允许发起写操作（仍需本人在网页确认）')
    mcp_tools: list[str] | None = Field(None, description='MCP 工具白名单；null 表示不限')
    mcp_last_used_time: datetime | None = Field(None, description='MCP 最近一次成功鉴权的时间')
    state: str = Field('enabled', description='派生状态：enabled / disabled / expired（过期由后端按失效时间算）')
    last_used_time: datetime | None = Field(None, description='最近一次调用的时间')
    created_time: datetime = Field(description='创建时间')

    @field_validator('scopes', 'ip_whitelist', 'mcp_act_as', 'mcp_tools', mode='before')
    @classmethod
    def parse_json_list(cls, v: Any) -> Any:
        # 库里是 JSON 文本；分页那条路给的是 dict、详情那条给的是 ORM 实例，两种都会走到这里
        return json.loads(v) if isinstance(v, str) else v


class IssuedOpenSecret(SchemaBase):
    """新建 / 重置密钥之后**唯一一次**返回明文 SK

    🔴 字段名 `secret_key` 在 `OPERA_LOG_REDACT_KEYS` 里：操作日志会把 JSON 响应体落进
    `sys_opera_log.response_body`，不打码就等于把明文 SK 永久写进日志表（有测试守着）。
    """

    id: int = Field(description='记录 ID')
    code: str = Field(description='应用编码')
    access_key: str = Field(description='Access Key')
    # 新建时没开通开放接口（只接 MCP）就不发 SK（#515）
    secret_key: str | None = Field(None, description='明文 Secret Key，只显示这一次；没开通开放接口时为空')


class OpenScopeItem(SchemaBase):
    scope: str = Field(description='scope')
    label: str = Field(description='说明')
    method: str = Field(description='请求方法')
    path: str = Field(description='接口路径')
