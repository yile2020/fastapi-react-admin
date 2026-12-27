"""工作流版本冻结展示信息与退回规则

Revision ID: dde46e32c235
Revises: bc000000dashboard
旧版本只能回填升级时定义行上的值，包括已保存但未发布的改名。升级前请核对。
降级将丢弃版本展示信息和退回规则标记。两个方向都不改实例和原始 JSON。

Create Date: 2026-12-27 17:34:49.999126+08:00

"""

import sqlalchemy as sa

from alembic import op

import backend.common.model

# revision identifiers, used by Alembic.
revision = 'dde46e32c235'
down_revision = 'bc000000dashboard'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        'wf_definition_version',
        sa.Column('name', backend.common.model.UniversalStr(length=64), nullable=True, comment='发布名称'),
    )
    op.add_column(
        'wf_definition_version',
        sa.Column('category', backend.common.model.UniversalStr(length=32), nullable=True, comment='发布分组'),
    )
    op.add_column(
        'wf_definition_version',
        sa.Column('icon', backend.common.model.UniversalStr(length=64), nullable=True, comment='发布图标'),
    )
    op.add_column(
        'wf_definition_version',
        sa.Column('description', backend.common.model.UniversalStr(length=256), nullable=True, comment='发布说明'),
    )
    op.add_column('wf_definition_version', sa.Column('sort', sa.Integer(), nullable=True, comment='发布排序'))
    op.add_column(
        'wf_definition_version',
        sa.Column('return_policy', sa.Integer(), nullable=True, comment='退回规则（1 历史路径，2 严格前驱）'),
    )

    # 旧版只有定义行保存过展示信息。逐列取同一条定义（含逻辑删除），保留 NULL 和 0。
    # 库里没有物理外键。孤立的历史版本保留原行且不猜名称。
    keys = ('name', 'category', 'icon', 'description', 'sort')
    definition = sa.table('wf_definition', sa.column('id'), *(sa.column(k) for k in keys))
    version = sa.table(
        'wf_definition_version',
        sa.column('definition_id'),
        sa.column('return_policy', sa.Integer()),
        *(sa.column(k) for k in keys),
    )
    values = {
        k: sa.select(definition.c[k]).where(definition.c.id == version.c.definition_id).scalar_subquery() for k in keys
    }
    op.execute(
        version.update().values({
            **values,
            'name': sa.func.coalesce(values['name'], ''),
            'sort': sa.func.coalesce(values['sort'], 0),
            'return_policy': 1,
        })
    )
    # MySQL 的 MODIFY 要带上已有注释。SQL Server 改可空性需要明确列类型。
    for key, typ, comment in (
        ('name', backend.common.model.UniversalStr(64), '发布名称'),
        ('sort', sa.Integer(), '发布排序'),
        ('return_policy', sa.Integer(), '退回规则（1 历史路径，2 严格前驱）'),
    ):
        op.alter_column('wf_definition_version', key, nullable=False, existing_type=typ, existing_comment=comment)


def downgrade() -> None:
    op.drop_column('wf_definition_version', 'return_policy')
    op.drop_column('wf_definition_version', 'sort')
    op.drop_column('wf_definition_version', 'description')
    op.drop_column('wf_definition_version', 'icon')
    op.drop_column('wf_definition_version', 'category')
    op.drop_column('wf_definition_version', 'name')
