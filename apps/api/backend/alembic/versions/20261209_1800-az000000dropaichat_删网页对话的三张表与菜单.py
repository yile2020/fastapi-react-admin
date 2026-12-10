"""删网页对话的三张表与菜单

Revision ID: az000000dropaichat
Revises: ay000000mcppaths
Create Date: 2026-12-09 18:00:00+08:00

#514（删除内置 Agent，第 1/3 个：后端）。网页对话改由外部 agent 中枢经 MCP 接入（#510），
这边的对话、引擎、模型密钥删掉：

1. **删表** `ai_conversation` / `ai_message` / `ai_provider`。会话记录不迁移（发版说明里写明）。
   三张表之间、和 `ai_tool_invocation` 之间都只有索引、没有外键，顺序无所谓；
   表不在（没装过 AI 插件）就跳过
2. **删菜单**「对话助手」「模型密钥管理」及其按钮（`ai:chat:use` / `ai:provider:*`），连同角色授权。
   按 `sys_menu.name` 定位
3. **「AI 助手」目录**：
   - 下面还挂着 MCP 两页（`AiMcpClient` / `AiToolLog`）—— 🔴 **自增主键的库就是这样**
     （`ax000000mcpmenu` 只在雪花模式下建「MCP 接入」并挪过去）。这时不删它，
     **原地改成「MCP 接入」**（name / 标题 / 路径 / 图标），两页和它们的授权都不动。
     库里已经有「MCP 接入」的话（雪花模式下没挪干净的那几项）就挪过去，再删「AI 助手」
   - 下面空了就删

插件种子 `plugin/ai/sql/*` 整个删了（这个插件只剩导入路径的兼容别名，没有自己的表和菜单），新库由种子带上，
`fba init` 末尾 `stamp head` 不会执行这里。

降级：表按删之前的结构建回来（空表）；菜单只在雪花模式下按种子 ID 补回（同 `ax000000mcpmenu`），角色授权不恢复。
原地改名的「MCP 接入」：雪花库上占着「AI 助手」种子 ID 的那一行改回去（不改的话补菜单撞主键）；自增库上不动。
"""

import sqlalchemy as sa

from alembic import context, op

import backend.common.model

from backend.utils.data_migration import add_menu, delete_by_key, scalar, seeded_pk_mode

# revision identifiers, used by Alembic.
revision = 'az000000dropaichat'
down_revision = 'ay000000mcppaths'
branch_labels = None
depends_on = None

_TABLES = ('ai_message', 'ai_conversation', 'ai_provider')
#: 先删按钮再删页面（子在前）：删到父级时下面已经空了
_MENUS = (
    'UseAiChat',
    'QueryAiProvider',
    'AddAiProvider',
    'EditAiProvider',
    'DeleteAiProvider',
    'AiChat',
    'AiProvider',
)
_DIR = 'AiAssistant'
_MCP_DIR = 'McpAccess'

_CHILDREN = sa.text('SELECT COUNT(*) FROM sys_menu WHERE parent_id = :parent')
_SET_PARENT = sa.text('UPDATE sys_menu SET parent_id = :new WHERE parent_id = :old')
#: 「AI 助手」在种子里的 ID（三个方言同一个）
_DIR_SEED_ID = 2210000000000000001
#: 🔴 中文标题走绑定参数，不写进 SQL 字面量：SQL Server 上 `'…'` 是按库排序规则代码页的 varchar，
#: 默认 Latin1 的库里会存成 `MCP ??`（种子用 `N'…'`、之前的迁移都绑参数，同一个原因）
_UPDATE_DIR = sa.text(
    'UPDATE sys_menu SET name = :name, title = :title, path = :path, icon = :icon, sort = :sort WHERE id = :id'
)
_BACK_TO_AI_DIR = {'name': 'AiAssistant', 'title': 'AI 助手', 'path': '/ai', 'icon': 'mdi:robot-outline', 'sort': 8}
_TO_MCP_DIR = {'name': 'McpAccess', 'title': 'MCP 接入', 'path': '/mcp', 'icon': 'mdi:connection', 'sort': 9}


def _existing_tables() -> set[str]:
    if context.is_offline_mode():
        # 离线 `--sql` 拿不到连接自省，照全删生成
        return set(_TABLES)
    inspector = sa.inspect(op.get_bind())
    return {t for t in _TABLES if inspector.has_table(t)}


def _delete_menu(conn: sa.Connection, name: str) -> None:
    menu_id = scalar(conn, 'sys_menu', 'id', name=name)
    if menu_id is None:
        return
    # 部署方自己挂在这两页下面的菜单（`_MENUS` 以外的）不删，挪到上一级：直接删父级会留下孤儿，
    # `traversal_to_tree` 把孤儿提到根、侧边栏凭空多一条顶层菜单。
    # 挪到「AI 助手」之后由 `_settle_directory` 一起交给「MCP 接入」
    parent_id = scalar(conn, 'sys_menu', 'parent_id', id=menu_id)
    conn.execute(_SET_PARENT.bindparams(new=parent_id, old=menu_id))
    delete_by_key(conn, 'sys_role_menu', menu_id=menu_id)
    delete_by_key(conn, 'sys_menu', id=menu_id)


def _settle_directory(conn: sa.Connection) -> None:
    """「AI 助手」目录：下面还有东西就交给「MCP 接入」，空了就删。

    🔴 不能按「目录连同下级一起删」：自增主键的库上 MCP 两页（`AiMcpClient` / `AiToolLog`）还挂在它下面（#521）
    """
    old_dir = scalar(conn, 'sys_menu', 'id', name=_DIR)
    if old_dir is None:
        return
    if conn.execute(_CHILDREN.bindparams(parent=old_dir)).scalar():
        mcp_dir = scalar(conn, 'sys_menu', 'id', name=_MCP_DIR)
        if mcp_dir is None:
            # 自增模式：目录原地改名，下面的两页、两页的授权、目录自己的授权都不用动
            conn.execute(_UPDATE_DIR, {**_TO_MCP_DIR, 'id': old_dir})
            return
        conn.execute(_SET_PARENT.bindparams(new=mcp_dir, old=old_dir))
    _delete_menu(conn, _DIR)


def upgrade() -> None:
    existing = _existing_tables()
    for table in _TABLES:
        if table in existing:
            op.drop_table(table)

    if context.is_offline_mode():
        return
    conn = op.get_bind()
    for name in _MENUS:
        _delete_menu(conn, name)
    _settle_directory(conn)


def downgrade() -> None:
    existing = _existing_tables() if not context.is_offline_mode() else set()
    if 'ai_conversation' not in existing:
        op.create_table(
            'ai_conversation',
            sa.Column('id', sa.BigInteger(), autoincrement=False, nullable=False, comment='雪花算法主键 ID'),
            sa.Column('user_id', sa.BigInteger(), nullable=False, comment='所属用户 ID'),
            sa.Column('title', backend.common.model.UniversalStr(length=128), nullable=False, comment='会话标题'),
            sa.Column('provider_id', sa.BigInteger(), nullable=True, comment='使用的供应商 ID'),
            sa.Column('created_time', backend.common.model.TimeZone(timezone=True), nullable=False, comment='创建时间'),
            sa.Column('updated_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='更新时间'),
            sa.Column(
                'deleted', sa.BigInteger(), server_default='0', nullable=False, comment='是否已删除（0：否；id：是）'
            ),
            sa.Column('deleted_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='删除时间'),
            sa.PrimaryKeyConstraint('id'),
            comment='AI 会话表',
        )
        op.create_index(op.f('ix_ai_conversation_id'), 'ai_conversation', ['id'], unique=True)
        op.create_index(op.f('ix_ai_conversation_user_id'), 'ai_conversation', ['user_id'], unique=False)
    if 'ai_message' not in existing:
        op.create_table(
            'ai_message',
            sa.Column('id', sa.BigInteger(), autoincrement=False, nullable=False, comment='雪花算法主键 ID'),
            sa.Column('conversation_id', sa.BigInteger(), nullable=False, comment='会话 ID'),
            sa.Column(
                'role',
                backend.common.model.UniversalStr(length=16),
                nullable=False,
                comment='角色（user/assistant/tool）',
            ),
            sa.Column('content', backend.common.model.UniversalText(), nullable=False, comment='文本内容'),
            sa.Column('tool_calls', backend.common.model.UniversalText(), nullable=True, comment='工具调用 JSON'),
            sa.Column(
                'tool_call_id',
                backend.common.model.UniversalStr(length=64),
                nullable=True,
                comment='工具返回对应的调用 ID（role=tool 时有值）',
            ),
            sa.Column('created_time', backend.common.model.TimeZone(timezone=True), nullable=False, comment='创建时间'),
            sa.PrimaryKeyConstraint('id'),
            comment='AI 会话消息表',
        )
        op.create_index(op.f('ix_ai_message_conversation_id'), 'ai_message', ['conversation_id'], unique=False)
        op.create_index(op.f('ix_ai_message_created_time'), 'ai_message', ['created_time'], unique=False)
        op.create_index(op.f('ix_ai_message_id'), 'ai_message', ['id'], unique=True)
    if 'ai_provider' not in existing:
        op.create_table(
            'ai_provider',
            sa.Column('id', sa.BigInteger(), autoincrement=False, nullable=False, comment='雪花算法主键 ID'),
            sa.Column(
                'name', backend.common.model.UniversalStr(length=64), nullable=False, comment='供应商名称（展示用）'
            ),
            sa.Column(
                'provider_type',
                backend.common.model.UniversalStr(length=32),
                nullable=False,
                comment='类型（openai/deepseek/qwen/glm/custom），只影响默认值与展示',
            ),
            sa.Column(
                'base_url',
                backend.common.model.UniversalStr(length=256),
                nullable=False,
                comment='OpenAI 兼容接口地址，必须带 /v1',
            ),
            sa.Column('model', backend.common.model.UniversalStr(length=128), nullable=False, comment='默认模型名'),
            sa.Column(
                'api_key_cipher', backend.common.model.UniversalText(), nullable=False, comment='API Key 密文（AES）'
            ),
            sa.Column(
                'api_key_mask',
                backend.common.model.UniversalStr(length=64),
                nullable=False,
                comment='API Key 掩码（展示用）',
            ),
            sa.Column('timeout', sa.Integer(), nullable=False, comment='请求超时（秒）'),
            sa.Column('verify_ssl', sa.Boolean(), nullable=False, comment='是否校验 TLS 证书（内网自签需关）'),
            sa.Column('max_retries', sa.Integer(), nullable=False, comment='失败重试次数'),
            # `g0000000aiproxy` 加的；不带 DEFAULT（`au000000aiproxydefault` 清掉了）
            sa.Column('use_proxy', sa.Boolean(), nullable=False, comment='是否走系统代理（内网网关按实际可达路径选）'),
            sa.Column('is_default', sa.Boolean(), nullable=False, comment='是否默认供应商'),
            sa.Column('status', sa.Integer(), nullable=False, comment='状态（0：停用、1：正常）'),
            sa.Column('remark', backend.common.model.UniversalText(), nullable=True, comment='备注'),
            sa.Column('created_by', sa.BigInteger(), nullable=True, comment='创建者 ID'),
            sa.Column('created_time', backend.common.model.TimeZone(timezone=True), nullable=False, comment='创建时间'),
            sa.Column('updated_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='更新时间'),
            sa.Column(
                'deleted', sa.BigInteger(), server_default='0', nullable=False, comment='是否已删除（0：否；id：是）'
            ),
            sa.Column('deleted_time', backend.common.model.TimeZone(timezone=True), nullable=True, comment='删除时间'),
            sa.PrimaryKeyConstraint('id'),
            comment='AI 模型供应商表',
        )
        op.create_index(op.f('ix_ai_provider_id'), 'ai_provider', ['id'], unique=True)

    if context.is_offline_mode() or not seeded_pk_mode():
        return
    conn = op.get_bind()
    # 🔴 升级时「AI 助手」被原地改成了「MCP 接入」（雪花库上，下面挂着东西、又没有别的「MCP 接入」时）：那一行还占着
    # 「AI 助手」的种子 ID，`add_menu` 只按名字判存在，直接插就撞主键（评审发现，实测 UniqueViolation）。改回去就行
    if scalar(conn, 'sys_menu', 'id', name=_MCP_DIR) == _DIR_SEED_ID:
        conn.execute(_UPDATE_DIR, {**_BACK_TO_AI_DIR, 'id': _DIR_SEED_ID})
    # 种子里的 ID（`plugin/ai/sql/*/init_snowflake.sql`，#514 删掉之前那份）
    add_menu(
        conn, menu_id=_DIR_SEED_ID, name=_DIR, title='AI 助手', path='/ai', icon='mdi:robot-outline',
        menu_type=0, sort=8, display=1,
    )  # fmt: skip
    add_menu(
        conn, menu_id=2210000000000000002, name='AiChat', title='对话助手', parent_name=_DIR, path='/ai/chat',
        icon='mdi:chat-processing-outline', menu_type=1, sort=1, display=1,
    )  # fmt: skip
    add_menu(
        conn, menu_id=2210000000000000003, name='AiProvider', title='模型密钥管理', parent_name=_DIR,
        path='/ai/provider', icon='mdi:key-variant', menu_type=1, sort=2, display=1,
    )  # fmt: skip
    add_menu(
        conn, menu_id=2210000000000000005, name='UseAiChat', title='发起对话', parent_name='AiChat', perms='ai:chat:use'
    )
    for menu_id, name, title, perms, sort in (
        (2210000000000000006, 'QueryAiProvider', '查询', 'ai:provider:list', 0),
        (2210000000000000007, 'AddAiProvider', '新增', 'ai:provider:add', 1),
        (2210000000000000008, 'EditAiProvider', '修改', 'ai:provider:edit', 2),
        (2210000000000000009, 'DeleteAiProvider', '删除', 'ai:provider:del', 3),
    ):
        add_menu(conn, menu_id=menu_id, name=name, title=title, parent_name='AiProvider', perms=perms, sort=sort)
