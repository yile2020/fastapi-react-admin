import json
import secrets

from typing import Any

from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi
from fastapi.routing import RouteContext, iter_route_contexts
from sqlalchemy.ext.asyncio import AsyncSession

from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.pagination import paging_data
from backend.common.security.rbac import user_has_perm
from backend.core.conf import settings
from backend.plugin.open.crud.crud_app import open_app_dao
from backend.plugin.open.gateway.auth import SCOPES
from backend.plugin.open.model import OpenApp
from backend.plugin.open.schema.app import (
    CreateOpenAppParam,
    IssuedOpenSecret,
    OpenAppSchemaBase,
    OpenScopeItem,
    UpdateOpenAppParam,
)
from backend.plugin.open.service.mcp_guard import guard_existing_mcp
from backend.plugin.open.service.secret import encrypt
from backend.utils.timezone import timezone

ACCESS_KEY_PREFIX = 'fra_ak_'
SECRET_KEY_PREFIX = 'fra_sk_'
OPEN_API_PREFIX = '/api/open/'


def _issue_secret() -> tuple[str, str, str]:
    """→ (明文 SK, 密文 hex, 辨认用前缀)。明文只在调用方那一次响应里出现"""
    secret = f'{SECRET_KEY_PREFIX}{secrets.token_urlsafe(32)}'
    return secret, encrypt(secret), f'{secret[: len(SECRET_KEY_PREFIX) + 4]}…'


def open_routes(app: FastAPI) -> list[RouteContext]:
    """所有开放接口的路由。

    🔴 不能直接遍历 `app.routes`：FastAPI 0.141 起 `include_router` 不再把子路由摊平，而是包成一层
    `_IncludedRouter` —— `app.routes` 里只看得见十来条顶层路由，开放接口一条都不在里面，
    清单和文档会静默变成空的。`iter_route_contexts` 是官方的展开方式（`get_openapi` 自己也用它）
    """
    return [r for r in iter_route_contexts(app.routes) if (r.path or '').startswith(OPEN_API_PREFIX)]


def state_of(status: int, expire_time: Any) -> str:
    if status != 1:
        return 'disabled'
    if expire_time is not None and expire_time <= timezone.now():
        return 'expired'
    return 'enabled'


def _check_scopes(obj: OpenAppSchemaBase, *, open_api_enabled: bool) -> None:
    """写错的 scope 能存进去的话，表现是对方调那个接口永远 403，看起来像「密钥坏了」。

    开通了开放接口却一个 scope 都没有 = 发了一对什么都调不了的 AK/SK（#515 之前由 schema 的 `min_length=1` 拦，
    现在只开 MCP 的应用可以为空，所以按开通状态判）
    """
    if open_api_enabled and not obj.scopes:
        raise errors.RequestError(msg=t('error.open.scope_required'))
    unknown = [s for s in obj.scopes if s not in SCOPES]
    if unknown:
        raise errors.RequestError(msg=t('error.open.scope_unknown', scopes='、'.join(unknown)))


def has_open_perm(operator: Any, perm: str) -> bool:
    # casbin 模式按路径鉴权，路由那一层已经判过；权限码模型在那边不适用（`user_has_perm` 在那里恒 False）
    return not settings.RBAC_ROLE_MENU_MODE or user_has_perm(operator, perm)


def never_had_open_api(row: OpenApp) -> bool:
    """只接 MCP、从没发过 SK 的应用（旧「MCP 凭据」搬过来的那批，或只开 MCP 新建的）"""
    return not row.open_api_enabled and not row.secret_cipher


def require_open_perm(operator: Any, perm: str) -> None:
    """🔴 新建 / 编辑 / 删除的路由是「`open:app:*` 或 `mcp:client:*` 任一」
    （#515：管 MCP 的人要能登记一个只接 MCP 的系统，原来在「MCP 凭据」页就能做）。
    碰到开放接口那一半时再要 `open:app:*`：只有 `mcp:client:*` 的人
    发不了 AK/SK、改不了 scope —— 开放接口拿的是全量数据，不能因为合并页面就送给管 MCP 的人
    """
    if not has_open_perm(operator, perm):
        raise errors.ForbiddenError(msg=t('error.open.needs_open_perm', perm=perm))


def _columns(obj: OpenAppSchemaBase) -> dict[str, Any]:
    data = obj.model_dump(exclude={'open_api_enabled'})
    data['scopes'] = json.dumps(obj.scopes, ensure_ascii=False)
    data['ip_whitelist'] = json.dumps(obj.ip_whitelist, ensure_ascii=False) if obj.ip_whitelist else None
    return data


class OpenAppService:
    """能力开放应用管理"""

    @staticmethod
    async def get(*, db: AsyncSession, pk: int) -> dict[str, Any]:
        obj = await open_app_dao.get(db, pk)
        if not obj:
            raise errors.NotFoundError(msg=t('error.open.app_not_found'))
        detail = {c.name: getattr(obj, c.name) for c in OpenApp.__table__.columns}
        detail['state'] = state_of(obj.status, obj.expire_time)
        return detail

    @staticmethod
    async def get_list(*, db: AsyncSession, name: str | None, status: int | None) -> dict[str, Any]:
        data = await paging_data(db, await open_app_dao.get_select(name=name, status=status))
        for item in data['items']:
            item['state'] = state_of(item['status'], item['expire_time'])
        return data

    @staticmethod
    def get_scopes(app: FastAPI) -> list[OpenScopeItem]:
        """可授权的接口清单：scope 来自 `DependsOpenApp` 的登记，路径和方法从路由上找回来"""
        where: dict[str, tuple[str, str]] = {}
        for route in open_routes(app):
            for dep in route.dependencies or []:
                scope = getattr(dep.dependency, 'scope', None)
                if scope:
                    where[scope] = (','.join(sorted(route.methods or [])), route.path or '')
        return [
            OpenScopeItem(
                scope=s.scope,
                label=s.label,
                method=where.get(s.scope, ('', ''))[0],
                path=where.get(s.scope, ('', ''))[1],
            )
            for s in SCOPES.values()
        ]

    @staticmethod
    async def create(*, db: AsyncSession, obj: CreateOpenAppParam, operator: Any) -> IssuedOpenSecret:
        # 🔴 开放接口关着也一样：scope 还决定这个应用的 Webhook 能订哪些事件、IP 白名单是开放接口的
        # （同 `update` 那道）。
        # 不拦的话，只管 MCP 的人建一个「开放接口关着、scope 填满」的应用，就绕开了编辑时那一道
        if obj.open_api_enabled or obj.scopes or obj.ip_whitelist:
            require_open_perm(operator, 'open:app:add')
        if await open_app_dao.get_by_code(db, obj.code):
            raise errors.ConflictError(msg=t('error.open.code_exists', code=obj.code))
        _check_scopes(obj, open_api_enabled=obj.open_api_enabled)
        # 只接 MCP 的应用不发 SK（#515）：少一份要保管的密钥；之后开通开放接口时再发（`update`）。
        # AK 照发：它是公开标识、列唯一非空，而且开通之后对方配置里的 AK 不用再变
        secret, cipher, hint = _issue_secret() if obj.open_api_enabled else (None, '', '')
        access_key = f'{ACCESS_KEY_PREFIX}{secrets.token_urlsafe(18)}'
        row = OpenApp(
            **_columns(obj),
            access_key=access_key,
            secret_cipher=cipher,
            secret_hint=hint,
            created_by=operator.id,
            open_api_enabled=obj.open_api_enabled,
        )
        db.add(row)
        await db.flush()
        return IssuedOpenSecret(id=row.id, code=row.code, access_key=access_key, secret_key=secret)

    @staticmethod
    async def update(*, db: AsyncSession, pk: int, obj: UpdateOpenAppParam, operator: Any) -> IssuedOpenSecret | None:
        """→ 这次保存刚开通开放接口、而应用还没有 SK 时，返回新发的 SK（只这一次）；否则 `None`"""
        row = await open_app_dao.get(db, pk)
        if not row:
            raise errors.NotFoundError(msg=t('error.open.app_not_found'))
        # 🔴 启停 / 失效时间 / 限流两种接入共用（#515）：超管开的 MCP，非超管不能借「改应用」停掉或改掉
        await guard_existing_mcp(db, row, operator)
        enabled = row.open_api_enabled if obj.open_api_enabled is None else obj.open_api_enabled
        # 只管 MCP 的人只能改只接 MCP 的应用（名称 / 启停 / 限流 / 失效时间 / 备注），也不能顺手把开放接口打开
        if not (never_had_open_api(row) and not enabled):
            require_open_perm(operator, 'open:app:edit')
        _check_scopes(obj, open_api_enabled=enabled)
        columns = _columns(obj)
        if not has_open_perm(operator, 'open:app:edit'):
            # 🔴 只接 MCP 的应用上，scope / IP 白名单照样是开放接口那一半的配置：scope 还决定这个应用的
            # Webhook 能订哪些事件（`event_service.record_event` 按它过滤）。只管 MCP 的人改不动它们
            for key in ('scopes', 'ip_whitelist'):
                if json.loads(columns[key] or 'null') != json.loads(getattr(row, key) or 'null'):
                    require_open_perm(operator, 'open:app:edit')
        for key, value in columns.items():
            setattr(row, key, value)
        row.open_api_enabled = enabled
        if enabled and not row.secret_cipher:
            secret, row.secret_cipher, row.secret_hint = _issue_secret()
            return IssuedOpenSecret(id=row.id, code=row.code, access_key=row.access_key, secret_key=secret)
        return None

    @staticmethod
    async def reset_secret(*, db: AsyncSession, pk: int) -> IssuedOpenSecret:
        """换一个新 SK，旧的立即失效。AK 不变 —— 对方只用改一个配置项"""
        row = await open_app_dao.get(db, pk)
        if not row:
            raise errors.NotFoundError(msg=t('error.open.app_not_found'))
        secret, cipher, hint = _issue_secret()
        row.secret_cipher, row.secret_hint = cipher, hint
        return IssuedOpenSecret(id=row.id, code=row.code, access_key=row.access_key, secret_key=secret)

    @staticmethod
    async def delete(*, db: AsyncSession, pk: int, operator: Any) -> int:
        row = await open_app_dao.get(db, pk)
        if not row:
            raise errors.NotFoundError(msg=t('error.open.app_not_found'))
        # 删应用连 MCP 一起删：超管开的 MCP，非超管删不掉（删了对方那条集成当场 401，同 #314 的删除那一条）
        await guard_existing_mcp(db, row, operator)
        if not never_had_open_api(row):
            require_open_perm(operator, 'open:app:del')
        return await open_app_dao.delete(db, pk)

    @staticmethod
    def openapi(app: FastAPI) -> dict[str, Any]:
        """只含开放接口的 OpenAPI 文档，给对接方。

        生产环境的 `/openapi` 是关的（`FASTAPI_OPENAPI_URL = None`），所以这份放在后台里、
        登录且有 `open:app:list` 才能拿到，不对公网暴露。
        """
        return get_openapi(
            title='开放接口',
            version='v1',
            description=(
                '每个请求带 X-Access-Key / X-Timestamp（毫秒）/ X-Nonce / X-Sign 四个请求头，'
                '签名算法 FRA1-HMAC-SHA256，见对接文档（plugin/open/README.md）。'
                'ID 一律是字符串，时间一律是带时区的 ISO 8601。'
            ),
            routes=open_routes(app),
        )


open_app_service: OpenAppService = OpenAppService()
