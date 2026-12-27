"""工作台全局默认布局

Revision ID: bc000000dashboard
Revises: bb000000mcpdirgrant
Create Date: 2026-12-27 01:17:07.143747+08:00

"""

import sqlalchemy as sa

from alembic import op

import backend.common.model

from backend.utils.data_migration import add_menu, delete_by_key, scalar, seeded_pk_mode

# revision identifiers, used by Alembic.
revision = 'bc000000dashboard'
down_revision = 'bb000000mcpdirgrant'
branch_labels = None
depends_on = None


_BUTTONS = [
    (2056556500000000001, 'EditDashboardDefault', '编辑工作台默认布局', 'sys:dashboard:edit'),
    (2056556500000000002, 'PublishDashboardDefault', '发布工作台默认布局', 'sys:dashboard:publish'),
]


def upgrade() -> None:
    op.create_table(
        'sys_dashboard_default',
        sa.Column('id', sa.BigInteger(), autoincrement=False, nullable=False, comment='固定为 1'),
        sa.Column('revision', sa.Integer(), nullable=False, comment='每次保存和发布递增的并发令牌'),
        sa.Column('draft', backend.common.model.UniversalText(), nullable=False, comment='草稿 JSON'),
        sa.Column('version', sa.Integer(), nullable=False, comment='生效版本，0 表示未发布'),
        sa.Column('published', backend.common.model.UniversalText(), nullable=True, comment='生效布局 JSON'),
        sa.Column('published_by', sa.BigInteger(), nullable=True, comment='发布人 ID'),
        sa.Column('published_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='发布时间'),
        sa.PrimaryKeyConstraint('id'),
        comment='全局工作台布局（首次保存草稿时创建唯一一行）',
    )

    # 新能力不跟随仪表盘页面自动授权。
    if seeded_pk_mode():
        for sort, (pk, name, title, perms) in enumerate(_BUTTONS, 1):
            add_menu(op.get_bind(), menu_id=pk, name=name, title=title, perms=perms, sort=sort, parent_name='Dashboard')


def downgrade() -> None:
    if seeded_pk_mode():
        conn = op.get_bind()
        for pk, name, _, _ in _BUTTONS:
            if scalar(conn, 'sys_menu', 'id', name=name) == pk:
                delete_by_key(conn, 'sys_role_menu', menu_id=pk)
                delete_by_key(conn, 'sys_menu', id=pk)
    op.drop_table('sys_dashboard_default')
