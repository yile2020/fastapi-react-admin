"""单独编译版本快照迁移的升级和降级，覆盖有存量数据的加列顺序。"""

from io import StringIO
from pathlib import Path

import pytest

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory


@pytest.mark.parametrize('dialect', ['postgresql', 'mysql', 'mssql'])
def test_compile_publication_migration(dialect: str) -> None:
    cfg = Config()
    cfg.set_main_option('script_location', str(Path(__file__).resolve().parents[3] / 'alembic'))
    migration = ScriptDirectory.from_config(cfg).get_revision('dde46e32c235').module
    buf = StringIO()
    ctx = MigrationContext.configure(
        dialect_name=dialect, opts={'as_sql': True, 'output_buffer': buf, 'literal_binds': True}
    )
    if dialect == 'mssql':
        # 离线编译没有真实连接，列注释需要知道默认 schema。
        ctx.dialect.default_schema_name = 'dbo'
    with Operations.context(ctx):
        migration.upgrade()
        migration.downgrade()
    sql = buf.getvalue()
    ddl, update = sql.split('UPDATE wf_definition_version')
    assert 'return_policy' in ddl and 'NOT NULL' not in ddl
    assert 'wf_definition.id = wf_definition_version.definition_id' in update
    assert update.index('NOT NULL') < update.index('DROP COLUMN')
    assert update.count('DROP COLUMN') == 6 and 'wf_instance' not in sql
    if dialect == 'mssql':
        assert 'NVARCHAR(256)' in ddl
