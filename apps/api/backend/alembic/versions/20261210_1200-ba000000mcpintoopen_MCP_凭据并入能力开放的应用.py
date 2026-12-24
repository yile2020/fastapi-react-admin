"""MCP 凭据并入能力开放的应用（外部系统只登记一次）

Revision ID: ba000000mcpintoopen
Revises: az000000dropaichat
Create Date: 2026-12-10 12:00:00+08:00

#515。一个外部系统原来要申请两次：能力开放的应用（AK/SK，`open_app`）和 MCP 凭据（Bearer 令牌，`ai_mcp_client`）。
现在应用是唯一的登记处，开放接口 / MCP 两种接入分别开通、分别启停。

1. **`open_app` 加列**：`open_api_enabled`（存量回填 true —— 升级前每个应用都是开放接口应用）+ `mcp_*` 一组。
   NOT NULL 的布尔列带 `server_default` 回填，随后清掉（模型侧默认值是 Python 级的，同 `j0000000aimcpwrite`）
2. **`ai_mcp_client` 每一行（没删的）→ 一个只开 MCP 的应用**：
   - 🔴 **令牌不变**：搬的是 sha256，对接方手里的明文照样能用，不用换令牌
   - 🔴 **凭据标识不变**（`mcp_client_id` = 原 `client_id`）：审计 channel 还是 `mcp:<标识>`，
     按标识配的地方（#517 的审核引擎）不用改
   - 雪花主键模式下**应用 ID = 原凭据 ID**（两边是同一个发号器，撞不上；万一撞了换 `DATA_MIGRATION_PK_BASE` 段）；
     自增模式下由库分配
   - 编码由标识推（大写、`-` 换 `_`，非字母开头加 `MCP_`，撞了加后缀 —— 同 `mcp_client_service.code_for_client_id`）
   - 不发 SK（`secret_cipher` / `secret_hint` 空串、`open_api_enabled` = false）：迁移里没有 `OPEN_SECRET_KEY` 也能跑，
     以后在应用上开通开放接口时再发。AK 照发（公开标识、列唯一非空）
   - 原 `status` → `mcp_enabled`，应用本身启用；`rate_per_minute` / `remark` / `created_by` / 时间原样
   - 已软删的凭据不搬（它们的令牌本来就失效了）
3. **删 `ai_mcp_client` 表**：除了网关和管理接口（都改读应用了）没有别处读它。
   🔴 库里有没删的凭据、却没有 `open_app` 表（能力开放插件没装）时**当场失败**，不删表：删了就是把对方的令牌全作废
4. **菜单**：「MCP 凭据」页（`AiMcpClient`）删掉，它的四个按钮（`mcp:client:*`，菜单 ID 不变 → 角色授权跟着走）挪到
   「能力开放 → 应用管理」（`OpenApp`）下面，标题还是默认值的改成「MCP 查询 / 开通 / 修改 / 撤销」。
   原来能进「MCP 凭据」页的角色补授「应用管理」页和「能力开放」目录（页面和目录不带权限码，只管侧边栏看不看得见；
   列表接口两种权限码任一即可，见 `plugin/open/api/v1/app.py`）。按 `sys_menu.name` 定位，两种主键模式都做

⚠️ 用户快照（`fba:user:*`）缓存着角色 → 菜单，迁移碰不到 Redis：
MCP 插件启动时清一次（`hooks.py: clear_stale_user_snapshots`）。

降级：建回 `ai_mcp_client`，开通过 MCP 的应用逐个搬回去（ID = 应用 ID、令牌不变）；没开开放接口的应用 ——
从没发过 SK 的软删（它们就是升级时搬来的那批 + 之后只接 MCP 的），发过的停用（降级后的代码不认 `open_api_enabled`，
不停用就是把关掉的开放接口重新打开）；菜单按原样建回。
"""

import re
import secrets

from typing import Any

import sqlalchemy as sa

from alembic import context, op

import backend.common.model

from backend.utils.data_migration import DATA_MIGRATION_PK_BASE, scalar, seeded_pk_mode
from backend.utils.timezone import timezone

# revision identifiers, used by Alembic.
revision = 'ba000000mcpintoopen'
down_revision = 'az000000dropaichat'
branch_labels = None
depends_on = None

_OLD = 'ai_mcp_client'
_APP = 'open_app'
#: 应用（升级 / 降级搬行）和 `sys_role_menu`（补授）用的主键段：按 issue 号分（同 `aj000000tasklist`）
_PK_BASE = DATA_MIGRATION_PK_BASE + 515_000

_BOOL_COLUMNS = (
    # (列名, 回填值, 注释)
    ('open_api_enabled', sa.true(), '是否开通开放接口（AK/SK 签名）'),
    ('mcp_enabled', sa.false(), '是否开通 MCP（停用后令牌立即失效）'),
    ('mcp_allow_superuser', sa.false(), 'MCP 是否允许代表超级管理员'),
    ('mcp_allow_write', sa.false(), 'MCP 是否允许发起写操作（仍需本人在网页确认）'),
)
_INDEXED = ('mcp_client_id', 'mcp_token_sha256')

#: 按钮 name → (原标题, 新标题, 原排序, 新排序)
_BUTTONS = {
    'QueryAiMcpClient': ('查询', 'MCP 查询', 0, 13),
    'AddAiMcpClient': ('新增', 'MCP 开通', 1, 14),
    'EditAiMcpClient': ('修改', 'MCP 修改', 2, 15),
    'DeleteAiMcpClient': ('删除', 'MCP 撤销', 3, 16),
}
_OLD_PAGE = 'AiMcpClient'
_NEW_PAGE = 'OpenApp'
_NEW_DIR = 'OpenPlatform'
_MCP_DIR = 'McpAccess'
#: 「MCP 凭据」页在种子里的 ID（`plugin/mcp/sql/*`，#515 之前那份）
_OLD_PAGE_SEED_ID = 2210000000000000011


def _column(name: str) -> sa.ColumnClause:
    """🔴 时间列必须带类型：不带的话 SQL Server 的驱动把时区丢掉，`17:00 +08:00` 存成 `17:00 +00:00`，不报错"""
    return sa.column(name, backend.common.model.TimeZone(timezone=True)) if name.endswith('_time') else sa.column(name)


_menu = sa.table(
    'sys_menu',
    *[
        _column(c)
        for c in (
            'id', 'title', 'name', 'path', 'sort', 'icon', 'type', 'perms', 'status', 'display', 'link', 'remark',
            'parent_id', 'created_time',
        )
    ],
)  # fmt: skip
_role_menu = sa.table('sys_role_menu', sa.column('id'), sa.column('role_id'), sa.column('menu_id'))

_OLD_COLUMNS = (
    'id', 'client_id', 'name', 'token_sha256', 'token_hint', 'act_as', 'allow_superuser', 'allow_write', 'tools',
    'rate_per_minute', 'status', 'last_used_time', 'remark', 'created_by', 'created_time', 'updated_time', 'deleted',
    'deleted_time',
)  # fmt: skip
_old = sa.table(_OLD, *[_column(c) for c in _OLD_COLUMNS])
_APP_COLUMNS = (
    'id', 'name', 'code', 'access_key', 'secret_cipher', 'secret_hint', 'scopes', 'ip_whitelist', 'rate_per_minute',
    'expire_time', 'status', 'last_used_time', 'remark', 'created_by', 'created_time', 'updated_time', 'deleted',
    'deleted_time', 'open_api_enabled', 'mcp_enabled', 'mcp_client_id', 'mcp_token_sha256', 'mcp_token_hint',
    'mcp_act_as', 'mcp_allow_superuser', 'mcp_allow_write', 'mcp_tools', 'mcp_last_used_time',
)  # fmt: skip
_app = sa.table(_APP, *[_column(c) for c in _APP_COLUMNS])

_CODE_UNSAFE = re.compile(r'[^A-Z0-9_]')


def _code_for(client_id: str, taken: set[str]) -> str:
    """同 `plugin/mcp/service/mcp_client_service.py: code_for_client_id`（迁移不 import 业务代码，抄一份）"""
    base = _CODE_UNSAFE.sub('_', client_id.upper())
    if not base[:1].isalpha():
        base = f'MCP_{base}'
    base = base[:32]
    code, n = base, 1
    while code in taken:
        n += 1
        suffix = f'_{n}'
        code = f'{base[: 32 - len(suffix)]}{suffix}'
    taken.add(code)
    return code


def _tables() -> set[str]:
    if context.is_offline_mode():
        # 离线 `--sql` 拿不到连接自省，按两张表都在生成
        return {_OLD, _APP}
    inspector = sa.inspect(op.get_bind())
    return {t for t in (_OLD, _APP) if inspector.has_table(t)}


def _app_columns() -> set[str]:
    if context.is_offline_mode():
        return set()
    return {c['name'] for c in sa.inspect(op.get_bind()).get_columns(_APP)}


def _add_columns() -> None:
    existing = _app_columns()

    def add(column: sa.Column) -> None:
        if column.name not in existing:
            op.add_column(_APP, column)

    for name, fill, comment in _BOOL_COLUMNS:
        if name in existing:
            continue
        op.add_column(_APP, sa.Column(name, sa.Boolean(), nullable=False, server_default=fill, comment=comment))
        op.alter_column(_APP, name, existing_type=sa.Boolean(), existing_nullable=False, server_default=None)
    str_ = backend.common.model.UniversalStr
    text = backend.common.model.UniversalText
    tz = backend.common.model.TimeZone
    add(
        sa.Column(
            'mcp_client_id', str_(48), nullable=True, comment='MCP 凭据标识（审计里显示为 mcp:<标识>，开通后不可改）'
        )
    )
    add(sa.Column('mcp_token_sha256', str_(64), nullable=True, comment='MCP 令牌的 sha256'))
    add(sa.Column('mcp_token_hint', str_(24), nullable=True, comment='MCP 令牌前几位（只用于辨认）'))
    add(sa.Column('mcp_act_as', text(), nullable=True, comment='MCP 可代表的用户名 JSON 数组（"*" = 任何普通用户）'))
    add(sa.Column('mcp_tools', text(), nullable=True, comment='MCP 工具白名单 JSON 数组（NULL = 不限）'))
    add(sa.Column('mcp_last_used_time', tz(timezone=True), nullable=True, comment='MCP 最近一次成功鉴权的时间'))
    for name in _INDEXED:
        if name not in existing:
            op.create_index(op.f(f'ix_open_app_{name}'), _APP, [name], unique=False)


def _copy_credentials(conn: sa.Connection, *, has_app: bool) -> None:
    rows = conn.execute(sa.select(_old).where(_old.c.deleted == 0).order_by(_old.c.id)).mappings().all()
    if not rows:
        return
    if not has_app:
        raise RuntimeError(
            f'{_OLD} 里有 {len(rows)} 份在用的 MCP 凭据，但没有 {_APP} 表（能力开放插件没装）。'
            '#515 起 MCP 凭据长在能力开放的应用上：先装上能力开放插件再升级，否则这些凭据的令牌会全部作废'
        )
    taken_codes = set(conn.execute(sa.select(_app.c.code).where(_app.c.deleted == 0)).scalars())
    taken_ids = set(conn.execute(sa.select(_app.c.id)).scalars())
    moved_ids = set(conn.execute(sa.select(_app.c.mcp_client_id).where(_app.c.mcp_client_id.is_not(None))).scalars())
    offset = 0
    for row in rows:
        if row['client_id'] in moved_ids:
            # 幂等：上一次跑到一半（同一个标识已经搬过）
            continue
        values = {
            'name': row['name'],
            'code': _code_for(row['client_id'], taken_codes),
            'access_key': f'fra_ak_{secrets.token_urlsafe(18)}',
            'secret_cipher': '',
            'secret_hint': '',
            'scopes': '[]',
            'ip_whitelist': None,
            'rate_per_minute': row['rate_per_minute'],
            'expire_time': None,
            'status': 1,
            'last_used_time': None,
            'remark': row['remark'],
            'created_by': row['created_by'],
            'created_time': row['created_time'],
            'updated_time': row['updated_time'],
            'deleted': 0,
            'deleted_time': None,
            'open_api_enabled': False,
            'mcp_enabled': row['status'] == 1,
            'mcp_client_id': row['client_id'],
            'mcp_token_sha256': row['token_sha256'],
            'mcp_token_hint': row['token_hint'],
            'mcp_act_as': row['act_as'],
            'mcp_allow_superuser': bool(row['allow_superuser']),
            'mcp_allow_write': bool(row['allow_write']),
            'mcp_tools': row['tools'],
            'mcp_last_used_time': row['last_used_time'],
        }
        if seeded_pk_mode():
            # 应用 ID 尽量沿用凭据 ID；被占了（比如 down → up 时降级软删留下的那一行）就从数据迁移号段里取下一个空号
            pk = row['id']
            while pk in taken_ids:
                pk = _PK_BASE + offset
                offset += 1
            taken_ids.add(pk)
            values['id'] = pk
        conn.execute(sa.insert(_app).values(values))


def _insert_role_menu(conn: sa.Connection, role_id: int, menu_id: int, next_pk: list[int]) -> None:
    exists = conn.execute(
        sa.select(sa.literal(1)).where(_role_menu.c.role_id == role_id, _role_menu.c.menu_id == menu_id).limit(1)
    ).first()
    if exists is not None:
        return
    values = {'role_id': role_id, 'menu_id': menu_id}
    if seeded_pk_mode():
        # 雪花模式下 `sys_role_menu.id` 没有库默认值；跳过已被占用的号（重跑 / 别的迁移用过同一段）
        while conn.execute(sa.select(sa.literal(1)).where(_role_menu.c.id == next_pk[0]).limit(1)).first():
            next_pk[0] += 1
        values['id'] = next_pk[0]
        next_pk[0] += 1
    conn.execute(sa.insert(_role_menu).values(values))


def _move_buttons(conn: sa.Connection, *, to_name: str, downgrade: bool) -> bool:
    parent = scalar(conn, 'sys_menu', 'id', name=to_name)
    if parent is None:
        return False
    for name, (old_title, new_title, old_sort, new_sort) in _BUTTONS.items():
        conn.execute(
            sa
            .update(_menu)
            .where(_menu.c.name == name)
            .values(parent_id=parent, sort=old_sort if downgrade else new_sort)
        )
        # 🔴 只改**还是默认标题**的那一行（管理员自己改过的不覆盖）
        before, after = (new_title, old_title) if downgrade else (old_title, new_title)
        conn.execute(sa.update(_menu).where(_menu.c.name == name, _menu.c.title == before).values(title=after))
    return True


def _menus_up(conn: sa.Connection) -> None:
    old_page = scalar(conn, 'sys_menu', 'id', name=_OLD_PAGE)
    if not _move_buttons(conn, to_name=_NEW_PAGE, downgrade=False):
        # 「应用管理」不在（能力开放的种子没进这个库）：按钮没地方挪，「MCP 凭据」页留着，免得授权跟着丢
        return
    if old_page is None:
        return
    new_page = scalar(conn, 'sys_menu', 'id', name=_NEW_PAGE)
    new_dir = scalar(conn, 'sys_menu', 'id', name=_NEW_DIR)
    holders = sorted(
        set(conn.execute(sa.select(_role_menu.c.role_id).where(_role_menu.c.menu_id == old_page)).scalars())
    )
    next_pk = [_PK_BASE]
    for role_id in holders:
        for menu_id in (new_dir, new_page):
            if menu_id is not None:
                _insert_role_menu(conn, role_id, menu_id, next_pk)
    # 部署方自己挂在「MCP 凭据」下面的菜单（四个按钮以外的）挪到上一级再删页：直接删父级会留下孤儿，
    # `traversal_to_tree` 把孤儿提到根、侧边栏凭空多一条顶层菜单（`az000000dropaichat` 同一个坑）
    old_parent = scalar(conn, 'sys_menu', 'parent_id', id=old_page)
    conn.execute(sa.update(_menu).where(_menu.c.parent_id == old_page).values(parent_id=old_parent))
    conn.execute(sa.delete(_role_menu).where(_role_menu.c.menu_id == old_page))
    conn.execute(sa.delete(_menu).where(_menu.c.id == old_page))


def upgrade() -> None:
    tables = _tables()
    has_app = _APP in tables
    if has_app:
        _add_columns()
    if _OLD in tables:
        if not context.is_offline_mode():
            _copy_credentials(op.get_bind(), has_app=has_app)
        op.drop_table(_OLD)

    if context.is_offline_mode():
        return
    _menus_up(op.get_bind())


# ── 降级 ────────────────────────────────────────────────────────────────────


def _create_old_table() -> None:
    op.create_table(
        _OLD,
        sa.Column('id', sa.BigInteger(), autoincrement=False, nullable=False, comment='雪花算法主键 ID'),
        sa.Column(
            'client_id',
            backend.common.model.UniversalStr(length=48),
            nullable=False,
            comment='凭据标识（审计里显示为 mcp:<client_id>）',
        ),
        sa.Column(
            'name', backend.common.model.UniversalStr(length=64), nullable=False, comment='外部系统名称（展示用）'
        ),
        sa.Column(
            'token_sha256', backend.common.model.UniversalStr(length=64), nullable=False, comment='令牌的 sha256'
        ),
        sa.Column(
            'token_hint',
            backend.common.model.UniversalStr(length=24),
            nullable=False,
            comment='令牌前几位（只用于辨认）',
        ),
        sa.Column(
            'act_as',
            backend.common.model.UniversalText(),
            nullable=False,
            comment='可代表的用户名 JSON 数组（"*" = 任何普通用户）',
        ),
        sa.Column('allow_superuser', sa.Boolean(), nullable=False, comment='是否允许代表超级管理员'),
        sa.Column('allow_write', sa.Boolean(), nullable=False, comment='是否允许发起写操作（仍需本人在网页确认）'),
        sa.Column(
            'tools', backend.common.model.UniversalText(), nullable=True, comment='工具白名单 JSON 数组（NULL = 不限）'
        ),
        sa.Column('rate_per_minute', sa.Integer(), nullable=True, comment='每分钟请求上限（NULL = 用全局默认）'),
        sa.Column('status', sa.Integer(), nullable=False, comment='状态（0：停用、1：正常）'),
        sa.Column(
            'last_used_time',
            backend.common.model.TimeZone(timezone=True),
            nullable=True,
            comment='最近一次成功鉴权的时间',
        ),
        sa.Column('remark', backend.common.model.UniversalText(), nullable=True, comment='备注'),
        sa.Column('created_by', sa.BigInteger(), nullable=True, comment='创建者 ID'),
        sa.Column('created_time', backend.common.model.TimeZone(timezone=True), nullable=False, comment='创建时间'),
        sa.Column('updated_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='更新时间'),
        sa.Column(
            'deleted', sa.BigInteger(), server_default='0', nullable=False, comment='是否已删除（0：否；id：是）'
        ),
        sa.Column('deleted_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='删除时间'),
        sa.PrimaryKeyConstraint('id'),
        comment='MCP 网关外部系统凭据表',
    )
    op.create_index(op.f('ix_ai_mcp_client_id'), _OLD, ['id'], unique=True)
    op.create_index(op.f('ix_ai_mcp_client_client_id'), _OLD, ['client_id'], unique=False)
    op.create_index(op.f('ix_ai_mcp_client_token_sha256'), _OLD, ['token_sha256'], unique=False)


def _expired(expire_time: Any) -> bool:
    if expire_time is None:
        return False
    if expire_time.tzinfo is None:  # 不存偏移的方言（MySQL）读回来是 naive，按服务端时区补
        expire_time = expire_time.replace(tzinfo=timezone.tz_info)
    return expire_time <= timezone.now()


def _copy_back(conn: sa.Connection) -> None:
    rows = (
        conn
        .execute(sa.select(_app).where(_app.c.deleted == 0, _app.c.mcp_token_sha256.is_not(None)).order_by(_app.c.id))
        .mappings()
        .all()
    )
    for row in rows:
        conn.execute(
            sa.insert(_old).values(
                id=row['id'],
                client_id=row['mcp_client_id'],
                name=row['name'],
                token_sha256=row['mcp_token_sha256'],
                token_hint=row['mcp_token_hint'] or '',
                act_as=row['mcp_act_as'] or '[]',
                allow_superuser=bool(row['mcp_allow_superuser']),
                allow_write=bool(row['mcp_allow_write']),
                tools=row['mcp_tools'],
                rate_per_minute=row['rate_per_minute'],
                # 旧表没有失效时间：应用已过期的，降回去要停用，不然那把令牌在旧网关上又能用了
                status=1 if row['status'] == 1 and row['mcp_enabled'] and not _expired(row['expire_time']) else 0,
                last_used_time=row['mcp_last_used_time'],
                remark=row['remark'],
                created_by=row['created_by'],
                created_time=row['created_time'],
                updated_time=row['updated_time'],
                deleted=0,
                deleted_time=None,
            )
        )
    # 降级后的代码不认 `open_api_enabled`：没开开放接口的应用要么删（从没发过 SK），要么停用（发过、只是关了）
    mcp_only = _app.c.open_api_enabled == False  # ruff: ignore[true-false-comparison]
    conn.execute(
        sa
        .update(_app)
        .where(mcp_only, _app.c.deleted == 0, _app.c.secret_cipher == '')  # ruff: ignore[compare-to-empty-string]
        .values(deleted=_app.c.id, deleted_time=timezone.now())
    )
    conn.execute(sa.update(_app).where(mcp_only, _app.c.deleted == 0).values(status=0))


def _menus_down(conn: sa.Connection) -> None:
    if scalar(conn, 'sys_menu', 'id', name=_OLD_PAGE) is None:
        parent = scalar(conn, 'sys_menu', 'id', name=_MCP_DIR) or scalar(conn, 'sys_menu', 'id', name='AiAssistant')
        if parent is None:
            return
        values = {
            'title': 'MCP 凭据', 'name': _OLD_PAGE, 'path': '/mcp/client', 'sort': 4, 'icon': 'mdi:connection',
            'type': 1, 'perms': None, 'status': 1, 'display': 1, 'link': '', 'remark': None, 'parent_id': parent,
            'created_time': timezone.now(),
        }  # fmt: skip
        if seeded_pk_mode():
            values['id'] = _OLD_PAGE_SEED_ID
        conn.execute(sa.insert(_menu).values(values))
    old_page = scalar(conn, 'sys_menu', 'id', name=_OLD_PAGE)
    _move_buttons(conn, to_name=_OLD_PAGE, downgrade=True)
    # 有任一 MCP 按钮的角色补回页面授权（升级时这页的授权删掉了）
    buttons = [b for b in (scalar(conn, 'sys_menu', 'id', name=n) for n in _BUTTONS) if b is not None]
    if not buttons:
        return
    holders = sorted(
        set(conn.execute(sa.select(_role_menu.c.role_id).where(_role_menu.c.menu_id.in_(buttons))).scalars())
    )
    next_pk = [_PK_BASE + 500]
    for role_id in holders:
        _insert_role_menu(conn, role_id, old_page, next_pk)


def downgrade() -> None:
    tables = _tables()
    if _OLD not in tables or context.is_offline_mode():
        _create_old_table()
    if _APP in tables:
        if not context.is_offline_mode():
            _copy_back(op.get_bind())
        for name in _INDEXED:
            op.drop_index(op.f(f'ix_open_app_{name}'), table_name=_APP)
        for name in (
            'mcp_last_used_time', 'mcp_tools', 'mcp_allow_write', 'mcp_allow_superuser', 'mcp_act_as', 'mcp_token_hint',
            'mcp_token_sha256', 'mcp_client_id', 'mcp_enabled', 'open_api_enabled',
        ):  # fmt: skip
            op.drop_column(_APP, name)

    if context.is_offline_mode():
        return
    _menus_down(op.get_bind())
