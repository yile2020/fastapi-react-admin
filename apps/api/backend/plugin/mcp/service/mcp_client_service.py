"""MCP 凭据管理 —— #515 起凭据长在能力开放的应用上（`open_app` 的 `mcp_*` 列），外部系统只登记一次。

- `McpAccessService`：新接口 `/api/v1/open-apps/{pk}/mcp`（开通 / 修改 / 换令牌 / 撤销），能力开放「应用管理」页用
- `LegacyMcpClientService`：旧的「MCP 凭据」接口（`/api/v1/mcp/clients`、`/api/v1/ai/mcp-clients`），
  标了 deprecated、2.0 删。
  旧桌面端（前端打在安装包里）还会调，所以读写照常可用，全部落到应用上：新建 = 建一个只开 MCP 的应用；
  删除 = 应用还开着开放接口就只撤销 MCP，否则删掉应用

两边过的是同一套闸（`plugin/open/service/mcp_guard.py`，#314 / #372）：改之前按旧值判、改之后按新值判。
"""

import json
import re
import secrets

from typing import Any

import sqlalchemy as sa

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.admin.model import User
from backend.common.exception import errors
from backend.common.pagination import paging_data
from backend.common.security.data_scope import bypass_data_scope
from backend.plugin.mcp.core.registry import get_tool, load_builtin_tools
from backend.plugin.mcp.gateway.tokens import issue_token
from backend.plugin.mcp.schema.mcp_client import (
    AiMcpClientSchemaBase,
    CreateAiMcpClientParam,
    EnableOpenAppMcpParam,
    IssuedAiMcpToken,
    McpAccessSchemaBase,
    UpdateAiMcpClientParam,
    UpdateOpenAppMcpParam,
)
from backend.plugin.open.crud.crud_app import open_app_dao
from backend.plugin.open.model import OpenApp
from backend.plugin.open.service.app_service import ACCESS_KEY_PREFIX, never_had_open_api, require_open_perm
from backend.plugin.open.service.mcp_guard import (
    check_mcp_grantable,
    check_review_engine_manageable,
    guard_existing_mcp,
    has_mcp,
    is_review_engine_client,
)


async def _check(db: AsyncSession, *, act_as: list[str], tools: list[str] | None, allow_write: bool) -> None:
    """配置写错的后果都是**静默**的，所以存之前就拦：

    - `act_as` 里拼错一个用户名 → 外部系统代表他时一律 403，看起来像「凭据坏了」
    - `tools` 里拼错一个工具名 → 那个工具永远调不到，看起来像「权限不够」
    - 没开 `allow_write` 却在 `tools` 里放写操作工具 → 入口只读，放进去也调不了，却让人以为能调
    """
    names = [n for n in act_as if n != '*']
    if names:
        # 配置的是「谁能被代表」，不是展示数据，不按操作者的数据范围过滤
        with bypass_data_scope():
            found = set(
                (await db.execute(select(User.username).where(User.username.in_(names), User.deleted == 0))).scalars()
            )
        if missing := [n for n in names if n not in found]:
            raise errors.RequestError(msg=f'这些用户名不存在：{"、".join(missing)}')
    if tools:
        load_builtin_tools()
        unknown = [name for name in tools if get_tool(name) is None]
        if unknown:
            raise errors.RequestError(msg=f'这些工具不存在：{"、".join(unknown)}')
        mutating = [name for name in tools if get_tool(name).mutating]  # type: ignore[union-attr]
        if mutating and not allow_write:
            raise errors.RequestError(
                msg=f'这份凭据没有开「允许写操作」，写操作工具放进白名单也调不了：{"、".join(mutating)}'
            )


async def _check_new(
    db: AsyncSession, obj: McpAccessSchemaBase | AiMcpClientSchemaBase, operator: Any, *, client_id: str | None
) -> None:
    check_review_engine_manageable(client_id, operator)
    if is_review_engine_client(client_id):
        # 🔴 审核引擎是服务身份、不代表任何人（#517）：带着「可代表的人 / 可代表超管」的话，配置里的点名一清空或换掉，
        # 它就成了一份能代表这些人的普通凭据。网关见到也不认（`gateway/auth.py`），这里在保存时就拦
        if obj.act_as or obj.allow_superuser:
            raise errors.RequestError(
                msg='审核引擎凭据不代表任何用户：「可代表的用户」留空，也不要打开「允许代表超级管理员」'
            )
    elif not obj.act_as:
        # 留空只给服务身份用；普通凭据一个人都不能代表，外部系统每次调用都是 403，看起来像「凭据坏了」
        raise errors.RequestError(msg='至少填一个可代表的用户名（留空只用于配置点名的审核引擎凭据）')
    # 🔴 先查「够不够格」再查「存不存在」：反过来的话两句不同的报错就是一个按用户名探测范围外的人在不在的口子
    await check_mcp_grantable(db, act_as=obj.act_as, allow_superuser=obj.allow_superuser, operator=operator)
    await _check(db, act_as=obj.act_as, tools=obj.tools, allow_write=obj.allow_write)


def _apply(row: OpenApp, obj: McpAccessSchemaBase | AiMcpClientSchemaBase, *, enabled: bool) -> None:
    row.mcp_act_as = json.dumps(obj.act_as, ensure_ascii=False)
    row.mcp_allow_superuser = obj.allow_superuser
    row.mcp_allow_write = obj.allow_write
    # 空 = 不限。存 NULL 不存 `[]`：空白名单在语义上是「一个工具都不许用」，和「不限」正好相反
    row.mcp_tools = json.dumps(obj.tools, ensure_ascii=False) if obj.tools else None
    row.mcp_enabled = enabled


def _set_token(row: OpenApp) -> str:
    token, digest, hint = issue_token()
    row.mcp_token_sha256, row.mcp_token_hint = digest, hint
    return token


def _issue(row: OpenApp) -> IssuedAiMcpToken:
    return IssuedAiMcpToken(id=row.id, client_id=row.mcp_client_id or '', mcp_token=_set_token(row))


def _revoke(row: OpenApp) -> None:
    """撤销 MCP：令牌、标识、白名单一起清掉。审计里的 `mcp:<标识>` 不受影响（调用日志存的是快照）"""
    row.mcp_enabled = False
    row.mcp_client_id = None
    row.mcp_token_sha256 = None
    row.mcp_token_hint = None
    row.mcp_act_as = None
    row.mcp_allow_superuser = False
    row.mcp_allow_write = False
    row.mcp_tools = None


async def _ensure_client_id_free(db: AsyncSession, client_id: str) -> None:
    taken = await db.scalar(
        select(sa.literal(1)).where(OpenApp.mcp_client_id == client_id, OpenApp.deleted == 0).limit(1)
    )
    if taken:
        raise errors.ConflictError(msg=f'凭据标识 {client_id} 已存在')


async def _get_app(db: AsyncSession, pk: int) -> OpenApp:
    row = await open_app_dao.get(db, pk)
    if not row:
        raise errors.NotFoundError(msg='应用不存在')
    return row


async def _get_with_mcp(db: AsyncSession, pk: int, *, missing: str) -> OpenApp:
    row = await open_app_dao.get(db, pk)
    if not row or not has_mcp(row):
        raise errors.NotFoundError(msg=missing)
    return row


class McpAccessService:
    """应用上的 MCP：开通 / 修改 / 换令牌 / 撤销（#515）"""

    @staticmethod
    async def enable(*, db: AsyncSession, pk: int, obj: EnableOpenAppMcpParam, operator: Any) -> IssuedAiMcpToken:
        row = await _get_app(db, pk)
        if has_mcp(row):
            raise errors.ConflictError(msg='这个应用已经开通了 MCP；要换令牌请用「重新生成令牌」')
        # 应用编码是 `^[A-Z][A-Z0-9_]*$`，小写之后正好落在凭据标识的格式里
        client_id = obj.client_id or row.code.lower()
        await _ensure_client_id_free(db, client_id)
        await _check_new(db, obj, operator, client_id=client_id)
        row.mcp_client_id = client_id
        _apply(row, obj, enabled=obj.enabled)
        return _issue(row)

    @staticmethod
    async def update(*, db: AsyncSession, pk: int, obj: UpdateOpenAppMcpParam, operator: Any) -> None:
        row = await _get_with_mcp(db, pk, missing='这个应用还没有开通 MCP')
        # 🔴 旧值、新值都要判（#372）：超管开的 MCP，非超管哪怕只是收窄也改不了
        await guard_existing_mcp(db, row, operator)
        await _check_new(db, obj, operator, client_id=row.mcp_client_id)
        _apply(row, obj, enabled=obj.enabled)

    @staticmethod
    async def rotate(*, db: AsyncSession, pk: int, operator: Any) -> IssuedAiMcpToken:
        """换一把新令牌，旧的立即失效（同一个应用、同一个标识，审计不断档）。

        🔴 换令牌的人拿到的是一把能代表 `act_as` 里那些人的明文令牌：非超管不能给超管开的 MCP 换令牌（#314）
        """
        row = await _get_with_mcp(db, pk, missing='这个应用还没有开通 MCP')
        await guard_existing_mcp(db, row, operator)
        return _issue(row)

    @staticmethod
    async def revoke(*, db: AsyncSession, pk: int, operator: Any) -> None:
        row = await _get_with_mcp(db, pk, missing='这个应用还没有开通 MCP')
        await guard_existing_mcp(db, row, operator)
        _revoke(row)


# ── 旧接口（deprecated，2.0 删）──────────────────────────────────────────────


def _legacy_view(row: dict[str, Any] | OpenApp) -> dict[str, Any]:
    """应用 → 旧接口的「MCP 凭据」形状。分页给的是 dict、详情给的是 ORM 实例"""
    get = row.get if isinstance(row, dict) else (lambda k: getattr(row, k))
    return {
        'id': get('id'),
        'client_id': get('mcp_client_id'),
        'name': get('name'),
        'token_hint': get('mcp_token_hint'),
        'act_as': get('mcp_act_as') or '[]',
        'allow_superuser': get('mcp_allow_superuser'),
        'allow_write': get('mcp_allow_write'),
        'tools': get('mcp_tools'),
        'rate_per_minute': get('rate_per_minute'),
        # 旧接口只有一个状态：应用停用或 MCP 停用，这把令牌都用不了
        'status': 1 if get('status') == 1 and get('mcp_enabled') else 0,
        'remark': get('remark'),
        'last_used_time': get('mcp_last_used_time'),
        'created_time': get('created_time'),
    }


def _legacy_select(*, name: str | None, status: int | None) -> Select:
    stmt = select(OpenApp).where(OpenApp.deleted == 0, OpenApp.mcp_token_sha256.is_not(None))
    if name:
        stmt = stmt.where(OpenApp.name.like(f'%{name}%'))
    usable = sa.and_(OpenApp.status == 1, OpenApp.mcp_enabled == True)  # ruff: ignore[true-false-comparison]
    if status == 1:
        stmt = stmt.where(usable)
    elif status is not None:
        stmt = stmt.where(sa.not_(usable))
    return stmt.order_by(OpenApp.id.desc())


_CODE_UNSAFE = re.compile(r'[^A-Z0-9_]')


async def code_for_client_id(db: AsyncSession, client_id: str) -> str:
    """旧接口新建凭据时给应用起的编码：标识转大写、`-` 换成 `_`，撞了就加后缀

    迁移 `ba000000mcpintoopen` 同一个规则
    """
    base = _CODE_UNSAFE.sub('_', client_id.upper())
    if not base[:1].isalpha():
        base = f'MCP_{base}'
    base = base[:32]
    code, n = base, 1
    while await open_app_dao.get_by_code(db, code):
        n += 1
        suffix = f'_{n}'
        code = f'{base[: 32 - len(suffix)]}{suffix}'
    return code


class LegacyMcpClientService:
    """旧的「MCP 凭据」接口，读写都落到应用上（#515）"""

    @staticmethod
    async def get(*, db: AsyncSession, pk: int) -> dict[str, Any]:
        return _legacy_view(await _get_with_mcp(db, pk, missing='MCP 凭据不存在'))

    @staticmethod
    async def get_list(*, db: AsyncSession, name: str | None, status: int | None) -> dict[str, Any]:
        data = await paging_data(db, _legacy_select(name=name, status=status))
        data['items'] = [_legacy_view(item) for item in data['items']]
        return data

    @staticmethod
    async def create(*, db: AsyncSession, obj: CreateAiMcpClientParam, operator: Any) -> IssuedAiMcpToken:
        await _ensure_client_id_free(db, obj.client_id)
        await _check_new(db, obj, operator, client_id=obj.client_id)
        row = OpenApp(
            name=obj.name,
            code=await code_for_client_id(db, obj.client_id),
            access_key=f'{ACCESS_KEY_PREFIX}{secrets.token_urlsafe(18)}',
            # 只开 MCP：不发 SK（`open_app_service.create` 同一条）
            secret_cipher='',
            secret_hint='',
            scopes='[]',
            rate_per_minute=obj.rate_per_minute,
            remark=obj.remark,
            created_by=operator.id,
            open_api_enabled=False,
            mcp_client_id=obj.client_id,
        )
        _apply(row, obj, enabled=obj.status == 1)
        token = _set_token(row)
        db.add(row)
        await db.flush()  # 拿应用 ID
        return IssuedAiMcpToken(id=row.id, client_id=obj.client_id, mcp_token=token)

    @staticmethod
    async def update(*, db: AsyncSession, pk: int, obj: UpdateAiMcpClientParam, operator: Any) -> None:
        row = await _get_with_mcp(db, pk, missing='MCP 凭据不存在')
        await guard_existing_mcp(db, row, operator)
        await _check_new(db, obj, operator, client_id=row.mcp_client_id)
        # 名称 / 限流 / 备注在应用上，两种接入共用：旧接口改的就是应用的那一份。
        # 🔴 应用发过 SK 的话，那一份也是开放接口的（限流改成 1，对方的开放接口调用就开始 429）：
        # 真要改它，要 `open:app:edit`（同 `open_app_service.update`）；旧客户端原样带回不算改
        shared = (obj.name, obj.rate_per_minute, obj.remark)
        if shared != (row.name, row.rate_per_minute, row.remark) and not never_had_open_api(row):
            require_open_perm(operator, 'open:app:edit')
        row.name, row.rate_per_minute, row.remark = shared
        # 🔴 旧接口的 `status` 是「应用启用 且 MCP 启用」（`_legacy_view`），写回来却只能落到 MCP 开关上。
        # 应用停用时旧客户端读到 0、原样带回，照写的话改个备注就把 MCP 永久关掉了 —— 只在和显示的不一样时才算改
        shown = _legacy_view(row)['status']
        _apply(row, obj, enabled=row.mcp_enabled if obj.status == shown else obj.status == 1)

    @staticmethod
    async def rotate(*, db: AsyncSession, pk: int, operator: Any) -> IssuedAiMcpToken:
        return await McpAccessService.rotate(db=db, pk=pk, operator=operator)

    @staticmethod
    async def delete(*, db: AsyncSession, pk: int, operator: Any) -> int:
        """只接 MCP、从没发过 SK 的应用：删应用。否则只撤销 MCP —— 开放接口眼下关着也一样
        （SK 还在，打开就能用；删应用要 `open:app:del`，旧接口只凭 `mcp:client:del` 不能连它一起删）"""
        row = await _get_with_mcp(db, pk, missing='MCP 凭据不存在')
        await guard_existing_mcp(db, row, operator)
        if not never_had_open_api(row):
            _revoke(row)
            return 1
        return await open_app_dao.delete(db, pk)


mcp_access_service: McpAccessService = McpAccessService()
legacy_mcp_client_service: LegacyMcpClientService = LegacyMcpClientService()
