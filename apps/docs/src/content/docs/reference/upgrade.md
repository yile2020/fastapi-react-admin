---
title: 版本升级
description: 怎么从旧版本升级：直接用镜像部署的拉新镜像即可；fork 后写了业务的按 tag 合并上游，再跑迁移。附兼容承诺和升级前检查清单。
sidebar:
  order: 2
---

升级方式取决于你怎么用这个项目：**直接用镜像部署、没改过代码**的，拉新镜像、重启就行，迁移会自动跑；**fork 之后在上面写了自己业务**的，要把上游的新版本合并进你的仓库，再跑迁移和测试。每个版本的变化写在 [GitHub Releases](https://github.com/yile2020/fastapi-react-admin/releases) 里，每份发版说明都有一节「升级」，写明有没有数据库迁移、要不要改配置。

## 版本号规则

按 semver：破坏下面兼容约定里的任何一条升主版本号（1.x → 2.0），合进一个大功能升次版本号（1.0 → 1.1），只有修复升修订号（1.0.0 → 1.0.1）。1.0.0 起正式按这套约定执行。

移动端 App 和 Web 分开编版本号。它调的是内部接口，旧版 App 连新后端的约定见下表「内部接口」那一行；有哪些功能、哪些留在 Web，见 README「移动端」。

## 兼容承诺

下表来自根目录 [`CLAUDE.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/CLAUDE.md) 的「1.0 起的兼容约定」。破坏其中任何一条都要升主版本号。

| 对外的面 | 承诺 |
|---|---|
| 开放接口 `/api/open/v1/*` 和三语言 SDK | 路径、参数、响应字段、错误码、签名算法不删、不改语义；只加可选参数和新字段。真要破坏就开 `/api/open/v2/*`，v1 保留 |
| Webhook 事件 | 事件名不改，载荷字段不删、不改名，签名方式不变；可以加事件、加字段 |
| 数据库迁移链 | 从任何一个已发布的版本都能 `pnpm db:upgrade` 升到最新；进过 tag 的迁移文件不再改，修错写新迁移 |
| 插件接口 | `plugin.toml` 字段、安装流程、扩展点保持可用，第三方插件照旧能装能跑 |
| 配置键 | `.env` 的键名和参数配置的键不改名；真要改，新旧键并存一个次版本 |
| 内部接口 `/api/v1/*` | 不是公共 API，但会照顾已经装出去的桌面端和移动端：删字段、改路径前会让新旧并存一个次版本 |

不在表里的（页面、组件、`packages/*` 的内部导出）可能随版本调整。如果你直接改过这些地方，合并时留意冲突。

迁移链的承诺实测过：2026-10-31 在 MySQL 8.4 上，用 v0.0.1 建的库一路升到当时的最新版，和模型比对结构差异为 0。

## 镜像部署升级

```bash
bash prod.sh status   # 服务器上跑的是哪个提交、落后 main 多少
bash prod.sh pull     # 拉新镜像
bash prod.sh up       # 先跑迁移（一次性的 migrate 容器），成功了才启动服务
```

**验收**：`bash prod.sh status` 显示的提交和你要升的版本一致；`https://<你的域名>/api/health/status` 返回 200。

升级前先备份数据库。新版本有问题时，按提交号回滚到旧镜像：

```bash
TAG=sha-abc1234 bash prod.sh pull
TAG=sha-abc1234 bash prod.sh up
```

:::caution
这两行**只适用于新旧两版之间没有数据库迁移的情况**。回滚镜像不会回滚数据库；新版本带了迁移时直接换回旧镜像，旧镜像的 migrate 会报 `Can't locate revision`，整站停掉。带迁移的版本按下面[回滚到旧版本](#回滚到旧版本)做。
:::

## 回滚到旧版本

**新旧两版之间没有迁移**：改 `TAG` 拉旧镜像、`up`，就是上面那两行。

**有迁移**：先用**新**镜像把数据库降到旧版的迁移 head，再换旧镜像。顺序反过来就会出现上面说的整站停掉：旧镜像不认得库里的新版本号，旧 api 的启动检查也会拒绝启动。在服务器上和 `docker-compose.prod.yml` 同一层执行，`<新>` 是正在跑的版本（`bash prod.sh status` 显示的提交，写成 `sha-<短 SHA>`），`<旧>` 是要回到的版本：

```bash
# 1. 拉旧镜像，查旧版的迁移 head（输出里带 (head) 的那一行）
TAG=<旧> bash prod.sh pull
TAG=<旧> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic heads'
# 2. 拉新镜像（日常部署拉的是 latest，本地没有 sha- 标签；不先拉，下面的 run 会绕过加速器直连 ghcr.io）
TAG=<新> bash prod.sh pull
#    看两版之间有哪些迁移，逐个 alembic show <修订号> 读说明
TAG=<新> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic history -r <旧 head>:head'
# 3. 停服务，用新镜像降级
bash prod.sh down
TAG=<新> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic downgrade <旧 head>'
# 4. 换回旧镜像
TAG=<旧> bash prod.sh up
```

**验收**：`bash prod.sh status` 显示的是旧版的提交；`/api/health/status` 返回 200。

:::danger
**有些迁移降级时不还原数据，这时要恢复备份。** 只改表结构的迁移能干净降回去；改数据的迁移（加密、清理）downgrade 什么都不做，数据停在新格式。第 2 步读说明时看到「downgrade 什么都不做」「保留密文」就属于这种。比如回到 1.1.0：`at000000configsecret` 已经把参数配置里的密钥加密，降级后仍是密文，1.1.0 读不了，所以要按「停服务 → 恢复升级前的备份 → `TAG=<旧> bash prod.sh up`」做。恢复备份会丢掉升级后新写入的数据。
:::

已经直接换了旧镜像、站点停了的：先 `TAG=<新> bash prod.sh pull && TAG=<新> bash prod.sh up` 起回新版，再按上面的步骤做。

详细命令见[部署到服务器](/getting-started/deployment/)。

## 升级到 1.3.0 及以后

1.3.0 起本系统**不再内置对话助手**，改为通过 MCP 把能力交给外部的 agent 中枢（见 [MCP 接入](/features/ai-assistant/)）。下面按「会不会影响你」排了序，镜像部署和 fork 都适用。

对话功能是整块下线，没有可以并存的新接口，所以对话相关的内部接口这次**没有过渡期**，是上面兼容承诺「内部接口」一行的例外；MCP 的接口和配置键照常新旧并存到 2.0。

**1. 网页对话和模型密钥管理下线，会话记录不迁移。** 「AI 助手 → 对话助手」整页对话、顶栏的侧滑抽屉和「模型密钥管理」页删掉了，接口 `/api/v1/ai/chat`、`/api/v1/ai/conversations`、`/api/v1/ai/providers` 一并删除。这一版的迁移会删掉 `ai_conversation`、`ai_message`、`ai_provider` 三张表和对应的菜单、权限码：**库里的对话记录和模型密钥升级后就没了**，要留的话升级前自己导出。降级不会把它们找回来，要恢复只能用升级前的备份。

**2.（破坏性变更）审批的 AI 功能改从 `.env` 读模型，不再回落到 AI 插件的模型供应商。** AI 预审、发起时填单、一句话生成流程原来用「模型密钥管理」里的默认模型，1.3.0 起改读三项配置，**没有任何回落**：升级后不配，原来能用的这三个功能会直接报「管理员还没有配置模型」。管理员要在升级时把设置抄进 `LLM_*` 这几个键（OpenAI 兼容接口，地址带 `/v1`；也可以直接指向 agent 中枢的模型网关）：

```bash
LLM_BASE_URL='https://api.deepseek.com/v1'
LLM_API_KEY='<API Key>'
LLM_MODEL='deepseek-chat'
```

写进 `.env.server`（fork 的开发环境写进 `apps/api/backend/.env`），api 和 worker 挂的是同一份文件。没配时这几个功能会提示「管理员还没有配置模型」，其余功能不受影响。原来在「模型密钥管理」里配的值不会自动迁过来：**升级前先抄下地址和模型名**（第 1 条里那张表会被删掉）；API Key 在界面上只显示掩码，要到模型服务商的控制台重新取一份。

可选的 `LLM_TIMEOUT`（**单次**请求超时，默认 120 秒）和 `LLM_MAX_RETRIES`（还没吐出内容之前的重试次数，默认 1）：这三个功能外面那层等待按「(重试次数 + 1) × 单次超时」推出来，另受各自的硬顶约束 —— 填单 290 秒、一句话生成每轮 145 秒（两轮落在 nginx 的 300 秒里）、预审 240 秒（预审任务一共 300 秒）。配得超过硬顶的部分等不到。

**3. 配置键改名，旧键并存到 2.0。** MCP 相关的键从 `AI_*` 改成 `MCP_*`。没设新键时旧键照样生效，启动日志里会有一条告警指出用到了哪些旧键；建议趁这次升级改掉。

| 旧键（2.0 删） | 新键 |
|---|---|
| `AI_MCP_ENABLED` | `MCP_ENABLED` |
| `AI_MCP_RATE_PER_MINUTE` | `MCP_RATE_PER_MINUTE` |
| `AI_TOOL_DOMAINS` | `MCP_TOOL_DOMAINS`（去掉了 `weather` 域） |
| `AI_WEB_BASE_URL` | `MCP_WEB_BASE_URL` |
| `AI_CONFIRM_TOKEN_EXPIRE_SECONDS` | `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` |
| `AI_CONFIRM_REDIS_PREFIX` | `MCP_CONFIRM_REDIS_PREFIX` |

下面这些键**直接删了**，没有新键：留在 `.env` 里不会报错，但也不再起任何作用，可以删掉。

| 删掉的键 | 原来管什么 |
|---|---|
| `AI_AGENT_ENGINE` · `AI_MAX_TOOL_ROUNDS` · `AI_CHAT_RATE_PER_MINUTE` | 网页对话的引擎、工具轮数、限流 |
| `AI_ENCRYPT_SECRET_KEY` | 模型密钥的落库加密 |
| `AI_CONFIRM_MUTATING_TOOLS` | 网页对话里写操作要不要确认。MCP 发起的写操作一直都要本人确认，不受它影响 |
| `AI_EXTERNAL_HTTP_TIMEOUT` · `AI_EXTERNAL_HTTP_USE_PROXY` | 天气工具的外部请求（天气工具已删） |

**4. 新增委托 JWT，用户名要两边对齐。** 网关除了 M2M 凭据，还认 agent 中枢代表当前登录的人现场签的短时 JWT（`MCP_DELEGATION_ISSUERS` / `MCP_DELEGATION_AUDIENCE` / `MCP_DELEGATION_MAX_TTL_SECONDS`，默认不认任何签发方，不配就和以前一样）。JWT 里的 `sub` 按**本系统的用户名**对应，**两边的用户名靠人工对齐**：中枢里改了名，或者两边恰好有同名的不同人，就会代表错人，这边察觉不到。启用前把两边账号对一遍，见 [MCP 接入](/features/ai-assistant/#两种凭据)。

**5. MCP 菜单、地址和权限码换了，桌面端要升级。** 「MCP 凭据」「调用日志」挪到顶层的「MCP 接入」菜单下（雪花主键的库由迁移挪；自增主键的库这两项留在原处，照样能用），路由从 `/ai/mcp-client`、`/ai/tool-log` 换成 `/mcp/client`、`/mcp/tool-log`，旧地址重定向。权限码 `ai:mcp:*` → `mcp:client:*`、`ai:log:list` → `mcp:log:list`，迁移按菜单名改，角色授权跟着走；菜单上新旧码并存到 2.0，后端只认新码。网关地址 `/api/v1/ai/mcp` → `/api/v1/mcp`，管理接口 `/api/v1/ai/...` → `/api/v1/mcp/...`，旧路径并存到 2.0。

桌面端把前端打进了安装包，**1.2 及以前的桌面端连 1.3.0 的后端**会这样：

- 顶栏的 AI 抽屉还在，点开对话会请求已经删掉的接口，发不出去
- 它没有 `/mcp/*` 这几个路由，侧边栏里**少了「MCP 凭据」「调用日志」两项**
- 其余页面照常

所以服务端升到 1.3.0 后，桌面端也装新版（Windows / Linux 的自动更新会在下次退出时装上）。网页端和后端同一次发版，不受影响。

**6. 写操作确认不再要权限码。** 打开 MCP 发来的确认链接，原来要有 `ai:chat:use`，现在只要登录，而且只有被代表的那个人本人能打开；执行时照样按他的权限重新判。原来为了让人能确认而授的 `ai:chat:use` 可以收回（这一版的迁移会把它和 AI 对话的菜单一起删掉）。

**7. 对接 MCP 的外部系统看一下这三处工具变化。**

- `user_list` 的 `dept_id` 改收**字符串**（雪花 ID 超出 JS 安全整数，当数字传会变成别的部门）。老调用方照旧传数字也收，但经 JS 写的中枢传数字时值已经变了
- `dept_list` 每个节点只返回 `id`、`code`、`name`、`parent_id`、`leader_id`、`leader_name`、`status`、`sort`、`children`；`menu_list` 只返回 `id`、`title`、`name`、`type`、`path`、`perms`、`status`、`parent_id`、`children`。原来带着的其他列（图标、组件、`deleted` 等内部列）不再返回
- `weather_query` 工具删了

**8. 这一版带数据库迁移**：`ax000000mcpmenu`（权限码改名、菜单挪位、调用审计的会话列可空）、`ay000000mcppaths`（MCP 两页的菜单路径），以及删除 AI 对话三张表和菜单的那一条。`bash prod.sh up` 会自动跑。

**9. 自己写了插件的，查一下有没有引用对话的代码。** 下面这些随对话一起删了，**没有留兼容别名**，引用了它们的插件在启动加载时会 `ImportError`：引擎端口 `AgentRuntimePort`、`MessageRole` / `ProviderType` 两个枚举、`backend.plugin.ai.model` 里的 `AiConversation` / `AiMessage` / `AiProvider`，以及整个 `backend.plugin.ai.llm`（业务里调模型改用 `backend.common.llm`，配置见第 2 条）。工具注册（`@ai_tool`）、dispatcher、`backend.plugin.ai.model` 里 MCP 的两张表这些导入路径照旧能用，到 2.0 才删。

**10. MCP 凭据并进了「能力开放 → 应用管理」（#515）。** 一个外部系统只登记一次：同一个应用上分别开通**开放接口**（AK/SK 签名）和 **MCP**（令牌代表用户），各自启停。迁移 `ba000000mcpintoopen` 把每一份在用的 MCP 凭据变成一个只开了 MCP 的应用：**令牌不变、照样能用**，凭据标识（审计里的 `mcp:<标识>`）、可代表的用户、写权限、工具白名单、限流都原样搬过去；已删除的凭据不搬。

- 「MCP 凭据」菜单没了，开通 / 修改 / 撤销 MCP 在「应用管理」每一行的「MCP」里；权限码还是 `mcp:client:*`，原来有「MCP 凭据」页的角色升级时自动补上「应用管理」页（只看得到、管得了只开了 MCP 的应用；动开放接口照样要 `open:app:*`）
- `/mcp/client`、`/ai/mcp-client` 跳到 `/open/app`；接口 `/api/v1/mcp/clients`、`/api/v1/ai/mcp-clients` 照样能用（读写都落到应用上，2.0 删）。新代码用 `/api/v1/open-apps/{id}/mcp`
- 应用的停用、过期、删除对 MCP 一起生效；IP 白名单只管开放接口
- 桌面端：旧版本侧边栏里「MCP 凭据」那一项会消失，升级桌面端即可

## 升级到 1.1.1 及以后

这一段同时适用于镜像部署和 fork。跨版本升级（比如 1.1.0 直接升到 1.1.2）也照这里做。

**1. 升级前先配 `CONFIG_ENCRYPT_SECRET_KEY`。** 1.1.1 起，参数配置里密钥类的值（SMTP 授权码 `EMAIL_PASSWORD`，以及键名以 `PASSWORD`、`SECRET`、`TOKEN`、`API_KEY` 等结尾的配置）改成加密存储，迁移 `at000000configsecret` 会把库里已有的明文加密掉，用的就是这把密钥：

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

把输出写进 `.env.server`（模板里这一行默认留空；fork 的开发环境写进 `apps/api/backend/.env`）：

```bash
CONFIG_ENCRYPT_SECRET_KEY='<上面生成的 64 位十六进制>'
```

`docker-compose.prod.yml` 里的 api、migrate、worker、beat 挂的是同一份 `.env.server`，配一处就够。

:::danger
**库里存过这类值、又没配密钥时，迁移会中止，新版 api 起不来**，日志里会报「未配置有效的 CONFIG_ENCRYPT_SECRET_KEY」。补上密钥后重新 `bash prod.sh up` 即可，这条迁移可以重复执行，不会二次加密。

库里没存过的（比如从没在界面上填过 SMTP 授权码）升级不受影响，但以后在界面上保存密钥时同样需要它，所以照样先配上。
:::

这把密钥要**备份好、不要再换**：换了或丢了，库里已经加密的值就解不开了。

**2. 这一版带两条新迁移**：`as000000whsecrets`（Webhook 历史签名密钥）和 `at000000configsecret`（参数配置密钥加密）。`bash prod.sh up` 会自动跑。

**3. HTTPS 部署在 `.env.server` 里补 `COOKIE_SECURE=true`**，然后重启。新模板里已经带着；从旧模板拷出来的配置文件没有这一行。

**4. 外链和内嵌菜单的地址必须是完整的 `http://` 或 `https://` 地址。** 库里已有的相对地址菜单照常显示，但打开编辑再保存会被拒绝（422），要先改成完整地址。

**5. 建议轮换 SMTP 授权码。** 旧版本的参数配置读接口会把它明文返回。

:::caution
**回退到 1.1.0 要先恢复升级前的数据库备份。** 迁移的 downgrade 不会把密文还原成明文，1.1.0 的程序读不了新格式。
:::

## fork 项目升级

把上游加成一个远程仓库，**按 tag 合并**（不要直接合 `main`，`main` 上可能有还没发版的改动）：

```bash
git remote add upstream https://github.com/yile2020/fastapi-react-admin.git   # 只需一次
git fetch upstream --tags
git merge v0.12.0            # 换成你要升到的版本
```

解决完冲突后：

```bash
pnpm install:all             # 依赖可能有变化
pnpm db:upgrade              # 跑上游新加的迁移
pnpm typecheck --force       # 类型检查别信缓存
pnpm test                    # 后端测试（需要本地 fba_test 库，见 CONTRIBUTING.md）
```

**验收**：`pnpm db:current` 显示在 head；`pnpm typecheck --force` 和后端测试全绿；`pnpm dev` 起来后登录、打开几个你自己的业务页面看一眼。

### 迁移出现两个 head

你自己写过迁移、上游这一版也加了迁移时，迁移链会分叉成两个 head，`pnpm db:upgrade` 会报多个 head。用 Alembic 生成一个合并迁移：

```bash
cd apps/api/backend
uv run alembic heads                       # 确认是两个 head
uv run alembic merge heads -m "merge upstream v0.12.0"
cd ../../.. && pnpm db:upgrade
```

仓库里的守卫测试 `test_single_head` 也会在出现两个 head 时变红，提醒你做这一步。

:::caution
**不要改上游的迁移文件**，哪怕合并冲突落在里面。已经升级过的库不会重新执行旧迁移，改了只会让新装的库和老库对不上，而且不会报错。修错写一个新迁移。
:::

### 常见冲突位置

出在你和上游都改过的文件。常见的有：菜单和权限的种子数据（`backend/sql/*/init_snowflake_test_data.sql`）、前端的页面注册表（`apps/web/src/lib/page-registry.tsx`）、侧边栏和路由文件。把自己的业务尽量放在新文件、新目录、新插件里，不去改底座的文件，以后升级的冲突就少。

## 桌面端与移动端

- 桌面端：从 [Releases](https://github.com/yile2020/fastapi-react-admin/releases) 下载新安装包覆盖安装。应用内的自动更新要由你的页面主动调用检查，见[桌面端与移动端](/features/clients/)
- 移动端：重新构建并分发 App

旧版客户端会拿旧前端调新后端，所以内部接口的删改会保留一个次版本的过渡期（见上面的兼容约定）。

## 升级前检查清单

- [ ] 读过目标版本（以及跳过的每个版本）发版说明里的「升级」一节
- [ ] 备份了数据库
- [ ] 确认这一版有没有迁移、要不要改配置；从 1.1.0 升级的，先看上面[那一段](#升级到-111-及以后)；升到 1.3.0 的，先导出要留的 AI 对话记录、抄下模型地址和模型名（见[那一段](#升级到-130-及以后)）
- [ ] 测试环境先升一遍，跑过冒烟测试（登录、几个核心页面、一条审批）
- [ ] 准备好回滚用的镜像标签（`sha-<旧提交>`）
- [ ] 生产升级后检查 `/api/health/status` 返回 200
