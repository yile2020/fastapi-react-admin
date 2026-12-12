# MCP 能力接入

把本系统的能力通过 [MCP](https://modelcontextprotocol.io/)（Streamable HTTP，无状态）提供给 agent 中枢（如 Yuxi、LibreChat、Claude Desktop）。
本系统**不做 Agent**：理解意图、决定调哪个系统、对话都在中枢；这边只负责「以某个用户的身份、在他的权限内」把事办了，
权限码 / 数据范围 / 审计 / 写操作本人确认全在这边判（`core/dispatcher.py`），中枢绕不过去。

## 接入

| | |
|---|---|
| 地址 | `POST {后端}/api/v1/mcp`（1.2 及以前是 `/api/v1/ai/mcp`，并存到 2.0） |
| 凭据（二选一） | **委托 JWT**（推荐给中枢，见下面「委托 JWT」）：中枢代表当前登录的人现场签短时令牌，`Authorization: Bearer <JWT>`<br>**M2M 凭据**（服务账号 / 无人值守）：「能力开放 → 应用管理」里给你的系统登记一个应用，行操作「MCP」开通（`Authorization: Bearer <令牌>`，令牌只在发的那一刻显示一次；同一个应用还能另开 AK/SK 的开放接口，见 [`open/README.md`](../open/README.md)）。1.3 之前单独的「MCP 凭据」页发的令牌升级后照样能用 |
| 代表谁 | 委托 JWT：令牌里的 `sub`（本系统用户名）<br>M2M 凭据：请求头 `X-Acting-User: <本系统用户名>`，必须在凭据的「可代表的用户」里<br>两种都默认不能代表超级管理员 |
| 开关 | `.env` 里 `MCP_ENABLED=true`（旧键 `AI_MCP_ENABLED` 照样认，到 2.0） |

`.env` 里能改的（默认值在 `backend/core/conf.py`，**不要**写进 `plugin.toml`，见分册「兼容层」）：

| 键 | 默认 | 说明 |
|---|---|---|
| `MCP_ENABLED` | `false` | 网关总开关，关着是 404 |
| `MCP_RATE_PER_MINUTE` | `120` | 每份凭据每分钟的请求上限（按凭据，不按 IP；凭据上可单独覆盖） |
| `MCP_TOOL_DOMAINS` | `["system","role","dept","menu","user","log","workflow"]` | 开放的工具域 |
| `MCP_WEB_BASE_URL` | `http://localhost:8888` | 前端地址，写操作的确认链接拼在它后面 |
| `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` | `300` | 确认链接多久失效 |
| `MCP_DELEGATION_ISSUERS` | `{}` | 认哪些中枢签的委托 JWT（键 = `iss`），空 = 只认 M2M 凭据。见「委托 JWT」 |
| `MCP_DELEGATION_AUDIENCE` | `fastapi-react-admin` | 委托 JWT 的 `aud` 必须等于它；**每套部署设成不同的值**（见「委托 JWT」末尾） |
| `MCP_DELEGATION_MAX_TTL_SECONDS` | `300` | 委托 JWT 的 `exp - iat` 上限，签得再长也拒 |

服务端在 `initialize` 里给出 `instructions`（这是哪个系统、以谁的身份、写操作怎么确认），中枢同时接好几个系统时靠它分清「部门」「角色」是哪家的。

## 身份与权限

- 每次调用都以被代表的那个用户（委托 JWT 的 `sub` / M2M 的 `X-Acting-User`）的身份执行：工具清单只列他有权限的（`tools/list` 因人而异），数据按他的数据范围过滤，
  账号 / 部门 / 角色停用了就代表不了
- 凭据上还能再收窄（工具白名单、是否允许写）；凭据只能收窄，不能越过被代表的人本身的权限
- 每次调用都落审计（`ai_tool_invocation`，入口记成 `mcp:delegated:<签发方>` 或 `mcp:<凭据标识>`），被拒绝的也记，「MCP 接入 → 调用日志」里看

## 委托 JWT（中枢代表当前登录的人）

中枢在每次调 MCP 之前，用和本系统约定的共享密钥签一张短时 JWT（HS256）：

```json
{"iss": "yuxi", "aud": "fastapi-react-admin", "sub": "zhangsan", "iat": 1765000000, "exp": 1765000300}
```

| 声明 | 要求 |
|---|---|
| `iss` | 必须是 `MCP_DELEGATION_ISSUERS` 里登记的签发方；用它的密钥验签，算法只认登记的那一个（不看令牌头里的 `alg`） |
| `aud` | 等于 `MCP_DELEGATION_AUDIENCE` |
| `iat` / `exp` | 都要有；`exp - iat` 不超过 `MCP_DELEGATION_MAX_TTL_SECONDS`（默认 5 分钟）；容许 30 秒时钟偏差 |
| `sub` | **本系统的用户名**。对不上直接 401，不会自动建用户；账号 / 部门 / 角色停用了同样 401 |

签发方登记（`.env`，JSON；密钥至少 32 字节）：

```bash
MCP_DELEGATION_ISSUERS='{"yuxi": {"secret": "<至少 32 字节的随机串>"}}'
```

每个签发方还能配 `allow_superuser`（默认 `false`）、`allow_write`（默认 `false`，开了也只是预演 + 确认链接）、
`tools`（工具白名单，只能收窄）、`rate_per_minute`（按签发方计，不按被代表的人）。签发方名称会进审计（`mcp:delegated:<iss>`），不超过 50 个字符。

带了委托 JWT 就不需要 `X-Acting-User`；带了的话必须和 `sub` 一致，不一致是 400。

> ⚠️ **两边的用户名靠人工对齐。** 现在没有统一登录，中枢里的账号名必须和本系统的用户名一模一样。
> 中枢里改了名、或者两边恰好有一个同名的不同人，**就会代表错人** —— 这边无从察觉，审计里记的也是被代表的那个人。
> 接入前把两边的账号对一遍；中枢那边不要允许用户自己改登录名。以后上统一登录时改成按 `iss + sub`（IdP 的用户标识）对应。
>
> 共享密钥泄露 = 能代表任何非超管用户。密钥只放在中枢的服务端配置里，按密钥轮换的节奏换：
> 在 `MCP_DELEGATION_ISSUERS` 里先加一个新名字的签发方、中枢切过去，再删旧的。
>
> 🔴 **委托 JWT 不绑定本系统的登录会话，也没有 `jti`**：在这边「强制下线」/ 改密码 / 踢掉某个人的会话，
> 对已经签出去的委托令牌**不起作用**，它在自己的有效期内（`exp`，最长 `MCP_DELEGATION_MAX_TTL_SECONDS`）照样能用；
> 能即刻挡住它的只有停用账号（每次调用都重新查人）或在 `MCP_DELEGATION_ISSUERS` 里删掉签发方。所以有效期要短，别调大上限。（网关只按 `sub` 查人、不查会话：`gateway/auth.py: _authenticate_delegated`）
>
> ⚠️ **`MCP_DELEGATION_AUDIENCE` 每套部署要各不相同**（如 `fra-prod` / `fra-staging`）。默认值大家都一样：
> 中枢给 A 环境签的令牌，拿到同样认这个签发方、密钥相同的 B 环境也能用。

## 写操作：只能发起，本人确认才执行

凭据（或签发方）开了「允许写操作」，写工具才会出现在清单里。调用写工具**不会立刻执行**：返回一段预演和一个确认链接
（`{MCP_WEB_BASE_URL}/mcp/confirm?token=cf_…`，旧的 `/ai/confirm?token=…` 也能打开）。中枢要把链接交给被代表的那个人，
他登录本系统网页、看过预演、点确认，才真正执行。链接只给他本人用（别人打开是 403，看不到内容）、只能用一次、过期作废。
确认只要登录，不要额外的权限码；执行时照样按他的权限重新判。

> 这一步刻意不用 MCP 的 elicitation（客户端问用户）：那个回答中枢可以代答，这边验证不了是不是本人点的。

## 审核引擎（服务身份，不代表任何人）

审批预审可以交给外部审核引擎（`WORKFLOW_AI_REVIEW_ENGINE=external`）。引擎用一份**专门的** M2M 凭据接入：

1. 先把要用的凭据标识配进 `WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT`（如 `review-engine`）
2. 再由**超级管理员**在「能力开放 → 应用管理」里给引擎登记一个应用，行操作「MCP」开通，凭据标识填同一个值。
   **「可代表的用户」留空、「允许代表超级管理员」不要打开**、工具白名单留空（这两个工具不会出现在工具选择里）

- 🔴 带着「可代表的用户」或「允许代表超级管理员」的引擎凭据，保存时就被拒、网关也不认（403）：
  配置里的点名哪天被清空或换掉，它就成了一份能代表这些人的普通凭据。1.3 之前照旧说明勾过的，升级后在 MCP 设置里清空、关掉
- 点名的这份凭据只有超级管理员能开通、修改、停用、换令牌、撤销、删除（连同它所在的应用）；非超管连「抢先建一份同名的」也不行
- 配置点名**之前**就已经存在的同名凭据，点名之后由超管换一次令牌：之前谁拿过它的令牌，这边无从知道
- 这份凭据**不代表任何用户**：不要带 `X-Acting-User`（带了是 400）。它的工具清单里只有下面两个，别的工具一个都看不到、调不了；
  反过来，任何用户（包括超管、包括代表超管的凭据）也看不到这两个
- 通知走 Webhook：订阅 `workflow.ai_review.requested`（应用要授权 `workflow:read`），`data` 只有 `review_id` / `instance_id`
- 提交审批时就判接不接得上：没点名凭据 · 没开 MCP 网关 / `workflow` 域 · MCP 或能力开放插件停用 · **没有端点订阅这个事件**，
  任何一样都当场记「外部审核引擎接不上」，不等超时
- 只能读、写「请求了外部审核、还在等结论、没过期、单子还在审批中」的那一单（撤回 / 通过 / 驳回之后就交不了）；
  别的 ID 一律回「这一单不在等待外部审核结论」
- 超过 `WORKFLOW_AI_REVIEW_ENGINE_TIMEOUT_MINUTES`（默认 30）没回结论，这一单按「模型超时」作废，审批人可以重试（会再发一条事件）

| 工具 | 参数 | 说明 |
|---|---|---|
| `wf_review_request_get` | `review_id`: string | 表单字段与值 · 附件元数据（文件名 / 类型 / 大小 / sha256，不含内容）· 审核要点 · 截止时间 |
| `wf_review_submit` | `review_id`: string、`verdict`: string、`reasons`?: array、`engine`?: string、`prompt_tokens`?: integer、`completion_tokens`?: integer | 每张只收一次。`verdict` 是 `pass` / `attention` / `reject`；`reasons` 最多 10 条 `{"field_id": 字段 id 或 null, "text": ≤300 字}`。格式不对这次预审作废。结论只给审批人参考，**改不了审批状态**；能不能自动同意由本系统按历史数据判，引擎的数据单独算（模型名记成 `external:<engine>`） |

## 工具

参数后面带 `?` 的是可选的。所有 ID 都是**字符串**（雪花 ID，超出 JS 安全整数），原样回传，不要当数字处理。

| 工具 | 域 | 读 / 写 | 要求的权限码 | 参数 |
|---|---|---|---|---|
| `dept_create` | dept | 写 | `sys:dept:add` | `name`: string、`code`: string、`parent_id`?: string、`leader`?: string、`sort`?: integer |
| `dept_list` | dept | 读 | `sys:dept:list` | `name`?: string、`code`?: string、`status`?: integer |
| `dept_rename` | dept | 写 | `sys:dept:edit` | `dept_id`: string、`new_name`: string |
| `dept_set_leader` | dept | 写 | `sys:dept:edit` | `dept_id`: string、`leader`: string |
| `data_change_history` | log | 读 | `log:change:list` | `name`?: string、`entity_type`?: string、`field`?: string、`actor`?: string、`recent_days`?: integer |
| `login_log_list` | log | 读 | `log:login:list` | `username`?: string、`status`?: integer、`ip`?: string、`recent_hours`?: integer、`event`?: string |
| `opera_log_list` | log | 读 | `log:opera:list` | `username`?: string、`status`?: integer、`ip`?: string、`recent_hours`?: integer |
| `menu_create` | menu | 写 | `sys:menu:add` | `title`: string、`type`: string、`parent_id`?: string、`path`?: string、`perms`?: string、`link`?: string、`icon`?: string、`sort`?: integer、`name`?: string |
| `menu_list` | menu | 读 | `sys:menu:list` | `title`?: string、`status`?: integer |
| `menu_set_status` | menu | 写 | `sys:menu:edit` | `menu_id`: string、`enabled`: boolean |
| `role_create` | role | 写 | `sys:role:add` | `name`: string、`code`: string、`remark`?: string |
| `role_list` | role | 读 | `sys:role:list` | — |
| `role_rename` | role | 写 | `sys:role:edit` | `role_id`: string、`new_name`: string |
| `role_set_status` | role | 写 | `sys:role:edit` | `role_id`: string、`enabled`: boolean |
| `role_update_menus` | role | 写 | `sys:role:menu:edit` | `role_id`: string、`grant_menu_ids`?: array、`revoke_menu_ids`?: array |
| `system_health_check` | system | 读 | `—` | — |
| `system_whoami` | system | 读 | `—` | — |
| `user_list` | user | 读 | `sys:user:list` | `username`?: string、`phone`?: string、`dept_id`?: string、`status`?: integer |
| `wf_approve` | workflow | 写 | `—` | `instance_id`: string、`opinion`?: string |
| `wf_instance_detail` | workflow | 读 | `—` | `instance_id`: string |
| `wf_reject` | workflow | 写 | `—` | `instance_id`: string、`opinion`: string |
| `wf_todo_list` | workflow | 读 | `—` | `keyword`?: string |
| `wf_transfer` | workflow | 写 | `—` | `instance_id`: string、`to_user`: string、`opinion`?: string |

审批（`workflow` 域）的工具不挂权限码：能不能办由审批单本身的「能力信封」判（这张单在不在他手上），和网页上的审批中心一样。

### 返回结构

`tools/call` 的结果是一段文本，内容是 JSON（下面是它的形状）。🔴 **超过 4000 字会被截断**（末尾附「结果过长已截断，共 N 字符」），
列表类工具另有条数上限、带 `truncated` 标志 —— 拿到 `truncated: true` 时缩小查询条件再查，不要当成全部。

| 工具 | 形状 |
|---|---|
| `system_whoami` | `{id, username, nickname, is_superuser, is_staff, dept, roles: [str]}` |
| `system_health_check` | `{app, version, database, redis}` |
| `user_list` | `{total_returned, truncated, users: [{id, username, nickname, dept, status, is_superuser, last_login_time}]}`（不返回手机号、邮箱） |
| `dept_list` | `[{id, code, name, parent_id, leader_id, leader_name, status, sort, children: [同形状]}]` |
| `role_list` | `[{id, name, code, status, remark}]` |
| `menu_list` | `[{id, title, name, type, path, perms, status, parent_id, children: [同形状]}]`（`type`：0 目录 · 1 菜单 · 2 按钮 · 3 外链） |
| `login_log_list` | `{window_hours, total_returned, truncated, logs: [{username, event, status, ip, location, browser, os, msg, login_time}]}` |
| `opera_log_list` | `{window_hours, total_returned, truncated, logs: [{username, title, method, path, status, code, cost_time_ms, opera_time}]}` |
| `data_change_history` | `{objects: [{type, name, id}], total_returned, truncated, records: [{time, object, object_id, action, actor, source, changes: [{field, old, new}]}]}`（手机号、邮箱、密码只说改过，不给值） |
| `wf_todo_list` | `{total, items: [{instance_id, title, summary, initiator, step, urgent, arrived_time, back, back_by, back_reason}], hint?, note?}` |
| `wf_instance_detail` | `{instance_id, title, status, workflow, initiator, submitted_time, fields: [{label, value}], can_do: [str]}`（按他的权限裁过字段） |
| 写工具（预演） | 一段文字：要做什么 + 确认链接 |
| 写工具（确认后） | `dept_create` `{name, code, parent_id}` · `dept_rename` `{dept_id, old_name, new_name}` · `dept_set_leader` `{dept_id, dept_name, leader}` · `role_create` `{name, code}` · `role_rename` `{role_id, old_name, new_name}` · `role_set_status` `{role_id, name, status}` · `role_update_menus` `{role_id, added, removed}` · `menu_create` `{title, type, name, path, perms}` · `menu_set_status` `{menu_id, title, perms, status}` · `wf_approve` / `wf_reject` / `wf_transfer` `{instance_id, action, done}` |

时间一律是带时区的 ISO 8601（`2026-12-09T10:00:00+08:00`）。

## 兼容承诺

工具名、参数名、返回里的字段**只加不删、不改含义**；真要破坏就换一个工具名，旧的并存一个 minor（同开放接口的约定，根 `CLAUDE.md`「1.0 起的兼容约定」）。
网关路径、配置键的新旧对照见分册（`AGENTS.md`「兼容层」）。

## 加一个工具

在自己插件的 `ai_tools.py` 里写（MCP 插件扫描各插件的 `ai_tools.py`），装饰器 `from backend.plugin.mcp.core.registry import ai_tool`。
写工具要提供预演函数，必须走 dispatcher；规则和踩过的坑见 [`AGENTS.md`](AGENTS.md)。描述写成中枢能单独读懂的话：不说「我 / 你 / 当前页面」，说「被代表的用户」。
