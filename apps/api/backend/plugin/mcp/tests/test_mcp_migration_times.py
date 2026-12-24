"""迁移 `ba000000mcpintoopen` 搬凭据、以及共用的 `add_menu`：时间要原样落库，不丢时区。

🔴 迁移里手拼的 `sa.column('created_time')` 不带类型时，SQL Server 的驱动把带时区的 datetime 当 `datetime2` 绑定，
`17:00 +08:00` 存成 `17:00 +00:00`（快 8 小时），不报错。只有 SQL Server 会红 —— CI 的 `pytest · SQL Server` 跑得到。
在测试库的一个事务里建回旧表、跑迁移的函数、读库断言，最后回滚。
"""

import importlib.util

from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine

from backend.common.model import TimeZone
from backend.database.db import get_database_url
from backend.utils.data_migration import add_menu
from backend.utils.timezone import timezone

_VERSIONS = Path(__file__).resolve().parents[3] / 'alembic' / 'versions'
_PK = 5_000_000_000_000_556_001
_CLIENT_ID = 'pytest-migration-times'
_SEEDED_ONLY = '这个库没有「MCP 接入」目录（自增主键模式）'


def _migration() -> Any:
    path = next(_VERSIONS.glob('*ba000000mcpintoopen*.py'))
    spec = importlib.util.spec_from_file_location('ba000000mcpintoopen', path)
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


def _times(c: Any, table: str, names: tuple[str, ...], **key: Any) -> tuple[datetime, ...]:
    """带类型地读：三种库读回来都是带时区的时刻"""
    t = sa.table(table, *[sa.column(n, TimeZone(timezone=True)) for n in names], *[sa.column(k) for k in key])
    row = c.execute(sa.select(*[t.c[n] for n in names]).where(*[t.c[k] == v for k, v in key.items()])).one()
    return tuple(row)


def _is_now(value: datetime) -> bool:
    # 丢了时区会差出整个偏移（应用时区是东八区时 8 小时）；一小时足够盖住数据库和本机的时钟误差
    return abs(value - timezone.now()) < timedelta(hours=1)


def test_credential_times_survive_upgrade_and_downgrade(conn: Any) -> None:
    if conn.dialect.name == 'mysql':
        pytest.skip('MySQL 的 DDL 会提交事务，这里建的表回滚不掉')
    migration = _migration()
    now = timezone.now().replace(microsecond=0)
    created, updated, used = now - timedelta(days=30), now - timedelta(days=2), now - timedelta(minutes=5)
    with Operations.context(MigrationContext.configure(conn)):
        migration._create_old_table()
    typed = ('last_used_time', 'created_time', 'updated_time')
    old = sa.table(
        'ai_mcp_client',
        *[sa.column(c, TimeZone(timezone=True)) if c in typed else sa.column(c) for c in migration._OLD_COLUMNS],
    )
    conn.execute(
        sa.insert(old).values(
            id=_PK,
            client_id=_CLIENT_ID,
            name='迁移时间',
            token_sha256='0' * 64,
            token_hint='fra_mcp_',
            act_as='["*"]',
            allow_superuser=False,
            allow_write=False,
            rate_per_minute=60,
            status=1,
            last_used_time=used,
            created_time=created,
            updated_time=updated,
            deleted=0,
        )
    )

    # 升级：旧表 → 应用
    migration._copy_credentials(conn, has_app=True)
    moved = _times(conn, 'open_app', ('created_time', 'updated_time', 'mcp_last_used_time'), mcp_client_id=_CLIENT_ID)
    assert moved == (created, updated, used)

    # 降级：应用 → 旧表，应用软删
    conn.execute(sa.text('DELETE FROM ai_mcp_client'))
    migration._copy_back(conn)
    back = _times(conn, 'ai_mcp_client', ('created_time', 'updated_time', 'last_used_time'), client_id=_CLIENT_ID)
    assert back == (created, updated, used)
    (deleted_time,) = _times(conn, 'open_app', ('deleted_time',), mcp_client_id=_CLIENT_ID)
    assert _is_now(deleted_time)


def test_downgrade_menu_created_time(conn: Any) -> None:
    if conn.execute(sa.text("SELECT id FROM sys_menu WHERE name = 'McpAccess'")).scalar() is None:
        pytest.skip(_SEEDED_ONLY)
    _migration()._menus_down(conn)
    assert _is_now(*_times(conn, 'sys_menu', ('created_time',), name='AiMcpClient'))


def test_add_menu_created_time(conn: Any) -> None:
    if conn.execute(sa.text("SELECT id FROM sys_menu WHERE name = 'McpAccess'")).scalar() is None:
        pytest.skip(_SEEDED_ONLY)
    assert add_menu(conn, menu_id=_PK, name='PytestMigrationTimes', title='迁移时间')
    assert _is_now(*_times(conn, 'sys_menu', ('created_time',), name='PytestMigrationTimes'))
