---
files:
  - "apps/api/backend/plugin/open/api/router.py"
  - "apps/api/backend/plugin/*/plugin.toml"
  - "apps/api/backend/plugin/open/api/open_v1/**"
  - "apps/api/backend/plugin/open/schema/open_v1.py"
  - "apps/api/backend/plugin/open/gateway/**"
  - "apps/api/backend/plugin/open/sdk/**"
  - "apps/api/backend/plugin/open/events.py"
  - "apps/api/backend/plugin/open/service/sync_service.py"
  - "apps/api/backend/plugin/open/service/webhook_*.py"
  - "apps/api/backend/plugin/open/service/event_service.py"
  - "apps/api/backend/plugin/*/webhook_events.py"
  - "apps/api/backend/app/admin/service/user_service.py"
  - "apps/api/backend/app/admin/service/dept_service.py"
  - "apps/api/backend/plugin/workflow/service/runtime_service.py"
  - "apps/api/backend/plugin/workflow/service/review_engine_service.py"
  - "apps/api/backend/core/conf.py"
  - "apps/api/**/.env*.example"
  - "!**/tests/**"
---

# 对外契约只增不破：开放接口 v1、SDK 签名、Webhook 事件、配置键

根 `CLAUDE.md`「1.0 起的兼容约定」承诺了这几个面不做破坏性修改。调用方和部署环境都在别人那里，
破坏了**我们的测试一条都不会红**，对方拿到的是空值、401 或者静默回落到默认配置。
在这些面上做破坏性修改要升 major，所以 PR 里出现了，就必须是有意为之并写进升级文档。

## 什么算破坏

| 面 | 破坏（要报） | 允许 |
|---|---|---|
| `/api/open/v1/*`（`api/router.py` 里 `open_v1` 的前缀与挂载、`plugin.toml` 里 `[app] router` 列出的 `"open_v1"`、`api/open_v1/`、`schema/open_v1.py`、`sync_service.py`） | 改 `open_v1 = APIRouter(prefix='/api/open/v1')` 的前缀，或摘掉 / 改挂它下面的子路由（子路由只声明 `/users`、`/depts` 这类相对路径，改前缀等于整组 v1 路径改名）；从 `plugin.toml` 的 `router = [...]` 里删掉或改名 `"open_v1"`（`plugin/router.py` 只挂列表里有的路由：只剩 `"v1"` 照样启动、管理接口照常，整组开放接口却没了）；删 / 改名路径、参数、响应字段；改字段类型或含义（例如 ID 从 `str` 改成 `int`，时间不再带时区）；收紧参数取值范围；删除或改名 `OpenApiError` 的 `error_code` | 加可选参数、加响应字段、加新路径；真要破坏开 `/api/open/v2/*`，v1 留着 |
| 签名算法（`gateway/signature.py`、`service/webhook_sign.py`、`sdk/` 三语言 + `test_vectors.json`） | StringToSign 的组成或顺序、哈希算法、头名改变；改 `test_vectors.json` 已有向量的期望值 | 新增向量；三语言 SDK 和服务端同步加可选能力 |
| Webhook 事件（`events.py`、各插件 `webhook_events.py`、`emit(...)` 的 `data`） | 事件名改名或删除；`data` 里删字段、改字段名、改类型；改投递头或签名方式 | 加新事件、往 `data` 里加字段 |
| 配置键（`core/conf.py`、`.env*.example`、各插件 `plugin.toml` 的 `[settings]`） | `.env` 键名改名或删除而不接旧键；改默认值导致已部署环境行为改变 | 加新键；改名时新旧并存至少一个 minor |

`emit` 的载荷往往是一条 `select(...)` 查出来的列（`user_service.emit_user_event`、`dept_service`），
**改那条 select 的列就是改 Webhook 载荷**，即使 diff 看起来只是内部查询。

## 例子

Webhook 载荷（`app/admin/service/user_service.py`）：
```python
# ❌ 删掉 dept_id：订阅 user.updated 的对方按字段名取值，静默拿到空值
select(User.id, User.username, User.status)
# ✅ 只加不删
select(User.id, User.username, User.dept_id, User.status, User.nickname)
```

配置键改名（#521 / PR #531 的做法，`core/conf.py`）：
```python
# ❌ 直接把 AI_MCP_ENABLED 改名为 MCP_ENABLED：只在 .env 写了旧键的部署升级后网关静默关掉
MCP_ENABLED: bool = False
# ✅ 新键默认值写在 conf.py，旧键保留为 Optional，没设新键时接上旧键的值并在启动时告警（_legacy_mcp_keys）
MCP_ENABLED: bool = False
AI_MCP_ENABLED: bool | None = None
```
只改 `plugin/mcp/plugin.toml` 也要审查。沿 `PluginSettingsSource` 追踪清单值是否进入 `Settings`，
再看 `_legacy_mcp_keys` 是否仍会接上旧键，确认新值会盖过旧键才报兼容问题。
例如 `MCP_ENABLED` 在 `conf.py` 已有默认值，`PluginSettingsSource` 会过滤清单里的 `MCP_ENABLED = false`。
只配置了 `AI_MCP_ENABLED=true` 的部署仍会沿用旧值，单改清单不会关闭网关。

## 怎么报

- 指出改了哪个面、哪个字段/键/事件，以及老调用方或老部署会看到什么
- 如果是有意的破坏：要求 PR 同时开新版本路径（或新旧并存），并更新升级文档（`apps/docs/src/content/docs/reference/upgrade.md` 和 `en/reference/upgrade.md` 两份）和对接文档 `plugin/open/README.md`
- 内部接口 `/api/v1/*`、页面、`packages/*` 的内部导出**不在**本检查范围内。`api/router.py` 里同时挂着内部管理接口
  （`v1 = APIRouter(prefix=settings.FASTAPI_API_V1_PATH)` 下的 `/open-apps` 等）：只动那一段就没有问题要报，只看 `open_v1` 那一段
- 所有插件清单都按「配置键」检查 `[settings]`。仅 `plugin/open/plugin.toml` 还要核对 `[app] router` 里的 `"open_v1"`。
  只改 `summary` / `version` / `description` / `tags`、调整路由顺序或只动内部 `"v1"` 不用报。
