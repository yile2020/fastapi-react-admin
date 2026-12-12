# plugin/mcp —— MCP 能力接入（工具 · 安全闸门 · 外部系统凭据 · 写操作本人确认）

> 应用级插件，#513 从 `plugin/ai` 拆出来：这边以后不做 Agent，只通过 MCP 把能力提供给 agent 中枢（总览 #510）。
> 接口在 `/api/v1/mcp/*`（网关 `/api/v1/mcp`），旧路径 `/api/v1/ai/*` 并存到 2.0（#521）；网关的确认与身份边界在
> [`gateway` 子分册](gateway/AGENTS.md)，dispatcher 的失败分支在 [`core` 子分册](core/AGENTS.md)。
>
> 这份文件是 [`apps/api` 分册](../../../AGENTS.md) 的**子分册**，Claude Code 读到本目录下的
> 文件时才把它加载进上下文（惰性加载）。跨模块的硬纪律只在根 `CLAUDE.md` 里有一份；
> **新增结论请追加到离代码最近的那一份**。

## 一层焊死：`core/dispatcher.py`

🔴 **dispatcher 是唯一的执行通路**：权限码过滤 / 数据范围继承 / 写操作本人确认 / 审计落库全在这里。
谁来调（网页对话的引擎、MCP 网关、以后的入口）对系统来说都是**不受信任的建议者**，只能提议调用某个工具；
入口手上**没有可执行体**（拿到的是 `ToolSchema`，纯数据），要执行唯一的路是 `tool_dispatcher.dispatch(ToolCallRequest(...), ctx)`。
安全逻辑一旦下沉进某个入口，就会变成「每接一个入口写一遍」——两套相似但独立的东西必然漂移，漂移的表现是静默越权
（[`common/security` 分册](../../common/security/AGENTS.md) 里反复出现的失败模式）。

| 搬家后的位置（#513） | 管什么 |
|---|---|
| `core/`（`dispatcher` · `registry` 的 `@ai_tool` · `permission` · `ports` · `events`） | 工具层；`plugin/ai/core/{registry,ports}.py` 留兼容别名到 2.0 |
| `gateway/` | MCP 网关（鉴权 · 令牌 · 服务）；`hooks.py` 把它挂到主应用 |
| `tools/` | 内置工具；别的插件的工具在各自的 `ai_tools.py` |
| `service/confirm_service.py` + `api/v1/confirm.py` | 写操作本人确认（网页对话用 `on_settled` 挂回调把结果写回卡片） |
| `model/`（`ai_tool_invocation`，表名不改） | 工具调用审计。外部系统凭据 #515 起长在能力开放的应用上（`open_app.mcp_*`，见文末「#515」一节） |

⚠️ 插件有 `model/` 就必须带 init / destroy 脚本，而脚本校验器只收 `select / insert / …` 开头的语句（注释单独成段也会被拒）。

## 🔴 工具权限判定必须跟 `rbac_verify` 同步改

`core/permission.py` 是照着 `common/security/rbac.py: rbac_verify()` 的分支逐条写的
（前者返回布尔用于过滤清单，后者抛异常用于拦请求）。**改 `rbac_verify` 的判据时这里要跟着改**——
两边分叉的表现是：界面上点不到的按钮，换成"让 AI 帮我做"就能做。

其中 `user_can_mutate()` 那条**不是多余的**：`rbac_verify` 对非 GET 请求额外要求
`is_staff`，而工具调用不经过 HTTP 方法，够不着那道闸。守卫在
`tests/test_ai_security.py::test_mutating_requires_is_staff`，**做过变异检验**
（摘掉 `is_staff` 判断那条测试当场红）。

## 🔴 行级数据权限由 dispatcher 锚定，不靠「中间件反正会设」

`DataScopedCRUD._data_scope_condition()` 在 `_current_user` 为 `None` 时
**不加任何过滤**（= 看全部）。那是给 Celery / CLI / 启动期用的 fail-open，
对它们是对的——那些路径没有「谁在看」这个概念。

🔴 **但 `set_current_user()` 全仓只有 `middleware/jwt_auth_middleware.py` 调。**
今天只有网页 SSE 一个入口、走 JWT，所以没事；设计里「入口可插拔」那一层一旦落地
（API key / MCP / sidecar），新入口忘了设上下文就是**受限用户通过 AI 拿到全量数据**，
而接口返回 200、审计记「成功」、界面一切正常——没有任何现象。

所以 `dispatch()` 自己用 `scoped_to_user(ctx.user)`（`common/security/data_scope.py`）
把上下文建起来再执行 handler。它是工具执行的**唯一**通路，在这里锚定 =
以后加入口不用再想这件事。

守卫：`tests/test_ai_security.py::TestDispatcherAnchorsDataScope`，**做过变异检验**
（摘掉 `scoped_to_user` / 换成不还原的裸 `set_current_user`，各打红一条）。

⚠️ **这两条测试必须在干净的上下文里跑** —— 在已经设好上下文的情况下测，
测的是中间件而不是这道闸。

🔴 **而且「还原」那条的断言必须和 dispatch 在同一个协程里。** 第一版写的是
`asyncio.run(dispatch(...))` 然后在外面读 `_current_user`，那条测试**永远不会失败**：
`asyncio.run` 把协程放进一个新任务，任务拿的是上下文的**副本**，里面的 `set`
传不回调用方。是变异检验抓出来的——它当时是绿的，而且看起来完全合理。

## 🔴 数据范围：什么都不做才是对的，加一句 bypass 就漏

`jwt_auth_middleware` 已经把当前用户写进了 `data_scope` 的 ContextVar，所以工具走
service 层时**自动**继承调用者的可见范围。反过来说：谁在工具里图省事调一句
`bypass_data_scope()`，受限用户就会通过 AI 看到全量数据——而那个豁免的本意是给
"非展示的内部读"（登录查重、冲突检查）用的。

⚠️ **例外是部门**：`dept_service.get_tree` 的数据过滤是**显式入参**（`data_filter`），
不走 ContextVar。所以 `tools/dept_tools.py` 必须自己算一遍
`filter_data_permission_for_user(ctx.user, Dept)`——少了它，只该看见本部门的人
问"有哪些部门"会拿到整棵组织树。

## 🔴 布尔列不能用 `.is_(True)` —— SQL Server 上是非法语法

`crud_provider.clear_default()` 第一版写的是 `AiProvider.is_default.is_(True)`，
SQLAlchemy 把它编译成 `is_default IS 1`，**SQL Server 直接语法错**：
`Incorrect syntax near '1'` → 创建默认供应商的接口 500。
实测踩到（PostgreSQL 上不会报，所以本地默认库换成 PG 之后更难发现）。

用 `== True`（配 `# noqa: E712`）：它在 SQL Server 上渲染成 `= 1`、在 PG 上是 `= true`。

⚠️ 同一族里还有一个**更阴**的：`deleted.is_(False)` 在 SQL Server 上**不报错，
只是永远匹配不到**（`app/task/tests/test_scheduler.py` 记过）。
判据：**凡是拿布尔/整数列做条件，用 `==`，不要用 `.is_()`**；
`.is_()` 只留给真正的 `NULL` 判断。

## 🔴 筛选参数要对齐三层，少一层都是「死控件」

审计列表的「调用时间」范围踩过一次，症状是**筛选条件完全不起作用**，而每一层看起来都对：
URL 变了、请求发出去了、接口返回 200、页面照常渲染——只是返回的始终是全量。

根因是三层里断了一层，而**每一处断法都不报错**：

| 断在哪 | 表现 |
|---|---|
| DAO 收了参数、接口没声明 | **FastAPI 静默丢弃**未声明的查询参数。这次就是它 |
| 接口声明了、没往 DAO 传 | 最阴的一种：签名对齐、类型检查过、OpenAPI 里也看得见那个参数 |
| DAO 声明了、没拼进 `kwargs` | SQL 里压根没有那个 WHERE |

守卫是 `tests/test_ai_security.py::TestLogFilterParams` 四条，**每条都做过变异检验**
（摘掉签名 / 删一处透传 / 让 `created_time__le` 不生效，各自打红对应的那一条）。
**新增筛选维度时不用改测试**——它是按签名求差集的，漏了哪一侧当场红；
只有「接口上刻意不开」的参数要进 `EXEMPT`（现在只有 `user_id`）。

⚠️ **别拿渲染出来的日期字符串做断言。** `TimeZone` 列类型会把带时区的入参
`astimezone()` 到 `DATETIME_TIMEZONE`，传 UTC 的 `2030-12-31 23:59:59` 渲染出来是
`2031-01-01 07:59:59+08:00`——按日期子串断言会把一次**正确**的时区换算误判成
「过滤没生效」。实测被自己坑过一次，现在断言的是绑定值。

## 🔴 确认令牌：先验归属、再用 `DELETE` 的返回值抢占

`confirm_service.confirm_stream`（#513 前是 `chat_service.confirm_tool`）是变更类工具**唯一**的执行入口，两处原来都是静默错的：

| 症状 | 根因 | 修法 |
|---|---|---|
| 同一个确认被执行多次（双击 / 网络重试 / 两个标签页） | 「`GET` 到就算数、再 `DELETE`」不是原子的 | 以 `DELETE` 返回 1 为准，只有删到的那一个执行 |
| 别人拿到令牌试一次，本人点确认只看到「已过期」 | 先删令牌再比 `user_id` | 归属校验挪到抢占之前（只读不删） |

**实测证据**（`tests/test_ai_confirm.py`，真实 Redis）：修复前 5 个并发确认**执行了 5 次**；
陌生人试一次后本人得到 `confirm_expired`。修复后两条转绿，连跑 3 次稳定。

🔴 **竞态测试必须先预热连接池，否则假绿。** 第一版没预热就是绿的：冷池里第一个请求
复用 `SET` 留下的连接，其余的都在建新连接（connect + AUTH），等它们发出 `GET` 时
第一个早已读完删完。直接探针实测：冷池 5 个并发只有 1 个读到令牌，热池 5 个全读到。
**生产的连接池是热的**，测冷池等于测一个不存在的现实。

⚠️ 用真实 Redis 而不是 mock：竞态窗口就是「读」和「删」之间那两次网络往返，
mock 掉 Redis 就把窗口一起 mock 没了。

## 写操作工具：预演 → 确认 → 执行

现有的变更类工具：部门 `dept_create` / `dept_rename` / `dept_set_leader`，角色 `role_create` / `role_rename` /
`role_set_status` / `role_update_menus`，菜单 `menu_create` / `menu_set_status`。删除一个都没开
（不可逆，且牵连下级、用户和角色授权）。新增写操作工具照这四条：

- 🔴 **必须带 `preview`**，注册期强制（没有就 `TypeError`）。没有它，确认卡片上只剩
  「工具名 + 参数」——`dept_id: "2048…"` 对人什么都没说，「人点头」退化成走过场
- 🔴 **预演和执行共用 service 的同一份校验**（`dept_service.check_create / check_update`，
  `create / update` 内部也调它）。另写一份「预演用的校验」迟早漂移：预演说能做、执行说不能（人白点一次确认），
  或者预演说不能、执行其实能 —— 两种都不报错，只是人看到的和系统做的不是一回事
- **预演失败不发令牌**：dispatcher 先跑 preview，抛异常就直接回 `failed`（原因回给模型转告用户），
  不弹确认卡片。预演和执行都经 `_invoke`，**都在调用者的数据范围里跑** ——
  `dept_dao` 是 `DataScopedCRUD`，范围外的部门（含上级）对工具来说就是不存在
- **提交后动作挂 `ctx.background_tasks`**（如清用户缓存），由开会话的一方在 commit 之后执行；
  提交前清缓存，并发请求会把旧数据重新缓存回去

⚠️ 改名必须显式带原 `parent_id`：`UpdateDeptParam` 里它是可选的，漏传时 `check_update`
按「挪到顶级」去找同名兄弟，真正的兄弟查不到 —— 同一上级下出现两个同名部门，不报错。

**实测证据**（`tests/test_ai_write_tools.py`，真实测试库不提交 + 真实 Redis）：
建 → 改名往返、同级重名在预演拦住、受限范围用户改不到范围外部门（连伪造 `pre_approved` 也不行）。
**变异检验**三处各打红：去掉 `_rename_param` 的 `parent_id`（「改名撞同级兄弟」那条红）·
`_invoke` 去掉 `scoped_to_user`（范围那三条红）· 跳过预演（预演闸那几条红）。

⚠️ 测试会话是 `autoflush=False`，断言前要 `flush()`；结束要回滚，所以断言用的值得在会话里先取出来
（回滚后 ORM 实例失效，`DetachedInstanceError`）。

⚠️ 现在的预演是「会变成什么」的**一句话描述**，不是字段级 diff。改的字段多起来（改上级、改状态）
时再考虑结构化预览。

### 角色 / 菜单这一组（#116）的几条判断

- 🔴 **`role_update_menus` 授予连上级、收回连下级。** 权限码是逐个菜单算的（`rbac.collect_allowed_perms`
  只看角色授没授这一项，不看授没授它的上级）：只给按钮不给它所在的页面，权限码生效了、页面却进不去；只收「用户管理」、
  留着下面的按钮，`sys:user:del` 照样生效。自动带上的那几项在预演里标「一并带上」，人看得见
- 🔴 **刻意没有「改菜单名」。** 界面上的菜单名走 `@admin/i18n: menuTitle`：中文下是库里的标题，其它语言下内置菜单显示
  按路由地址预置的译名（#143 之前连中文都改不动）。做成工具就是「卡片说改好了、英文界面没变」
- 🔴 **`menu_set_status` 的预演要说出「连带了什么」。** #143 起停用目录 / 页面 = 连同整棵下级一起关掉（侧边栏不下发、下级按钮的
  权限码失效，见 [`common/security` 分册](../../common/security/AGENTS.md)「停用的菜单按上级算」），所以预演列出「和它下面的 N 项」
  和会失效的权限码。**上级停用着的菜单当场拒绝**：它整棵都不生效，单独启停它看不出任何变化。
  （#143 之前这个工具只收带权限码的菜单项 —— 那时停用目录什么都不会变）
- 改名 / 启停不会顺手清掉别的字段，**靠的是 DAO 的 `exclude_unset`**（`update_model_by_column`），不是工具里带原值。
  第一版注释写的是「漏带就被打回默认值」，变异一跑（把原值从参数里拿掉）测试照样绿 —— 推断错了，注释已改
- 工具的权限码必须是后端守卫过、种子里也有的码：`test_ai_security.py::test_every_tool_perm_is_a_guarded_api_code_in_the_seed`
  （三方对账的第四方；只在种子里缺的话，只有超管看得见那个工具，清单里只是「少了一个」）

**实测证据**（`tests/test_ai_role_menu_tools.py` 19 条，真实测试库不提交 + 真实 Redis，全部读回库里断言）：
**变异检验** 7 处各打红：授予不带上级 · 收回不带下级 · 改菜单不挂清缓存任务 · 上级停用着照样启停（#143 起，原来这一处是「无权限码的菜单照样停用」）·
后端不校验路由地址 · 工具权限码不在种子里 · 菜单写入规则整个拿掉（`test_menu_write_rules.py` 4 条红）。
三处没打红、查明是等价变异：角色改名 / 菜单停用不带原值（两处，`exclude_unset` 兜着）· 只在预演里绕过数据范围
（`check_update` 里还有一道按范围的查询）。

## 🔴 只读工具要真跑一遍：service 签名会被别的 PR 改掉

#108 删了 `DeptService.get_tree()` 的 `leader` 参数、把部门的 `leader` 改成 `leader_id`；
#105 在它之后合并，两个 PR 各自 CI 全绿，合起来：

| 工具 | 表现 |
|---|---|
| `dept_list` | 每次 `unexpected keyword argument 'leader'`。模型拿着参数错误重试到 5 轮上限，报「请把问题拆小一些」—— 像模型笨，不像代码坏 |
| `dept_create` | **静默**：pydantic 丢掉未知字段 `leader`，确认卡片写着「负责人：张三」，建出来没有负责人 |

`test_ai_read_tools.py` 把每个只读工具在真实测试库上跑一遍（修复前 `dept_list` 实测红）。
⚠️ 那句「参数错误」本身也误导（#498）：参数早按 schema（从签名生成）查过，之后的 TypeError 是代码 bug —— 现在记日志、回「工具内部出错」；类型 / 形状不对（传 null、传成数组）在调用前按签名生成的模型校验掉、回「参数不正确」（数字 ID 照收，取值范围留给工具自己报）（`test_ai_dispatch_errors.py`，各条变异都红）。
负责人后来按名字补回来了，见下面「负责人：名字 → 用户 ID」。
⚠️ 「工具参数 → schema 字段名」这一类静默丢弃，只读冒烟测试抓不到 —— 写操作工具要像
`test_ai_write_tools.py` 那样建完读回来断言。

## 🔴 审计写失败，必须只坏审计那一行

`_audit` 原来只 `try/except` 吞异常。吞掉的是 Python 异常，**会话已经坏了**：flush 失败后
SQLAlchemy 把整个事务标成待回滚，这一轮对话里后面每个工具都 `PendingRollbackError` →「执行失败」。
现在放进 `begin_nested()`（SAVEPOINT）。

**实测证据**（`tests/test_ai_audit.py`）：用一个名字超过列宽的工具触发真实的数据库报错，
修复前同一会话里下一个 `dept_list` 失败、连计数查询都 `PendingRollbackError`；修复后通过，
且后面的审计照常写入。最早是脚本里没初始化雪花算法时撞到的（审计取不到 ID）。

## MCP 网关（`/api/v1/ai/mcp`，只读）

第二个入口：外部系统（pis-agent、Claude Desktop、Cursor…）以 MCP Streamable HTTP（无状态 + JSON）
调 `@ai_tool`。**它不执行工具**：清单走 `visible_schemas()`，调用走 `dispatch()`，
和网页对话同一份权限 / 数据范围 / 审计。开关在 `plugin.toml` 末尾；凭据在「能力开放 → 应用管理」的行操作「MCP」里发（#515 之前是单独的 `ai_mcp_client` 表 +「MCP 凭据」页）。人工确认与发凭据的身份边界（#314）见 [`gateway` 子分册](gateway/AGENTS.md)。

🔴 **身份是外部系统声明的**（M2M 凭据 + `X-Acting-User`），所以只能信到「这个凭据被允许代表谁」：

| 闸 | 在哪 | 不做的后果 |
|---|---|---|
| 凭据只存 sha256，按哈希等值查（比对的是哈希，时间泄露不出明文） | `auth.py` | 库 / 配置泄露 = 凭据泄露 |
| `act_as` 白名单 | `auth.py` | 一份凭据能代表全公司任何人 |
| **默认不能代表超管**（`allow_superuser` 显式开） | `auth.py` | 泄露的凭据 + `X-Acting-User: admin` = 整个系统 |
| 用户走 `get_jwt_user()` | `auth.py` | 网页上登不进来的人（停用账号 / 部门 / 角色）经 MCP 照样能被代表 |
| 写操作拒绝 —— **拦在 dispatcher**（`ctx.read_only`），不只拦在网关 | `core/dispatcher.py` | 清单里不出现不等于调不到：外部系统可以直接调名字；拦在网关的话下一个入口还得再记一遍，而且拒绝不进审计 |
| 凭据级 `tools` 白名单只能收窄 | `server.py` | —— |
| 审计带 `channel = mcp:<client>` | 迁移 `h0000000aichannel` | 出了事只查得到「张三调的」，查不到是哪个系统替他调的 |

三条装配上的坑（都是实测出来的）：

- 🔴 **必须进 JWT 中间件的放行名单**（`hooks.py`）。外部系统的 Bearer 不是 JWT，不放行会被中间件当坏
  token 先拒掉（401「Token 无效」），请求到不了网关
- 🔴 **用精确路径的 `Route`，不用 `app.mount`**：mount 下不带斜杠的 URL 被 307，MCP 客户端多数不跟重定向
- 🔴 **会话管理器要由插件 `lifespan` 拉起**：mount / Route 进来的子应用的 lifespan 不会执行。
  SDK 的 DNS rebinding 防护默认只认 localhost 的 Host 头，部署到域名会 421 —— 每个请求都要
  Bearer，所以关掉
- 鉴权在外层 ASGI 做完，结果放 `scope['state']`，处理函数读 `ctx.request.state`。不用 ContextVar：
  MCP 处理函数跑在会话管理器自己的任务组里

**实测证据**：
- `tests/test_ai_mcp.py` 14 条，全走真实 HTTP + 测试库。**变异检验** 7 处各打红：dispatcher 不拦只读 ·
  清单不滤写工具 · 网关 `read_only=False` · 调用不查凭据白名单 · 不拦超管 · 不查 `act_as` ·
  不放行 JWT 中间件（这一条红 11 条）
- 起真实 uvicorn（连 `fba_test`），用**官方 `mcp` Python 客户端**连：代理 `admin` 看到 9 个只读工具、
  `dept_list` 返回真数据（ID 是字符串）、`dept_create` 被拒并提示回网页端；代理 `test`（STAFF）只有 3 个、
  调 `dept_list` 被拒；白名单外的 `zhangwei` 在 HTTP 层 403。4 次调用对应 4 行 `channel=mcp:e2e` 审计
- 装配坑也各撤一次验过：去掉插件 `lifespan` → `RuntimeError: Task group is not initialized`；
  打开 DNS rebinding 防护（只认 localhost）→ `421 Invalid Host header`

### 限流：按凭据，不按 IP、不按代理用户

`AI_MCP_RATE_PER_MINUTE`（默认 120），凭据里 `rate_per_minute` 可单独覆盖；超了在 HTTP 层 429 + `Retry-After`，
不进协议层。复用全站的 `utils/limiter.py: RateLimiter`，所以同样受 `REQUEST_LIMITER_ENABLED` 管
（测试里默认关，验 429 用 `rate_limiter` fixture）。

| 按什么计 | 为什么不行 |
|---|---|
| IP | 外部系统从一台机器代表很多人来调，所有人挤一份额度 |
| 代理用户 | 一份泄露的凭据轮换着代表不同的人，每换一个人就是一份新额度 |

**实测证据**：`TestRateLimit` 3 条，**变异检验** 3 处各打红（不限流 · 按代理用户计 · 所有凭据共用一份）。
真实 uvicorn 上额度 5：连发 7 个，5 × 200、2 × 429（`Retry-After: 60`）。
⚠️ 测试要用唯一的凭据 ID：计数窗口在 Redis 里活一分钟，固定 ID 会让上一轮的计数漏进这一轮。

### 凭据管理（#515 之前：`ai_mcp_client` 表 + 「MCP 凭据」页；下面几条现在落在应用上，照样成立）

最早凭据写在 `.env`（`AI_MCP_CLIENTS`），改成表 + 管理页，**只留这一处**（两处并存迟早一边被忘）。
发凭据不用改配置重启；停用 / 删除 / 重新生成都**即刻**生效 —— 网关每个请求按哈希现查，不缓存。

- 🔴 **明文令牌只出现在新建 / 重新生成那一次响应里**，字段名 `mcp_token` 进了
  `OPERA_LOG_REDACT_KEYS`。不进的话操作日志把 JSON 响应体原样落进 `sys_opera_log.response_body`
  —— 永久，而且那张表有自己的查看权限（同用户导入那条）
- 详情 / 列表里**连哈希都没有**，只有 `token_hint`（前几位）给人辨认
- 存之前就校验：`act_as` 里的用户名必须存在、`tools` 里的工具必须存在且**不能是写操作工具**。
  写错能存进去的话，表现是外部系统一律 403 / 某个工具永远调不到，看起来像「凭据坏了」
- 令牌弹窗里的接口地址按 `API_BASE` 拼，不用 `window.location.origin`：开发期前后端不同端口，
  用页面地址会给出一个对方连不上的 URL（浏览器验收时看到的）

**实测证据**：`tests/test_ai_mcp_clients.py` 13 条 + `test_ai_mcp.py` 改为经管理接口真实建凭据（19 条，
新增停用 / 换令牌 / 删除即刻失效三条）。**变异检验** 6 处各打红：日志不打码 `mcp_token` · 详情带出哈希 ·
白名单放行写工具 · 不记最近使用时间 · 停用的凭据照样能用 · 换令牌不换哈希。
迁移 `i0000000aimcpcli` 在 `fba_test` 上 up → down → up，表和 5 条菜单都随之出现 / 消失。
浏览器全流程 11 项（侧边栏入口 → 新建 → 令牌弹窗 → 用令牌调 MCP → 白名单生效 → 最近使用更新 →
重新生成后旧令牌 401 → 删除后 401）全过；截图里发现并修了两处：菜单图标 `mdi:api` 没在
`shell/icon-registry.tsx` 登记（显示成空心小圆点）、接口地址用错了端口。

### 写操作：外部系统只能发起，本人在网页确认才执行

凭据默认只读；开了 `allow_write`，写工具会出现在清单里（`readOnlyHint: false`），但调用**只预演、不执行**：
网关返回预演文案 + `MCP_WEB_BASE_URL/mcp/confirm?token=…`（#521 之前是 `AI_WEB_BASE_URL/ai/confirm`，旧链接照样能打开），由外部系统转告用户。被代表的那个人本人登录网页、
在确认页点「确认执行」，才走 `confirm_service.confirm_stream` 真正执行。

- 🔴 **确认必须回到我们自己的网页。** MCP 规范的 elicitation form 模式是客户端问用户 —— 客户端可以代答，
  我们验证不了是人点的。网页确认要求那个人的登录会话：外部系统**声明**的身份，到这一步才被本人兑现
- 确认令牌里存了 `channel` 和 `preview`：确认页读得出「会变成什么」，执行那行审计仍记作 `mcp:<client>`
- `GET /mcp/confirm/{token}`（旧路径 `/ai/chat/tools/confirm/{token}`）只读、不消费令牌，**只给令牌主人看**（链接会经过外部系统、
  聊天记录，别人拿到只得到 403，看不到预演）
- ~~被代表的人没有 `ai:chat:use` 就点不了网页确认~~ —— #521 起确认只要登录（见下面「#521」一节），网关那道预检删了
- 🔴 **确认令牌带字母前缀 `cf_`。** 令牌会进网页链接的 search，而路由层对 search 值跑 `JSON.parse`
  （`apps/web/src/lib/search-params.ts` 只把「超安全范围的纯整数」保成字符串）。纯十六进制恰好只含
  数字和一个 `e` 时（`123e4567…`）会被解析成数字，确认页拿到的令牌就不对 —— 表现是一句查不出原因的
  「已过期」。实测 `JSON.parse('123e45')` 是 number
- 确认页把 403 / 404 当终态：只给说明、不给「重试」（令牌一次性，重试永远不会成功）

**实测证据**（#521 之前）：`TestWriteViaWebConfirm` 4 条（MCP 只预演库里不多东西 → 查看预演不消费 → 网页确认才建出来、
审计 channel 对 · 别人的令牌 403 且看不到预演 · 无 `ai:chat:use` 不发链接 · 写工具只在开了 allow_write 时上清单）。
**变异检验** 5 处各打红：没开写权限也放行到确认 · 预演接口不验归属 · 确认时丢 channel · 不预检 `ai:chat:use` ·
令牌不带前缀。浏览器全流程 6 项通过（MCP 返回链接 → 确认页显示预演和来源 → 点确认 → 部门建出 → 再开同一链接提示已处理）。

## 负责人：名字 → 用户 ID（`dept_create` 的 `leader` · `dept_set_leader`）

人说的是名字，库里存的是 `leader_id`。`tools/dept_tools.py: _resolve_leader`：

- 🔴 **只在调用者的数据范围里找**（走 `user_dao.select_models`，`DataScopedCRUD`）：看不见的人设不了，
  也不会因为「找到了」泄露「这个人存在」
- 🔴 **重名不猜**：两个「张伟」时挑一个 = 把部门交给用户没指的人，而确认卡片看着完全正常。
  抛错并列出候选（带用户名），模型回去问
- 停用账号不算（同 `dept_service._check_leader`：审批按负责人取人时停用的等于没配）
- 🔴 **工具描述里要明说「不要先用 user_list 查」**。真实模型（Qwen3-VL）会先用 `user_list`
  按**用户名**搜「张伟」——那是昵称，搜不到就断定用户不存在、不调工具；而工具自己按用户名**或**昵称找

**实测证据**：`test_ai_write_tools.py::TestDeptLeader` 7 条，**全部读回库里的 `leader_id`** 断言
（只看预演文案和 `ok` 的测试，对上次「卡片写着负责人、库里没有」那个 bug 是绿的）。
**变异检验** 5 处各打红：建部门丢 `leader_id` · 绕过数据范围查人 · 重名挑第一个 · 不排除停用账号 ·
换负责人不写 `leader_id`。真实网关上「新建并指定张伟 → 换成李娜」两步，卡片文案和库里的值都对；
加那半句描述之前，同一句话模型停在「用户张伟未找到」。

## 业务插件自带的工具 · `self_authorized` · `user_said`（#111 第 4 条：在对话里审批）

- **别的插件可以带自己的工具**：`load_builtin_tools` 除了 `tools/`，还 import 每个插件包下的 `ai_tools.py`（有才 import）。
  依赖方向是业务插件 → ai，ai 不 import 业务插件的任何东西；卸掉 AI 插件，那个文件就没人 import
- 🔴 **`self_authorized=True`：写工具不要求 `is_staff`**，授权由业务自己判（审批：`act()` 的能力信封，和网页上点按钮同一个函数）。
  只给登记过的工具开：`test_ai_security.py::test_self_authorized_tools_are_an_explicit_list`（现在是审批的三个）——
  随手给一个调 service 的写工具加上它，就是非员工经 AI 做了界面上做不了的写操作。另一条
  `test_staff_gate_still_holds_for_other_mutating_tools`：变异（清单过滤对所有写工具放开 `is_staff`）当场红。
  ⚠️ dispatch 那一侧的同一个变异（执行时不再查 `is_staff`）**一条都没红，是等价变异**：`dispatch()` 开头先判「在不在 `visible_tools` 里」，
  非员工调 `dept_create` 在那一步就是 `denied`（变异下实测）。执行时那道是纵深，清单过滤才是承重的 —— 改 dispatcher 时两处一起改
- 🔴 **`RunContext.user_said`：用户在这段对话里亲口说过的话**（#514 之前网页对话从历史里填；对话删了之后没有入口填它）。给「参数必须是用户原话」的工具核对用
  （审批意见）。只写进工具描述不够，真模型照样编（审批分册有原话）。`None` = 入口拿不到原话（MCP），那时网页确认页上原样显示的意见是兜底
- `test_ai_read_tools.py` 对**要指向一条具体记录**的只读工具（`wf_instance_detail`）给格式对、但不存在的 ID，断言「查无此单」：
  `'x'` 会在工具自己的格式检查里被拦下，等于什么都没测到
- `OpenAICompatClient.stream_chat(response_format=...)`：要结构化输出的调用方（审批设计器生成）开 JSON 模式。内网网关上 Qwen3-VL / DeepSeek-V3.2 都认
  `{'type': 'json_object'}`（2026-10-24 实测）。⚠️ 不认这个字段的网关会怎样**没测过**（报错还是忽略都有可能），接新网关时先跑一遍真模型测试

## 🔴 插件停用，它带来的工具要一起消失（`ToolSpec.plugin` · `off_plugins`）

停用插件只拦得住插件自己的路由（`PluginStatusChecker`）。别的插件的 `ai_tools.py` 是 AI 插件直接调的 ——
停用审批插件之后，对话里照样能同意 / 驳回 / 转交（代码审查翻出来的）。

- registry 按模块路径填 `ToolSpec.plugin`（`backend.plugin.workflow.ai_tools` → `workflow`；AI 插件自己的工具是 `None`，
  它停用时对话入口本身就被拦了）
- 清单：`visible_tools(user, off_plugins)`，三个列清单的入口（对话 / 工具清单接口 / MCP）先 `await off_plugins()` 再传进去
- 🔴 **执行时只查这个工具所属的那一个插件**，在 `dispatch()` 里现查 —— 清单是上一轮给的，确认令牌也可能是停用之前发的
- ⚠️ 只查一个而不是全查，是因为 dispatch 每次都要过这里：全查的话**每一次**工具调用（包括 AI 插件自己的只读工具）都要打 Redis，
  而单测里用 `asyncio.run` 调 dispatch 的那批没顶掉 Redis 客户端，会撞「attached to a different loop」。
  调 dispatch 跑别的插件工具的测试，要像 `test_ai_read_tools.py` 那样把 `dispatcher_module.redis_client` 换成新建的
- 🔴 **MCP 网关原来也不跟着 AI 插件的启用状态走**：它是 `hooks.py` 直接挂在主应用上的 `Route`，不经过插件路由。
  停用 AI 插件之后网页对话关了，外部系统经 MCP 照样能列工具、调工具（`test_disabled_ai_plugin_closes_the_gateway`
  修之前实测 200）。现在 `gateway/auth.py: authenticate` 第一步就查，停用回 404，不进协议层

**实测证据**：`test_ai_workflow_tools.py::test_a_disabled_plugin_takes_its_tools_with_it`（在 Redis 里把审批插件改成停用）。
变异：执行时不查 → 单子被同意了（`'ok' == 'denied'` 红）；清单不滤 → `wf_approve` 还在清单里，红。

## 预演钉住的东西跟着令牌走（`RunContext.pinned`）

确认卡片上写的是预演那一刻解析出来的结果，令牌里存的却只是模型给的参数。执行时再解析一遍，令牌有效的这几分钟里数据变了，
执行的就不是人确认的那件事。预演把解析结果放进 `ctx.pinned`，`_stage_confirm` 存进令牌，`confirm_service.confirm_stream` 原样带回。
目前只有 `wf_transfer` 用（钉住被转交人的 ID）。⚠️ 只能放 JSON 能存的值。

## 数据变更工具 `data_change_history`（#260）

「谁改了张伟的部门」「admin 昨天改了什么」。权限码 `log:change:list`，和「数据变更」页同口径：**不按数据权限过滤**。

- 🔴 **按人说的名字找对象，不要求先查 ID**：先在变更记录里按**当时的**名字找（改过名的部门用旧名字也认得出，找到后按 ID 取，
  改名前后的记录一起带出）；用户再按昵称找一遍（走 `user_dao`，数据范围照旧）。找不到就报错说明 —— 不能悄悄去掉条件、把全表最近的记录当答案
- 🔴 **手机号、邮箱只说「改过」不给值**：同 `user_list`，返回的东西原样发给模型供应商。字段名和取值给中文（`old_label` / `new_label` 优先），
  模型拿到 `dept_id: 2048…` 什么都说不出来
- 对象类型、字段收中文名或代号（字段全集取 `registry.describe()`，含关联表 / 子表折叠出来的字段）；认不出来就列出可选项让模型改

**实测证据**：`tests/test_ai_data_change_tool.py` 4 条（数据经真实接口造、工具经 dispatcher 跑、断言模型真正收到的那段 JSON）。
变异 6 处各打红：手机号照给值 · 不按昵称找 · 找不到就当没给名字 · 按名字取记录不按 ID（改名后的记录丢了）· 引用给 ID 不给名字 · 字段只认代号。
**没在真实模型上跑过**（本机没有内网网关）。

## 工具失败怎么收场 → [`core` 子分册](core/AGENTS.md)

失败要回滚该工具自己的写入（#315）· 失败原因不能是 `str(e)`、数据库异常带 SQL 和参数（#372）。改 `core/dispatcher.py` 的失败分支之前先读那一份。

## 兼容层（#521）：配置键 · 接口路径 · 菜单权限码，旧的都并存到 2.0

| | 新 | 旧（照样能用） |
|---|---|---|
| 网关 | `/api/v1/mcp` | `/api/v1/ai/mcp` |
| 管理接口 | `/api/v1/mcp/{tools,clients,confirm}` | `/api/v1/ai/{tools,mcp-clients,chat/tools/confirm}`（契约里标 deprecated） |
| 配置键 | `MCP_ENABLED` · `MCP_RATE_PER_MINUTE` · `MCP_TOOL_DOMAINS` · `MCP_WEB_BASE_URL` · `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` · `MCP_CONFIRM_REDIS_PREFIX` | 同名换成 `AI_MCP_*` / `AI_TOOL_DOMAINS` / `AI_WEB_BASE_URL` / `AI_CONFIRM_*` |
| 权限码 | `mcp:client:{list,add,edit,del}` · `mcp:log:list` | 迁移里改名（同一批菜单 ID，角色授权跟着走）；菜单上新旧码并存给旧桌面端 |

- 🔴 **新键名的默认值写在 `conf.py`，不能写进 `plugin.toml`**：toml 里写了，新键就永远在 `model_fields_set` 里，
  分不出部署方有没有自己设，只在 `.env` 写了旧键的部署升级后被 toml 的默认值盖掉 —— `AI_MCP_ENABLED=true` 的网关静默关掉。
  `_legacy_mcp_keys`（after 校验器）：没设新键、设了旧键 → 用旧键；都设了以新键为准；用到旧键启动时告警
- 🔴 **改了 `sys_menu.perms`，要清用户快照**：`fba:user:<id>` 里缓存着角色 → 菜单 → 权限码，迁移碰不到 Redis，
  不清的话升级后 30 分钟（`TOKEN_EXPIRE_SECONDS`）里 MCP 两页全是 403。`hooks.py: clear_stale_user_snapshots` 启动时清一次、记标记
- 🔴 **确认只要登录 + 令牌是他的**，不再要 `ai:chat:use`：那是网页对话的权限码，#514 删对话之后谁都没有它，确认就永远点不了。
  放宽是安全的 —— 确认是本人批准他自己本来就有权做的事，执行时 dispatcher 照样按他的权限码 / 数据范围 / `is_staff` 重新判
- `ai_tool_invocation.conversation_id` 可空，MCP 调用记空（原来写 0 占位）；升级前发出去的令牌里存的 `'0'` 照样当成没有会话
- 「MCP 接入」顶层菜单（`McpAccess`）只在雪花主键模式下由迁移补（「AI 助手」下面没有这两项时也不建，免得一个空目录）；
  自增模式下两项留在「AI 助手」下面。🔴 **#514 删「AI 助手」菜单时按 name 跳过 `AiMcpClient` / `AiToolLog`**，否则这类库上两页跟着没了
- 🔴 **旧权限码留在新值里**（`mcp:client:list,ai:mcp:list`，`perms` 按逗号切）：桌面端把前端打进了安装包，旧版本拿 `ai:mcp:*`
  判按钮和路由守卫，只留新码的话旧桌面端的 MCP 两页直接 403。后端只认新码，旧码 2.0 删。权限码对账测试的种子扫描器跟着认逗号
- 清快照前先查库里的权限码迁移了没有：开发时先起服务、后跑 `db:upgrade` 的话，先记了标记、迁移后重建的旧快照就没人清了

**实测证据**（2026-12-09，PostgreSQL 私有库）：`test_mcp_settings.py` 3 条（真走 `Settings()` 读环境变量）—— 变异「不接旧键」「旧键盖过新键」各自红；
`TestBothPaths` 新旧网关路径各调一次 `tools/list` 都是 200；`test_the_represented_person_needs_no_extra_permission_to_confirm` 用没有 `ai:chat:use` 的 `test`
在新旧两个确认路径上看预演、点确认都成功。迁移在测试库上 `upgrade` → `downgrade -1` → `upgrade`：可空性 YES ↔ NO、索引在、
两项的父级在「AI 助手」和「MCP 接入」之间来回、权限码来回改名。SQL Server / MySQL 只过了离线编译那条守卫，真库靠 CI。

## 外部系统只登记一次：MCP 凭据并进能力开放的应用（#515）

`ai_mcp_client` 表没了：一个外部系统在「能力开放 → 应用管理」里只有一行，**开放接口**（AK/SK + HMAC，身份是应用自己）和
**MCP**（Bearer 令牌，代表 `X-Acting-User` 声明的人，`act_as` 白名单）在同一行上分别开通、分别启停（`open_app.open_api_enabled` /
`mcp_enabled` + `mcp_*` 列）。网关 `gateway/auth.py: _load_client` 改读应用；委托 JWT 那一支没动。

| 症状（不这么做会怎样） | 根因 | 修法 | 实测证据 |
|---|---|---|---|
| 同一个系统登记两遍：停了应用、MCP 令牌照样能用；改了限流、只改到一边 | 两张表各管一半身份 | 应用的 `status` / `expire_time` / 删除对 MCP 一起生效；限流值共用一份（计数器仍按 `mcp:<标识>` 和 AK 分开） | `TestTokenDiesImmediately` 6 条（停 MCP · 停应用 · 应用过期 · 撤销 · 删应用 · 换令牌，都是下一个请求就 401）；变异「网关不看 `mcp_enabled` / `status` / `expire_time` / `deleted`」各自红 |
| 两种身份串用：拿 AK/SK 当 Bearer、拿 MCP 令牌签开放接口 | 只要有一种凭据就放行 | 网关只认 `mcp_token_sha256`；开放接口网关先看 `open_api_enabled`，关着就当 AK 不存在（`open.invalid_key`），不说「开放接口没开」 | `TestTwoIdentitiesDoNotMix` 5 条；变异「开放接口网关不看 `open_api_enabled`」红 |
| 旧前端 / 旧桌面端保存应用时没带新字段，开放接口被悄悄关掉 | 缺省值当成「关」 | `open_api_enabled` 缺省 = 不改（`exclude_unset`） | `test_old_clients_saving_without_the_flag_keep_it` 两个方向都测；第一版只测了「开着的不被关」，变异「缺省当关」**照样绿**，补上反方向才红 |
| 只管 MCP 的人借编辑应用把开放接口打开 / 删掉别人的 AK | 应用的增删改原来只认 `open:app:*`，放宽成「两族任一」之后就漏 | 路由层 `RequestAnyPermission`（任一码过）；service 再判：动到开放接口（开它、改已经发过 SK 的应用、删它）必须有 `open:app:*`。casbin 模式不做第二道（路由已按路径授权） | `TestMcpAdminsOnlyTouchMcpOnlyApps` 4 条 + `TestListNeedsEitherCode` 4 条；变异 6 处（建 / 改 / 删 · 改 scope 和 IP 白名单 · 旧接口删发过 SK 的应用 · 旧接口改共用列）各红；「放行把开放接口打开」原来红，加了 scope 那道后成了等价变异（打开必须带 scope）。后三处是独立评审抓的漏洞：第一版旧接口只看 `open_api_enabled`，关着开放接口、SK 还在的应用能被只有 `mcp:client:del` 的人整个删掉 |
| 迁移后令牌作废，外部系统全部 401 | 搬的时候重新发令牌 | 只搬哈希：`token_sha256 → mcp_token_sha256`，`client_id` 原样（审计 channel 还是 `mcp:<client_id>`），应用 ID 尽量沿用凭据 ID | 见下 |

**迁移实测**（2026-12-10，PostgreSQL，私有库 `fba_515_test`）：降到 `az000000dropaichat`，往 `ai_mcp_client` 插 4 行
（在用 · 停用 · 软删 · 数字开头的标识），给一个角色只授「MCP 凭据」页 → `upgrade`：3 个应用（软删的不搬；停用的变成应用在用、
`mcp_enabled=false`；标识 `9-numeric` 的编码是 `MCP_9_NUMERIC`），表没了，4 个按钮挂到「应用管理」下，那个角色补授了「应用管理」和
「能力开放」→ 用升级前的明文令牌调网关 `tools/list` 200、白名单外的人 403、错令牌 401，`mcp_last_used_time` 写上了。
`downgrade` 表和菜单回来、值逐列对得上（软删那行不回来；应用已过期的降回去是停用，旧表没有失效时间）；**down → up 连做三轮**，第二轮起旧 ID 被降级软删的那行占着 ——
第一版取「号段 + 序号」不查占用 —— 第三轮会撞上第二轮留在号段里的软删行（读代码看出来的，那一版没跑到第三轮），改成往后找空号后三轮都过、令牌照样 200。合 main 时（#541 修了 `az000000dropaichat` 删页面留孤儿）对照补了一处：删「MCP 凭据」页之前，部署方自己挂在它下面的菜单挪到上一级 —— 降级后在它下面插一个自建子菜单再升级，实测落在「MCP 接入」下。MySQL / SQL Server 只过了离线编译守卫，真库靠 CI。

几条取舍（都写进了 PR）：

- 🔴 **旧接口 `/api/v1/mcp/clients`、`/api/v1/ai/mcp-clients` 读写都落到应用上**（契约里标 deprecated，2.0 删）：
  新建 = 建一个只开 MCP 的应用（不发 SK）；删除 = 应用开着开放接口就只撤 MCP，否则删整个应用。只撤不删是因为删应用会连带作废对方的 AK
- IP 白名单只管开放接口：MCP 令牌是代表人的，调用方常在人的机器上（Claude Desktop），IP 不固定
- 能力开放插件的启用开关不管 MCP：停能力开放的本意是关开放接口，不该顺手断掉 MCP
- 菜单权限码没改（`mcp:client:*`），只是按钮挂到了「应用管理」下；旧路由 `/mcp/client`、`/ai/mcp-client` 跳 `/open/app`。
  🔴 改了菜单层级要清 `fba:user:*` 快照（同 #521 那条），标记换成了 `fba:mcp:menu_snapshot_515` —— 沿用旧标记的话已经升过 #521 的库不会再清
- ⚠️ 旧桌面端（前端打在安装包里）侧边栏里「MCP 凭据」那一项会消失（菜单行删了），旧接口照样能用；升级桌面端即可

## 🔴 清快照只清 `fba:user:<数字>`：同一个前缀下还有锁和设密凭据（评审，2026-12-11）

**症状**：升级后第一次启动（`hooks.py: clear_stale_user_snapshots`），正被登录锁锁着的账号当场解锁、刚发出去的「设置密码」链接打开就失效 —— 没有任何报错，日志只说「清掉 N 个旧的用户快照」。
**根因**：按 `fba:user:*` 全删；而 `USER_LOCK_REDIS_PREFIX = 'fba:user:lock'`、`password_set_grant` 的 `fba:user:password_set_grant:*` / `…_claim:*` 都在这个前缀下。
**修法**：扫出来的键去掉 `JWT_USER_REDIS_PREFIX:` 之后必须是纯数字（用户 ID）才删。以后在 `fba:user:` 下加别的键，按前缀清快照的地方都要这么判。
**实测证据**：`tests/test_mcp_snapshot_clear.py::test_only_snapshots_go_not_other_keys_under_the_same_prefix`（真 Redis，种快照 + 锁 + 设密凭据 + 占位四个键）：修前三个非快照键全被删（`[False, False, False]`），修后只删快照。

## 🔴 旧接口的 `status` 是两个开关的「且」，写回只能落一个：原样带回不算改（评审，2026-12-11）

**症状**：应用停用着时，旧桌面端打开它的「MCP 凭据」改个备注、保存 —— MCP 被永久关掉；之后把应用重新启用，令牌照样 401。
**根因**：`_legacy_view` 显示 `status = 应用启用 且 mcp_enabled`，`LegacyMcpClientService.update` 却把收到的 `status` 原样写进 `mcp_enabled`。应用停用时旧客户端读到 0、原样带回，就成了「停用 MCP」。
**修法**：收到的 `status` 和旧接口此刻会显示的值一样 = 没动这个开关，`mcp_enabled` 不变；不一样才写。
同一组还有一条：旧形状的 `rate_per_minute` 上限 10000、应用的是 100000，旧客户端打开限流大于 10000 的应用**详情就 500**（响应校验）、原样保存 422 —— 上限对齐到应用的。
**实测证据**：`tests/test_mcp_open_app.py::TestLegacyEndpoints` 新增 3 条，按旧客户端的方式「GET 旧形状 → 原样 PUT」：修前停用应用上改备注后 `mcp_enabled` 是 False（红）、限流 50000 的应用 GET 详情报 `ResponseValidationError`（红）；修后三条全过，真改 `status` 照旧能开关 MCP（令牌 401 ↔ 200）。
