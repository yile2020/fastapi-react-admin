"""「MCP 接入」目录补授给持有它下级菜单的角色

Revision ID: bb000000mcpdirgrant
Revises: ba000000mcpintoopen
Create Date: 2026-12-11 12:00:00+08:00

`ax000000mcpmenu` 建了「MCP 接入」目录（`McpAccess`），把「AI 调用日志」等页挪到它下面，**没有把目录授给任何角色**；
`az000000dropaichat` 又把部署方挂在对话两页下面的自建菜单挪到它下面、删了旧「AI 助手」目录的授权。
两条都进过 tag，不改（根 `CLAUDE.md`「1.0 起的兼容约定」）—— 在这里补。

🔴 不补的后果是**静默**的：非超管角色持有下级、不持有上级，`menu_service.get_sidebar` + `traversal_to_tree`
把孤儿提到根 —— 侧边栏凭空多出几条顶层菜单，「MCP 接入」这一组不见了，没有任何报错。

做法：凡是持有「MCP 接入」**任意一级下级**的角色，补授「MCP 接入」和它的各级上级（今天它是顶层，上级为空；
部署方把它挪到别的目录下也照样对）。已经授了的跳过（幂等，按 `(role_id, menu_id)` 判存在，不吃唯一约束冲突）。
库里没有「MCP 接入」（自增主键的库没建它，见 `ax000000mcpmenu`）就什么都不做。

主键：雪花模式下 `sys_role_menu.id` 没有库默认值，用 `DATA_MIGRATION_PK_BASE` 里自己的一段、跳过已占用的号
（同 `ba000000mcpintoopen._insert_role_menu`）；自增模式由库分配。

⚠️ 用户快照（`fba:user:*`）缓存着角色 → 菜单：升级后侧边栏要等快照过期（`TOKEN_EXPIRE_SECONDS`）或重新登录才变对。

降级：不撤销。补上的授权在降级后的代码里同样是对的（降级回去的状态本来就是这个缺陷），
而按主键段撤销会误伤管理员之后在界面上授的同一行。
"""

import sqlalchemy as sa

from alembic import context, op

from backend.utils.data_migration import DATA_MIGRATION_PK_BASE, scalar, seeded_pk_mode

# revision identifiers, used by Alembic.
revision = 'bb000000mcpdirgrant'
down_revision = 'ba000000mcpintoopen'
branch_labels = None
depends_on = None

_MCP_DIR = 'McpAccess'
#: `sys_role_menu` 补授用的主键段（`ba000000mcpintoopen` 用 515_000 起的一段）
_PK_BASE = DATA_MIGRATION_PK_BASE + 547_000

_menu = sa.table('sys_menu', sa.column('id'), sa.column('parent_id'))
_role_menu = sa.table('sys_role_menu', sa.column('id'), sa.column('role_id'), sa.column('menu_id'))


def _insert_role_menu(conn: sa.Connection, role_id: int, menu_id: int, next_pk: list[int]) -> bool:
    exists = conn.execute(
        sa.select(sa.literal(1)).where(_role_menu.c.role_id == role_id, _role_menu.c.menu_id == menu_id).limit(1)
    ).first()
    if exists is not None:
        return False
    values = {'role_id': role_id, 'menu_id': menu_id}
    if seeded_pk_mode():
        while conn.execute(sa.select(sa.literal(1)).where(_role_menu.c.id == next_pk[0]).limit(1)).first():
            next_pk[0] += 1
        values['id'] = next_pk[0]
        next_pk[0] += 1
    conn.execute(sa.insert(_role_menu).values(values))
    return True


def _descendants(conn: sa.Connection, root: int) -> set[int]:
    """逐层往下找（Python 里迭代，不写递归 CTE：三种方言的写法不一样）"""
    found: set[int] = set()
    frontier = {root}
    while frontier:
        children = set(conn.execute(sa.select(_menu.c.id).where(_menu.c.parent_id.in_(frontier))).scalars())
        frontier = children - found - {root}
        found |= frontier
    return found


def _ancestors_and_self(conn: sa.Connection, menu_id: int) -> list[int]:
    chain: list[int] = []
    current: int | None = menu_id
    while current is not None and current not in chain:
        chain.append(current)
        current = scalar(conn, 'sys_menu', 'parent_id', id=current)
    return chain


def grant_mcp_dir(conn: sa.Connection) -> int:
    """→ 补了几行授权"""
    mcp_dir = scalar(conn, 'sys_menu', 'id', name=_MCP_DIR)
    if mcp_dir is None:
        return 0
    below = _descendants(conn, mcp_dir)
    if not below:
        return 0
    holders = sorted(
        set(conn.execute(sa.select(_role_menu.c.role_id).where(_role_menu.c.menu_id.in_(below))).scalars())
    )
    chain = _ancestors_and_self(conn, mcp_dir)
    next_pk = [_PK_BASE]
    inserted = 0
    for role_id in holders:
        for menu_id in chain:
            inserted += _insert_role_menu(conn, role_id, menu_id, next_pk)
    return inserted


def upgrade() -> None:
    if context.is_offline_mode():
        return
    grant_mcp_dir(op.get_bind())


def downgrade() -> None:
    pass
