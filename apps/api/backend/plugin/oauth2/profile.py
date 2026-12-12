"""第三方给的资料收成本地列放得下的形状（OIDC #528 合并后复查）

第三方的用户名 / 显示名 / 头像不受本地列宽和类型的约束：企业 IdP 的 `preferred_username` / `name` 可以超过
64 个字符，`picture` 可以是相对地址。原样往下传，新建用户时是 `AddOAuth2UserParam` 的 ValidationError、
写库时是 DataError —— 都不是业务异常，回调的 `except errors.BaseExceptionError` 接不住，
浏览器停在 API 域名的一页 JSON 上。头像、显示名都不值得为它拒绝登录：截短 / 当没给。

单独一个模块：`oidc.py` 和 `oauth2_service.py` 都要用，而 service 经 `user_social_service` 已经 import 了 `oidc`。
"""

from typing import Any

from pydantic import HttpUrl, TypeAdapter, ValidationError

# sys_user 的列宽（`app/admin/model/user.py`）
USERNAME_MAX_LENGTH = 64
NICKNAME_MAX_LENGTH = 64
AVATAR_MAX_LENGTH = 256

_http_url = TypeAdapter(HttpUrl)


def clip(value: Any, limit: int) -> str | None:
    """去掉首尾空白再截到 `limit`；不是字符串 / 空串当没给"""
    if not isinstance(value, str):
        return None
    return value.strip()[:limit] or None


def clean_avatar(value: Any) -> str | None:
    """只收放得进 `sys_user.avatar` 的绝对 http(s) 地址，别的当没给"""
    if not isinstance(value, str) or not value or len(value) > AVATAR_MAX_LENGTH:
        return None
    try:
        _http_url.validate_python(value)
    except ValidationError:
        return None
    return value
