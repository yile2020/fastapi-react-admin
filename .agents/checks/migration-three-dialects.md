---
files:
  - "apps/api/backend/alembic/versions/*.py"
  - "apps/api/backend/utils/data_migration.py"
---

# 迁移在 MySQL / PostgreSQL / SQL Server 上都要对，且已发布的迁移不改

本仓库同时支持三种数据库，而 CI 的守卫（`app/task/tests/test_migrations.py`）只证明迁移**能编译、链条不断、模型和迁移一致**。
下面这些写法在一种方言上是绿的，在另一种上**静默写错数据**或要等到回滚那天才炸，守卫都抓不到。
完整的踩坑记录见 `apps/api/backend/alembic/AGENTS.md`。

逐条核对新增或改动的迁移（以及 `data_migration.py` 的 helper）：

1. **进过 tag 的迁移文件不再改。** 修错写一条新迁移。改旧迁移只影响「之后新装的」，已经升过的库对不上而且没人报错（根 `CLAUDE.md`「1.0 起的兼容约定」）。
   判断：`git tag --contains <最早引入该文件的提交>` 非空，或 `git cat-file -e <最近的 release tag>:<文件路径>` 成功，就是已发布。
   只有**能证明**还没进过任何 tag 的迁移可以直接改（#557 就是这样，PR 描述里写明了）。要有正面证据，查不到 tag 不等于没发布：
   - 本 PR 新增的迁移文件（基准分支上还不存在）一定没发布，可以随便改。
   - 基准分支上已有的迁移：**不管本地有没有 tag，都先 `git fetch --tags --force origin`**。本地 tag 可能不全（只有 `v1.2.0`、缺了真正带上
     `ba000000mcpintoopen` 的 `v1.3.0`），拿不全的 tag 做否定判断会把已发布的迁移当成未发布。
     fetch 成功后用 `git tag -l 'v*' --sort=-v:refname | head -1` 取最新 release tag，按上面两条命令判断，两条都不成立才算未发布。
   - 本地已有的 tag 只能用来**证明已发布**（上面任一条成立就是已发布，不用等 fetch）；不能用来证明未发布。
   - fetch 失败、仓库是浅克隆（`git rev-parse --is-shallow-repository` 为 `true`，`git tag --contains` 看不到完整历史），
     或者 fetch 后仍拿不到任何 tag 时，tag 列表是否完整无法确认，**按已发布处理**：照样报这一条，并写明「无法确认 release tag 是否完整，无法确认该迁移是否已发布」，
     请作者给出未发布的依据（例如引入该文件的提交晚于最新 release tag），不要因为查不到就放行。

2. **手拼的 `sa.table(..., sa.column(...))` 里，时间列要带类型。** 没类型时 SQL Server 驱动把带时区的 datetime 按 `datetime2` 绑定，时区被丢掉，东八区快 8 小时，不报错（#557）。
   ```python
   # ❌
   _app = sa.table('open_app', sa.column('id'), sa.column('created_time'))
   # ✅ 同 ba000000mcpintoopen / data_migration._lightweight_table
   _app = sa.table('open_app', sa.column('id'), sa.column('created_time', TimeZone(timezone=True)))
   ```

3. **数据迁移幂等靠业务键判存在，不靠唯一约束冲突。** `ON CONFLICT` / `INSERT IGNORE` / `MERGE` 各只在一种方言上成立。用 `data_migration.insert_if_absent` / `scalar` 这类先查后插的 helper；外键按 `sys_menu.name`、`sys_role.code` 等业务键解析，**不硬编码 ID**（三个方言的种子 ID 不同，生产库的 ID 只在生产库成立）。
   ```python
   # ❌
   op.execute("INSERT INTO sys_role_menu (role_id, menu_id) VALUES (1, 2) ON CONFLICT DO NOTHING")
   # ✅
   grant_menu(conn, row_id=DATA_MIGRATION_PK_BASE + 547_000, role_code='admin', menu_name='McpAccess')
   ```

4. **数据迁移里不调 `snowflake.generate()`。** migrate 容器不该依赖 Redis / 雪花节点。菜单照抄种子里的 ID，纯连接行用 `DATA_MIGRATION_PK_BASE` 下的一段并跳过已占用的号（参考 `bb000000mcpdirgrant`）。

5. **「失败就吞掉」要按方言分支。** PostgreSQL 一条 DDL 失败后整个事务作废，裸 `contextlib.suppress` 会让后面的语句连环 `InFailedSQLTransactionError`；SQL Server 上 `begin_nested()` 反而报错。照抄 `c0000000comments` 的 `_tolerate_already_applied()`（PG 走 SAVEPOINT、其余 suppress、离线模式放行），或者先查再做。

6. **MySQL 上改列类型要把可空性和注释原样写回。** `alter_column(type_=...)` 在 MySQL 编译成 `MODIFY`，没写上的 `NOT NULL` / `COMMENT` 会丢（参考 `q0000000mysqldt`）。

7. **SQL Server 上改「被索引的列」：NULL → NOT NULL 和改类型会被索引挡住（Msg 5074）。** 通常是 downgrade 那一侧：先删索引、改完再建（参考 `ae000000notifybot`、`ax000000mcpmenu`）。只验 upgrade 看不出来。

8. **加 NOT NULL 列用来回填的 `server_default`，随后要 `alter_column(..., server_default=None)` 清掉。** 不清的话升级上来的库和 `create_all` 新建的库不一致，SQL Server 上那个具名默认约束还会挡住以后的 `drop_column`（#401）。

不适用的情况：纯 DDL 的 `op.add_column` / `op.create_table` 且不涉及上面任何一条，就没有问题要报。
报问题时指出是第几条、哪种方言受影响、会怎样坏。
