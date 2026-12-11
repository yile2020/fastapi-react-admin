"""迁移 `bb000000mcpdirgrant`：「MCP 接入」目录补授给持有它下级的角色。

`ax000000mcpmenu` / `az000000dropaichat` 把页面挪到「MCP 接入」下面却没授目录：非超管角色持有下级、不持有上级，
侧边栏把孤儿提到根（`traversal_to_tree`）。这里在测试库的一个事务里造出这种孤儿授权，跑迁移的函数，读库断言，最后回滚。
"""

import importlib.util

from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa

from sqlalchemy import create_engine

from backend.database.db import get_database_url

_VERSIONS = Path(__file__).resolve().parents[3] / 'alembic' / 'versions'


def _migration() -> Any:
    path = next(_VERSIONS.glob('*bb000000mcpdirgrant*.py'))
    spec = importlib.util.spec_from_file_location('bb000000mcpdirgrant', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


@pytest.fixture
def conn() -> Any:
    url = get_database_url(unittest=True).render_as_string(hide_password=False)
    sync_url = url.replace('+aioodbc', '+pyodbc').replace('+asyncpg', '+psycopg').replace('+asyncmy', '+pymysql')
    engine = create_engine(sync_url, future=True)
    try:
        with engine.connect() as c:
            tx = c.begin()
            try:
                yield c
            finally:
                tx.rollback()
    finally:
        engine.dispose()


def _granted(c: Any, role_id: int, menu_id: int) -> bool:
    return (
        c.execute(
            sa.text('SELECT COUNT(*) FROM sys_role_menu WHERE role_id = :r AND menu_id = :m'),
            {'r': role_id, 'm': menu_id},
        ).scalar()
        > 0
    )


def test_orphan_grants_under_mcp_access_get_their_directory(conn: Any) -> None:
    mcp_dir = conn.execute(sa.text("SELECT id FROM sys_menu WHERE name = 'McpAccess'")).scalar()
    if mcp_dir is None:
        pytest.skip('这个库没有「MCP 接入」目录（自增主键模式）')
    child = conn.execute(sa.text('SELECT id FROM sys_menu WHERE parent_id = :p'), {'p': mcp_dir}).scalars().first()
    assert child is not None, '先断言「MCP 接入」下面有页面'
    # 一个自建的孙级（部署方挂在挪过来的页面下面的那种）
    grandchild = 5_000_000_000_000_547_901
    conn.execute(
        sa.text(
            'INSERT INTO sys_menu (id, title, name, sort, type, status, display, parent_id, created_time) '
            "VALUES (:id, '自建', 'PytestMcpGrandchild', 0, 2, 1, 1, :p, CURRENT_TIMESTAMP)"
        ),
        {'id': grandchild, 'p': child},
    )
    roles = list(conn.execute(sa.text('SELECT id FROM sys_role ORDER BY id')).scalars())
    assert len(roles) >= 3, roles
    holds_child, holds_grandchild, unrelated = roles[:3]
    conn.execute(sa.text('DELETE FROM sys_role_menu WHERE menu_id = :m'), {'m': mcp_dir})
    for role_id, menu_id, pk in ((holds_child, child, 1), (holds_grandchild, grandchild, 2)):
        conn.execute(
            sa.text('INSERT INTO sys_role_menu (id, role_id, menu_id) VALUES (:id, :r, :m)'),
            {'id': 5_000_000_000_000_547_900 + pk, 'r': role_id, 'm': menu_id},
        )
    assert not _granted(conn, holds_child, mcp_dir), '造出来的是孤儿授权'

    migration = _migration()
    assert migration.grant_mcp_dir(conn) == 2
    assert _granted(conn, holds_child, mcp_dir)
    assert _granted(conn, holds_grandchild, mcp_dir)
    assert not _granted(conn, unrelated, mcp_dir), '不持有下级的角色不补'
    # 幂等：再跑一次什么都不补
    assert migration.grant_mcp_dir(conn) == 0
