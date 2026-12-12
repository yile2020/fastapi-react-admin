# common/llm —— 调模型网关的客户端，和失败时给人看的那句话

> 这份文件是 [公共层分册](../AGENTS.md) 的**子分册**。客户端原来在 AI 插件里，#511 搬到公共层：审批的 AI 功能
> 是业务调一次模型，不该依赖 AI 插件。#514 网页对话（引擎 · 会话 · 模型密钥）整个删了，AI 插件那边的转发一起删，
> 这里的客户端只剩审批预审 / 填单 / 设计器生成在用；它的测试挪到了 `tests/test_llm_client.py`。
> 内网网关的 `verify_ssl` / `trust_env` 两条约束写在 `client.py` 的模块注释里。
> 跨模块纪律在根分册；新增结论写进离代码最近的分册。


## 业务调模型走 `LLM_*` 配置，不经过 AI 插件（#511）

`config.py: configured_client()` 按 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`（必填）和
`LLM_TIMEOUT` / `LLM_VERIFY_SSL` / `LLM_USE_PROXY` / `LLM_MAX_RETRIES`（可选）现建一个客户端，每次现读 `settings`、不缓存。
审批的预审 / 填单 / 设计器生成都从这里取（`plugin/workflow/service/ai_assist.py: build_client`、`ai_review_service._build_client`）。

- 🔴 **七项都要带进客户端**。漏一个的表现不像漏配置：漏 `verify_ssl` 是「内网证书验不过」，漏 `use_proxy` 是纯超时，
  漏 `max_retries` 是网关抖一下就报错 —— 三种看起来都像「网关挂了」
- **没配全抛 `LlmNotConfiguredError`，调用方翻成「管理员还没有配置模型」**（硬纪律 9）。缺了哪几项只进日志：
  那句话会回给每一个点「AI 填单」的普通员工
- 超时 1–600、重试 0–5，越界也当没配好（同原来的供应商表单）：超时 0 时每次当场超时，看起来像网关挂了
- 字段必须在 `conf.py` 里声明（不能只写 `plugin.toml`），否则容器环境变量覆盖不了

**实测证据**（2026-12-06，PostgreSQL 私有测试库）：`tests/test_llm_config.py` 13 条（含超时 / 重试次数越界）+
`test_ai_fill.py::test_no_model_configured_says_so_instead_of_hiding` + `test_ai_review.py::test_no_model_configured_fails_visibly`；
审批插件 + AI 插件 + i18n 共 390 条过。变异：`configured_client` 漏传 `max_retries` → 第一条红。

## 🔴 报错里不带上游响应体和网关地址（#317）

**症状**（#514 之前，网页对话和「模型密钥管理」都还在时）：`base_url` 只校验协议头，能指向任意内网地址。「测试连接」把非 200 的
响应体前 200 字回给调用者 = 半盲 SSRF（能探内网服务、读到它的报错内容）；对话里「连不上模型网关（{base_url}）」经错误帧
发给每一个能用对话的**普通用户**。现在同一句话回给点「AI 填单」「AI 预审」的普通员工，约束不变。
**根因**：不止 issue 里点名的 `client.py` 一处 —— 两个引擎都把 `str(e)` 当错误帧（pydantic-ai 的 `ModelHTTPError`
的 `str` 里就带着响应体），`chat_service` 拼 `对话出错：{e}`，审批的 AI 填单 / 设计器兜底也是 `str(e)`。
**修法**：`client.py: user_facing_error(e)` 一处翻译 —— 自己抛的 `ServerError` 原样（`_explain_http_error` 只按状态码说人话、
400 给出常见原因）· 带 `status_code` 的按状态码 · 超时 / 连接错误各一句 · 认不出的只说异常类型。
🔴 **顺着异常链（`__cause__` / `__context__`）按类型认**，不看最外层的类名：pydantic-ai 把 openai 的 `APIConnectionError` /
`APITimeoutError` 包成 `ModelAPIError` 再 `raise … from e`，只看最外层的话同一次断网 pydantic_ai 引擎说「ModelAPIError」、native 说「连不上」
（评审抓的；第一版按类名子串猜，两个都没猜中）。全文和地址只进服务端日志。
上面五处都改走它（审批插件经 `ai_assist.explain_failure`，#511 起直接用公共层，不再 lazy import AI 插件）。

⚠️ **没做目标地址校验**（issue 的第二条建议）：自建模型网关在内网是合理部署，一刀切挡私网会把它们全挡掉；要做得是可配置的白名单，
单独做。#514 之后 `base_url` 只能从 `.env`（`LLM_BASE_URL`）来，界面上没有任何入口能改它（「模型密钥管理」和 `ai:provider:*` 权限码都删了），
所以这条探测面只剩「能改服务器配置的人」—— 那个人本来就在内网里。留着这段是为了：哪天又加回一个能在界面上改地址的入口，
状态码那句话（401 / 404 / 400 / 其他）和耗时仍然能区分「端口开着、是个 HTTP 服务」，到时候要一起做地址白名单。

**实测证据**（2026-11-16，PostgreSQL 私有测试库；当时的测试文件随 #514 删了，`user_facing_error` 那几条挪进 `tests/test_llm_client.py`）：6 条 —— 本机起一个真 socket「内网服务」，
回 400 / 500 / 502 + 带秘密的响应体，经真实「测试连接」接口：状态码在、秘密和 `127.0.0.1` 都不在；端口空着时只回固定那句；
`ModelHTTPError` 的 `str` 本来带着响应体（断言了前置）、翻译后不带。pydantic-ai 引擎那条「模型报错是可见的一帧」改成断言
不出原文。AI 插件 + 审批的 AI 填单 / 设计器共 180 条全过。变异：状态码分支拼上响应体 → 4 条红；连不上那句拼上地址 → 1 条红；
只看最外层不顺着异常链 → `ModelAPIError` 那条红。
⚠️ 「测试接口改回 `str(e)`」**没打红，是等价变异**：`stream_chat` 抛的都是已经清洗过的 `ServerError`，`str` 就是那句话 ——
这一层的防线在 `client.py`，不在测试接口。

## 🔴「失败重试次数」原来存了不用（#498）

**症状**（当时是「模型密钥管理」里供应商的一个字段，#514 起是 `LLM_MAX_RETRIES`）：能改、能进审计，网关偶发 503 / 连接抖动时照样一次就报错。
**根因**：客户端没读这个字段（当时的 pydantic-ai 引擎还给 SDK 写死了 `max_retries=0`）。
**修法**：建客户端时带上 `max_retries`。`stream_chat` 只在**还没吐出内容之前**重试（连接失败 / 超时 / 网络错误 / 对端断连 / 408 · 409 · 429 · 5xx，
同 openai SDK 的判据；间隔固定 1、2、4… 秒、最多 8 秒，不认 `Retry-After`），流开始后不重来（会重复输出）。外层套 `aclosing`：调用方提前关流时 HTTP 连接当场收尾，不等 GC。
⚠️ 超时也重试：配 N 次最坏要等 (N+1) × 超时，默认 1。
**实测证据**（2026-12-05，当时在 AI 插件的测试里，12 条，MockTransport，不连网关）。变异：不重试 → 3 条红；吐过字也重试 → 1 条红；pydantic 写死 0 → 1 条红；去掉 aclosing → 1 条红；只认原来两种异常 → 2 条红。
#514 把引擎相关的那条删掉、其余原样挪进 `tests/test_llm_client.py`（2026-12-09 私有库上全过）。

## 🔴 外层超时要从 `LLM_TIMEOUT` × (重试 + 1) 推出来，不能写死（1.3.0 发版前复查）

**症状**：`LLM_TIMEOUT` 写的是「单次请求超时」、默认 120 秒，但审批的填单 / 设计器在外面套了写死的 `asyncio.wait_for(..., 90)`，
预审是 240：慢模型一次 100 秒才回来的请求被外层掐掉、报「模型太久没回」；`LLM_MAX_RETRIES` 的重试也轮不到。两个键都不报错，只是不是它写的意思。
**修法**：`config.py: call_timeout(cap=...)` = (N+1) × `LLM_TIMEOUT` + 重试间隔（同 `client._retry_delay`）+ 5 秒余量，再按调用方自己的硬顶截
（填单 290 · 设计器每轮 145 · 预审 240，都来自 nginx / Celery 任务的 300 秒）。三处改调 `round_timeout()` / `model_timeout()`。
⚠️ 这两个键 1.3.0 发版后就冻结成配置契约（根 `CLAUDE.md`「1.0 起的兼容约定」），语义要在发版前定准。
**实测证据**：`plugin/workflow/tests/test_ai_timeouts.py` 4 条，旧代码上收集就失败（没有 `call_timeout`）；默认配置下三处外层 ≥ 120 那条
是直接对着「填单 / 设计器 90 秒」写的。
