# workflow/service —— 审批运行时与拿回

> 这份文件是 [审批插件分册](../AGENTS.md) 的**子分册**，记录运行时的不变式与实测结论。
> 跨模块纪律在根分册；新增结论写进离代码最近的分册。

## 拿回：恢复的是「同意之前的实例变量」，不只是那条待办

能拿回 = 这张单**最近一次推进**（`_PROGRESS` 里的动作）是我的同意 / 加签，且之后新建的待办都还没人动。
同意时把「同意之前的 `variables`」和「这次新建了哪些待办」记在 `variables['undo']`。

🔴 **只重建那条待办不够，实例变量要一起恢复**：同意会消费东西（直达标记、加签组）。
实测：赵磊的同意用掉了「直达 n3」，不恢复变量的话拿回后再同意就不再直达 n3（断言 `current == n3` 红）。
`test_take_back_restores_the_resume_jump` 守着（变异：不恢复变量 → 红）。
⚠️ 第一版只有「拿回加签」那条测试，同样的突变下**照样绿**：加签组就算残留，赵磊再同意时他不是组员、
照常往下走，结果碰巧一样。守这条不变式要用「同意消费过状态」的场景。

「最近一次推进是我」和「新建的待办都还没人动」是**互为兜底的两道**：超时自动同意（系统动作）
加进来之后，`_PROGRESS` 里有 `timeout_approve`，两道都能挡住「下一步已经被超时处理了还想拿回」。
变异验证：只去掉一道，`test_no_take_back_after_the_next_step_timed_out` 照样绿；两道一起去掉才红。

### 🔴 或签拿回还要恢复本次取消的其他审批人待办（#306）

**症状**：A / B 或签，A 同意或「在我之后」加签，再拿回，只有 A 重新有待办，B 的待办没有回来。
**根因**：撤销快照只存新建待办和实例变量，没有记本次取消的同节点待办。
**修法**：两条取消路径把实际取消的待办 ID 记进 `undo.canceled`；拿回按历史行的办理人、姓名、`batch`、
`origin_assignee_id` 重建，并通过原有新待办通知和提交后刷新待办的机制通知所有恢复的办理人。
不要重新解析审批人规则，也不要扫描同节点所有 canceled 行——那会恢复转交前的人或之前轮次的历史待办。
旧撤销快照没有 `canceled` 字段时仍按原行为处理；本修复不推断历史上缺失的撤销快照。

**实测证据**（2026-11-13，独立 SQL Server 测试库与 Redis）：`test_take_back_restores_every_canceled_or_task`
覆盖普通同意 / 后加签 × 原办理人 / 已转交四种组合，每种连续拿回两次，随后由另一位审批人完成办理；
修复前四种组合都因缺少待办失败，修复后通过。另有 `test_take_back_after_sign_is_rejected_once_a_member_acts`
验证加签成员已转交时仍不许拿回。新增回归共 5 条通过。
整个审批插件测试集在同一临时 SQL Server 环境为 172 passed / 14 skipped。

## 🔴 「退回给我」只认开始节点，不认「办理人就是发起人」（#403）

**症状**：流程里有「发起人确认」节点（`kind='initiator'`）时，工作台显示「退回给我 1」、「待审批」少 1，列表里却没有一行 `back`。
**根因**：`query_service.todo` 的 `returned_total` 在 SQL 里按 `initiator_id == assignee_id` 数，前提是「审批人解析永远去掉发起人」——
而 `kind='initiator'` 正是那条唯一的例外（`engine/assignee.py`）。逐行的 `back` 按开始节点认，两边口径不一致。
**修法**：`_returned_total` 先按「办理人就是发起人」缩小到这个人自己发起的几张，再对快照里的开始节点 id。评审跟进改成按「版本 × 节点」`GROUP BY` 计数、每个版本只取一份快照（快照 = 发起时那个版本的 `model_json`）：这个计数不封顶，原来逐行把整份快照拉回 Python，「发起人确认」多的流程一个人手上几千条就是几千份大文本。⚠️ 「改派之后两边口径对不上」评审时怀疑过、实测不成立：开始节点上的待办能力信封里没有改派 / 转交（改派接口 409），它只可能在发起人手上。
**实测证据**（2026-11-21，PostgreSQL 私有库）：`test_dashboard_feeds.py::test_returned_total_skips_initiator_confirm_nodes`
旧代码红在 `assert 1 == 0`；修后 `test_dashboard_feeds.py` 13 条、整个审批插件 174 passed / 14 skipped。

## 🔴 预审的审核端是端口，结论落库前再过一遍白名单（#512）

「怎么审」收进 `ai_reviewer.py: Reviewer`（默认 `ai_review_service.LlmReviewer`，调一次 `LLM_*` 配置的模型），
其余都留在 `run_review`：读材料（含附件）、限时（`MODEL_TIMEOUT_SECONDS` 套在 `reviewer.review` 外面）、校验结论、落库、
自动同意、按人裁字段，都不随审核端变。外部审核引擎（#517）的结论是异步回来的，不走 `get_reviewer()`，见下一节。

🔴 **审核端给的结论落库前过 `accept_outcome` 白名单再校验一遍，不管是谁给的。** LLM 审核端自己 `parse_output` 过，再过一次幂等；
换成外部引擎时这就是唯一的闸。变异「直接信审核端」时，`verdict='approve'` 这种不认识的值**被拿去自动同意了**（`pass:approved`）——
白名单挡的不只是「存进库的格式」，还是自动同意前面那道闸。审核端的名字（`Reviewer.model`）失败时也记，进审计。
等审核端之前先还连接（`_no_tx`）：原来预审占着一个连接等模型最多 240 秒。
🔴 **审核端报的名字和 token 数也不受信任**：名字截到列宽 128（`_reviewer_name`），token 数不是非负整数就不记（`_token_count`）；
`get_reviewer()` 放在 try 里。三处任一写坏，异常都出在「记结论 / 记失败」那个事务里，没人接得住，这一行停在 pending 等 10 分钟超时。

**实测证据**（2026-12-07，PG 私有库）：`tests/test_ai_reviewer_port.py` 10 条（假审核端走通预审 → 自动同意 · 四种不合格结论 ·
不存在的字段降级 · 抛异常带名字 · 超长名字和怪 token 数 · 构造就失败 · 等审核端时没开着事务）。变异各自红：跳过 `accept_outcome` → 5 条 ·
名字不截 / token 不校验 → 超长那条 · 去掉等待前的 `_no_tx` → 连接那条。审批插件 188 passed / 14 skipped。

## 🔴 外部审核引擎（#517）：Webhook 触发 + MCP 读写，结论照样过白名单和自动同意的闸

`WORKFLOW_AI_REVIEW_ENGINE=external` 时，提交 / 重新提交 / 重试的事务里预审行直接落成 `waiting`、同一个事务记
Webhook `workflow.ai_review.requested`（只有 `review_id` / `instance_id`），不派 Celery。引擎用
`WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT` 点名的那份 M2M 凭据调 `wf_review_request_get` / `wf_review_submit`
（`review_engine_tools.py` → `review_engine_service.py`）。没走 `get_reviewer()`：结论是异步回来的，但回来之后过的是同一个
`accept_outcome` 和同一个 `maybe_approve`。对外 `waiting` 显示成 `pending`（旧客户端只认四个值）。

| 不这么做会怎样（都是静默的） | 修法 |
|---|---|
| 引擎报一个攒够了数据的 LLM 模型名，**直接继承那个模型的自动同意资格** —— 放闸数据按「流程 × 模型名」算 | 落库的模型名强制 `external:<引擎报的名字>` |
| 两次回调同时到（引擎重试），两次都过了「还在 waiting」那道读，**后到的把先到的结论盖掉** | 落库的 `UPDATE` 自己带 `status='waiting'`，0 行就当没在等 |
| 引擎看了人的决定（它收得到 `workflow.instance.*` 事件）再交一个「对上了」的结论，**自己那份放闸数据刷到 100%**，之后的「建议通过」就真的替人同意了 | 读、写都要求单子还是 `running`（`_waiting`）；LLM 那条路上没人挑得了交卷时间，外部引擎挑得了（评审翻出来的） |
| 接不上（没点名凭据 / 没开网关 / `workflow` 域关了 / 插件停用 / **没有端点订阅这个事件**）：每一单安安静静等满超时，最后显示「模型太久没有返回」，查的人去查一个从没被叫过的引擎 | 提交时判 `engine_ready()` + 插件启用 + 数 `emit` 那条事件 fan-out 出的投递行，有一样不齐当场 `failed` + `engine_unavailable`（`emit` 因此改成返回事件行） |
| 过了截止时间、超时扫描（5 分钟一次）还没轮到：界面还在「预审中」、引擎还读得到 | `_effective_status` / `_waiting` 都按截止时间现算，不等扫描 |
| 引擎等太久 | 搭审批超时那个 beat 任务（`handle_timeouts`）扫，记成和 LLM 超时**一字不差**的 `failed` + `model_timeout`，照样能重试。不另开调度：新调度要种子 + 数据迁移，漏了配置照样能存、beat 永远不排 |

⚠️ 结论格式不对 = 这次预审作废（同 LLM 输出不合格），引擎不能改了再交；但参数**类型**不对（`reasons` 传成字符串）在 dispatcher
就拦下了、单子还在等，可以重交。表结构没动：`waiting` 放得进 `status` 的 16 位，没有迁移。

🔴 **点名的那份凭据不代表任何人**：「可代表的用户」留空、不开「允许代表超级管理员」，带着这两样网关不认、保存时就拒；
只有超管能开通 / 改 / 换令牌 / 撤销它。第一版反过来要求勾「允许代表超管」当锁用，点名一换它就成了能代表超管的普通凭据 ——
判据和实测见 [`mcp/gateway` 分册](../../mcp/gateway/AGENTS.md)「服务身份」，接入步骤见 [`mcp/README.md`](../../mcp/README.md)「审核引擎」。

**实测证据**（2026-12-10，PG 私有库 `fba_517_test` + 一次性 Redis）：`tests/test_ai_review_engine.py` 25 条（含参数化），全走真实 HTTP + 真实发出来的凭据 + 真实的 Webhook 订阅，读库断言。
变异 19 处，18 处各自打红：凭据不认成服务身份 · 服务凭据放过 `X-Acting-User` · 去掉双向隔离 · 服务工具也重查权限码 · 读不查 waiting · 读不查过期 ·
结论不过白名单 · 模型名不加前缀 · 建议通过不走自动同意 · 回写不限 waiting（竞争那条）· 超时扫描不挂到 beat · 超时记成别的 key · 事件带表单内容 ·
没点名凭据也当配好了 · `waiting` 原样下发 · 过期未扫的不算失败 · 外部模式照样派 Celery · ID 用 `isdigit` 判（`'²'` 变成「工具内部出错」）。
⚠️ 「没点名凭据」和「回写不限 waiting」第一版**没打红**：前者测试没开 `MCP_ENABLED`，`engine_ready()` 被网关开关先挡了（测试只差一样时才守得住那一样）；
后者没有并发测试，补了 `test_two_verdicts_racing_land_only_once`（真并发，连跑 5 次稳定）。
评审之后又补 5 处、各自打红：事件没人收也当请求成功 · 单子结束了还收结论 · 引擎凭据不要求超管发 · 不查 `workflow` 域 · 不查插件启用。
等价变异两处：读实例时去掉 `populate_existing`（每次工具调用都是新会话，身份映射不会旧）；
⚠️ CI 的 SQL Server job 红过一次（`test_overdue_before_the_scan_already_reads_as_failed`，读到 `pending`）：是**测试**把 `created_time`
往前拨时用了裸 `text()` —— [tests 分册](../../../tests/AGENTS.md)「测试里用 `text()` 写带时区的时间」那个坑，偏移被丢、「31 分钟前」存成了八小时之后。
判定本身没问题（两边都是带时区的 datetime，ORM 读写），改成走 Core 写。同一个文件里另一条超时测试走的是 `handle_timeouts(now=...)`，一直绿。
「只隔离一个方向」（服务身份走普通用户的判法）**没打红，是纵深**：它没有角色，`perm=None` 的工具对它也不可见，见 [MCP gateway 分册](../../mcp/gateway/AGENTS.md)。

## 🔴 token 数还要管上界：2**31 照记，写结论时溢出、停在 pending（合并后复查）

**症状**：审核端报了一个 ≥ 2**31 的 token 数，预审一直显示「预审中」，10 分钟后变「超时」，自动同意也不跑。
**根因**：`_token_count` 只拒负数 / 布尔 / 非整数；`wf_ai_review.prompt_tokens` / `completion_tokens` 是 32 位 `Integer`，
`_finish` 写结论那一步不在 try 里，int32 溢出没人接 —— 同上面「名字不截」那一类。`review_engine_service`（外部引擎的结论）也用这个函数。
**修法**：上界 `_TOKEN_COLUMN_MAX = 2**31 - 1`，超过当没报（`None`）。
**实测证据**（2026-12-11，PG 私有库）：`test_ai_reviewer_port.py::test_token_counts_beyond_a_32_bit_column_are_dropped_not_left_pending`，
修之前红在 `asyncpg.exceptions.DataError: invalid input for query argument $6: 2147483648 (value out of int32 range)`；
`2**31 - 1` 那一半照记（边界对照）。

## 业务按钮要区分没传字段与显式空值（#571）

`business_actions` 只给当前待办的办理人，提交必须用该轮的 `task_id` 和快照里的 `action_id`。
普通审批保留原能力信封。业务按钮只能传契约列出的参数，去向、状态和人员都由引擎决定。
`validate: false` 要完全省略 `form`。旧动作 DTO 会忽略未知键，并把缺省和显式 null 都解成 None，
因此要在入口检查原请求，再在认领后的事务里按快照检查按钮，拒绝时回滚并独立记审计。

实测 `tests/test_studio.py::test_purchase_thresholds_and_button_authority` 先在显式 null 处收到 200，
修复后空对象、伪造值和 null 都返回 409，三次拒绝都没有改变表单或待办，省略该键才能取消。普通审批仍接受 null。

关联字段只允许选择本人发起且已通过的表单。查询、提交和详情共用 `record_service` 的范围，
轨迹统一隐去关联历史值。审批人没有目标权限时不能写这个字段，合并其他改动要保留库里原值。

For custom actions, send the current task ID and the button ID from the detail response.
Omit `form` entirely when validation is disabled. The server determines routing and business status
from the instance snapshot. Record references are restricted to the current user's approved submissions.
An unrelated edit must preserve inaccessible references without disclosing them in history.

## 发布信息与退回路径都要跟随版本（#571）

旧版只快照表单和模型。管理员保存改名草稿后，发起页和新实例标题立即变了，实际仍执行旧流程；
只改名再发布还会被判为没有变更。管理端继续读定义行，发起页和发起草稿列表读当前发布版本，
待办、已办、抄送、我发起的、监控及详情按实例的 `version_id` 读名称。发布判重包含五项展示信息，
不能用 `or` 把已发布的空值或排序 0 换成草稿值。迁移前的各版本只能冻结升级时的定义值，无法还原原名。

过去普通退回只查走过的路径，汇合后仍能退回某条分支内部。两代设计器都用 `schemaVersion: 1`。
迁移版本保留 `return_policy=1`，无改动重发不切换。新版本使用规则 2，发起时在实例变量中初始化
`return_path`。办理完一个节点才追加，退回时截短，拿回沿用原撤销快照。候选与执行都取这条记录、
当前表单选中的路径和结构前驱的交集。只看全部历史通过记录，会把本轮直达时跳过的节点也带回来。

实测 `tests/test_publication.py` 在修复前复现草稿名称泄露、纯改名不出版本、两档金额汇合后仍能退入分支。
修复后独立 PostgreSQL 与 HTTP 复查两档金额，六个非法目标各带两种 resume，24 次均为 409，
每张单都有 12 条拒绝记录，原任务和表单不变。跨升级的在途单和仍从旧版本发起的单据都能按旧规则退回。
