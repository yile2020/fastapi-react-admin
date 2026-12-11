# plugin/mcp/gateway —— 外部系统替人发起时的那道人工确认与身份边界

> 这份文件是 [MCP 插件分册](../AGENTS.md) 的**子分册**（网关的装配、限流、凭据表在那一份的「MCP 网关」一节）。
> 跨模块纪律在根分册；新增结论写进离代码最近的分册。

## 🔴 `AI_CONFIRM_MUTATING_TOOLS = false` 只免得了「本人在场」时的确认（#314）

> ⚠️ **#514 之后这一节是历史**：网页对话删了，`AI_CONFIRM_MUTATING_TOOLS` 配置键一起删了，写操作现在**永远**要本人在网页确认
> （`core/dispatcher.py` 只看 `pre_approved`）；`RunContext.user_present` 先保留、不再起作用。留着这一节是因为判据照样成立：
> 以后要是再加一个「本人在场」的入口、想给它免确认，豁免必须按入口判，不能是一个全局开关。

**症状**：关掉这个开关（本意是「我自己聊天时别老弹卡片」）的同时，开了 `allow_write` 的 MCP 凭据也不再只预演 ——
外部系统带 `X-Acting-User: 张三` 调 `dept_create` / `role_update_menus` / `wf_approve`，不经张三确认直接执行。
`server.py` 的注释写着「开了 allow_write 也只走到预演 + 确认令牌」，那句话只在开关为 true 时成立。
**根因**：`core/dispatcher.py` 只看开关，不看是谁在发话。
**修法**：`RunContext.user_present`（被代表的人此刻就在这个会话里亲手发话）。dispatcher 判
`(开关 or not ctx.user_present) and not pre_approved`；只有网页对话（AI 插件 `chat_service` 的 `/stream`）置 `True`，
MCP 显式置 `False`。🔴 **默认 `False`（fail-closed）**：以后加的入口忘了设，结果是照样要确认，而不是悄悄放开写操作。
（`chat_service` 和下面实测证据里那个对话持久化测试文件都随 #514 删了，这两处是历史记录。）

## 🔴 发凭据的人自己要够格：`allow_superuser` / `act_as` 的 `*` / 点名的人 / 换令牌（#314）

**症状**：被授予 `mcp:client:add` / `edit` 的非超管管理员能发一份 `allow_superuser=true` + `act_as=["*"]` 的凭据，
再带 `X-Acting-User: admin` 调网关 —— 以超管身份跑全部只读工具，不受他自己的数据范围限制。
**根因**：`service/mcp_client_service.py: _check` 只校验「用户名存在、工具存在」。
**修法**：`_check_grantable(act_as, allow_superuser, operator)`，非超管：`allow_superuser` 和 `*` 不能设；
点名的人必须在**操作者**的数据范围内（`scoped_to_user(operator)` 显式锚定）。三处都过这道闸：
- 新建、更新（按改完之后的值判 —— PUT 带回整份配置，超管发的凭据非超管连备注都改不了，改了就等于重新发一次）
- 🔴 **换令牌**（issue 里没写，修的时候发现的）：换令牌 = 拿到一把能代表 `act_as` 里那些人的明文令牌。
  不查的话，非超管给超管发的 `allow_superuser` 凭据点一下「重新生成」，就拿到了能代表 admin 的令牌
- 删除也过（评审补的）：超管发的凭据非超管改不了，也不该删得掉 —— 删了外部系统那条集成当场 401。启停走更新接口，已经被拦
- 前端表单对非超管把「允许代表超级管理员」置灰、提示改成「只能填你的数据范围内的人」（#515 起是 `pages/open-app/mcp-sheet.tsx`）：别让人填完再吃一个 403
- 范围外的人和不存在的人**报同一句话**、而且这道闸在「用户名存在」之前跑：先查存在的话，
  「不存在」和「不在范围内」两句不同的报错就是一个按用户名探测范围外的人在不在的口子

⚠️ **只管以后的写入，不管升级之前已经发出去的**：之前被非超管发出的 `allow_superuser` / `act_as=["*"]` 凭据照样能用。
网关验证时补不回来（「当初是谁设的」不可考：`created_by` 只记新建的人，之后谁改过没记）。**升级后在「MCP 凭据」页（#515 起是「应用管理」的「MCP」）过一遍**
带「可代表超管」/「任何普通用户」的行，不是超管发的就停用重发。

**实测证据**（2026-11-16，PostgreSQL 私有测试库）：`tests/test_ai_mcp_trust.py` 9 条（会话回滚）+ `test_ai_mcp.py`
新增一条走真实 MCP HTTP（开关关掉后 MCP 调 `dept_create` 仍只发确认令牌、库里没有部门），AI 插件 165 条全过。
变异各打红：dispatcher 只看开关 → 2 条 · 新建不查 → 3 条 · 换令牌不查 → 1 条 · 范围查询改成 `bypass_data_scope` → 1 条 ·
先查存在再查范围 → 1 条（两句报错对不上）。删除不查 → 1 条 · `chat_service` 不置 `user_present=True` → `test_ai_turn_persistence.py::test_web_chat_marks_the_user_present` 红
（评审补的：第一版测试直接造 `RunContext`，这处装配没人守；**历史**：两个文件都随 #514 删了，现在没有「本人在场」的入口）。⚠️ 没打红的一处：改范围外那句报错的措辞（两种情况走的是同一行，
改了一起变 —— 等价变异）。

## 🔴 凭据 `update` 旧值、新值都要过 `_check_grantable`（#372）

只判新值时，非超管能把超管发的 `act_as=["*"]` +
`allow_superuser` 凭据 PUT 成「只代表自己范围内的人」—— 不提权，但那条集成被他改坏了；`delete` / `rotate` 一直是按旧值判的，只有 `update` 漏了。
`test_ai_mcp_trust.py::test_non_superuser_cannot_downgrade_a_superuser_credential`：去掉旧值那一道就红。

## 🔴 #515 之后这道闸多了一个入口：编辑 / 删除应用本身

凭据并进应用之后（见 [`mcp` 分册](../AGENTS.md)「#515」），`_check_grantable` 搬到 `plugin/open/service/mcp_guard.py: check_mcp_grantable`，
旧值那一道是 `guard_existing_mcp`。**应用的 PUT / DELETE 也要过旧值那一道**：不过的话，非超管经「应用管理」的编辑 / 删除，
就能停掉或删掉超管发的、能代表超管的 MCP —— 绕开上面两条。
`test_mcp_open_app.py::TestEditingTheAppIsGuardedToo`：变异「应用的 update / delete 不调 `guard_existing_mcp`」各自红。

## 委托 JWT：中枢代表当前登录的人现场签（#516）

M2M 凭据在中枢模式下 `act_as` 基本就是 `*`，泄露一份就能冒充任何普通用户。所以网关多认一种 Bearer：
中枢签的短时 JWT，`sub` 是本系统用户名。按 Bearer 的**形状**分流（`auth.py: authenticate`）：三段带点的走 JWT，
其余走 M2M —— M2M 令牌是 `fra_mcp_` + urlsafe base64，不会有点。

| 闸 | 不做的后果 |
|---|---|
| 先不验签读 `iss`，**只用来查签发方表**，查不到就拒 | —— |
| `algorithms=[issuer.algorithm]`，不信令牌头的 `alg` | `alg: none` / 换一种 HMAC 照样过 |
| `aud` = `MCP_DELEGATION_AUDIENCE` | 中枢签给别的系统的令牌拿到这里也能用 |
| 🔴 `exp - iat` 上限（看**签了多长**，不看还剩多久） | 签发方把有效期配成一天，这边一点察觉都没有；泄露一次就能代表那个人一天 |
| `require` 带上 `exp` / `iat` | 不带 `exp` 的令牌永不过期；不带 `iat` 的令牌上限那道算不出来 |
| `sub` 走 `_resolve_user` → `get_jwt_user()`，对不上 401、不建人 | 停用的人经中枢照样能被代表 |
| 超管默认挡（签发方配 `allow_superuser`） | 中枢那边一个 admin 账号 = 本系统全部数据 |
| `X-Acting-User` 带了就必须等于 `sub` | 中枢接错线时信哪个都是猜 |
| channel 由 `McpClient.id = delegated:<iss>` 拼出 `mcp:delegated:<iss>` | 审计里分不出是凭据还是委托；凭据的 `client_id` 不许冒号，两者撞不上 |

- 写操作同 M2M：`server.py` 对两种凭证都置 `user_present=False`，只预演 + 网页确认。令牌证明的是「中枢说他在」，不是他本人点过头
- 限流按签发方计（`McpClient.id`），不按被代表的人 —— 同 M2M 那条理由
- 签发方名会进 channel（列宽 64，前缀 14），所以 `Settings` 里限 50 个字符，启动时就拒；密钥 `min_length=32`

🔴 **测 `allow_write` 要用一个自己有写权限的人。** 第一版只用普通用户断言「清单里没有 `dept_create`」——
他本来就没有 `sys:dept:add`，变异「无视 `allow_write`」照样全绿。现在用 `allow_superuser` 的超管测，变异当场红。

⚠️ 做数据范围的对照别用 `Dept.__dept_id__ == ${dept_id}`：它在 Dept 上刻意收紧成「什么都看不到」，两个人都拿到空集，
「各自只看到自己的」恒假地相等 —— 第一版就这么写的，断言是 `set() == {...}` 红出来的。改成每个部门一个按 `code` 过滤的角色。

🔴 **PyJWT 不校验 `exp` / `iat` 的类型**：只看 `int(v)` 转不转得过去，`"1796802330"` 这种数字字符串照样放行，
后面 `exp - iat` 一减就 `TypeError` → 网关 500（评审翻出来的，本地探针实测 2.15.1 如此）。所以减之前先判是数（排除 `bool`）。

签发方配置在 `.env` 里，没有 M2M 凭据那个「保存时校验」的环节：`rate_per_minute` 用同样的 `ge=1, le=10000`；
`tools` 白名单（拼错的名字 · 没开 `allow_write` 却放写工具）由 `delegation_issuer_problems()` 在插件启动时核一遍、打 `error` 日志 ——
不拦启动，一个签发方配错不该把整个系统带下去。

**实测证据**（2026-12-09，PostgreSQL 私有库 `fba_516_test` + 一次性 Redis）：`tests/test_mcp_delegation.py` 23 条，走真实 HTTP，
数据断言读库（两个人拿到的部门 ID = 库里各自那一行）。变异 9 处各打红：去掉 `aud` 校验（`verify_aud: False`）· 去掉有效期上限 ·
算法放宽到 HS256+HS512 · 不挡超管 · 不走 `get_jwt_user`（停用的人那条）· 不查 `X-Acting-User` 不一致 · channel 不带签发方 ·
不要求 `exp`/`iat` · 无视 `allow_write`。MCP 插件全部测试照旧通过。
评审后补到 30 条，又打红 5 处：去掉类型判断（数字字符串那两条）· 额度不设界 · 不报拼错的工具 · 不报没开写却放写工具 · 启动钩子不调检查函数。

## 🔴 服务身份（#517 审核引擎）：不代表任何人，只能调登记给它的工具

外部审核引擎不是某个用户，而 dispatcher 处处以 `ctx.user` 为准。**不能让它「没有用户」**：`_current_user` 为 `None` 时数据范围不过滤 = 看全部。
做法是让它长成一个什么都没有的用户（`core/ports.py: ServicePrincipal`，`id=0`、无角色、非超管非员工），现成的闸全部 fail-closed：
`user_has_perm` 恒 False、`filter_data_permission_for_user` 给 `1 != 1`。能调什么只看 `ToolSpec.service`（`@ai_tool(service=...)`，
不许同时声明 `perm` / `mutating`），dispatcher **双向**隔离：服务工具对任何用户（含超管）不可见，服务身份只看得到自己的。

- 哪份凭据是服务身份由配置点名（`WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT`），**不往凭据表加列**（凭据管理在 #515 里挪位置）。
  带 `X-Acting-User` 直接 400 —— 一份凭据要么是服务、要么代表人
- 🔴 **点名的凭据不能带任何代表人的配置**（`act_as` 非空或 `allow_superuser` → 网关 403、保存时 400）。
  第一版反过来**要求**勾 `allow_superuser`，借 #314 那道 `_check_grantable` 拿到「只有超管能管它」。评审翻出来那是拿一个危险的开关当锁用：
  配置里的点名一清空或换掉，这份凭据就成了能代表超管的普通凭据（复现过：以 admin 身份调 11 个工具）。
  现在「只有超管能管」由 service 层按标识直接判：`plugin/open/service/mcp_guard.py: check_review_engine_manageable` ——
  开通（含抢先建一份同名的）· 改 · 换令牌 · 撤销，以及应用本身的编辑 / 删除（`guard_existing_mcp` 里调它）。
  ⚠️ 判的是**现在的**配置：点名之前就存在的同名凭据不知道谁拿过令牌，README 要求点名之后由超管换一次令牌
- 审计 `user_id = 0`、`channel = mcp:<client_id>`（同 #521 之前 `conversation_id` 的占位做法）
- ⚠️ 只去掉一个方向（服务身份照普通用户判）**测试不红**：它没有角色，连 `perm=None` 的 `system_whoami` 都过不了 `user_has_perm`。
  那是纵深，不是承重的那道 —— 哪天给「没有角色的人」放开 `perm=None` 的工具，就只剩双向隔离在挡

**实测证据**（2026-12-10，PG 私有库；2026-12-11 改成引擎凭据不带任何代表人的配置）：`plugin/workflow/tests/test_ai_review_engine.py` 走真实网关，
引擎那份不代表任何人、另一份开到「任何人 + 超管 + 可写」：引擎那份 `tools/list` 恰好两个，硬调 `system_whoami` / `dept_list` / `wf_todo_list` 都拒；另一份代表 admin 看得到 `dept_list`、看不到也调不了两个服务工具。
`tests/test_ai_security.py::test_service_tools_are_isolated_both_ways`。变异：凭据不认成服务身份 · 放过 `X-Acting-User` · 去掉双向隔离 · 服务工具也重查权限码，各自红；
2026-12-11 那次：网关不拒带 `allow_superuser` / `act_as` 的引擎凭据 → `test_engine_credential_with_acting_reach_is_refused` 3 条红；
`check_review_engine_manageable` 不拦非超管 → `tests/test_ai_mcp_trust.py::TestReviewEngineCredentialIsSuperuserOnly` 的「开通」「碰它」两条红
（后者一条里过 8 个入口：旧接口改 / 换令牌 / 删 · 应用上的 MCP 改 / 换令牌 / 撤销 · 应用编辑 / 删除）；
其余见 [审批 service 分册](../../workflow/service/AGENTS.md)「外部审核引擎」。
