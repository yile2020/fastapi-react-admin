---
title: 版本升级
description: 怎么从旧版本升级：直接用镜像部署的拉新镜像即可；fork 后写了业务的按 tag 合并上游，再跑迁移。附兼容承诺和升级前检查清单。
sidebar:
  order: 2
---

升级方式取决于你怎么用这个项目：**直接用镜像部署、没改过代码**的，拉新镜像、重启就行，迁移会自动跑；**fork 之后在上面写了自己业务**的，要把上游的新版本合并进你的仓库，再跑迁移和测试。每个版本的变化写在 [GitHub Releases](https://github.com/yile2020/fastapi-react-admin/releases) 里，每份发版说明都有一节「升级」，写明有没有数据库迁移、要不要改配置。

## 版本号规则

按 semver：破坏下面兼容约定里的任何一条升主版本号（1.x → 2.0），合进一个大功能升次版本号（1.0 → 1.1），只有修复升修订号（1.0.0 → 1.0.1）。1.0.0 起正式按这套约定执行。

从 1.3.0 起，桌面端安装包和 Android 安装包随同一个 Release 发布，版本号和 Web 一致。旧版客户端连新后端的约定见下表「内部接口」那一行；手机 App 有哪些功能、哪些留在 Web，见 README「移动端」。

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

## 升级到 1.7.0

从 1.6.1 升级**没有数据库迁移**，普通部署无需新增环境变量。需要向监控平台上报日志、链路和指标的，请在升级前显式设置 `GRAFANA_OTLP_ENABLE=true`。已有接收端或旧开关的兼容规则见下文（#586）。

### 手机审批

- 在 App、微信小程序和 H5 里，从待办或消息打开申请，就能按流程填写、确认、退回或验收。提交结果不明时会重新核对。流程仍在网页端设计和发布（#587）。
- 审批中心四个列表都能按标题或摘要搜索。勾选「连续办理」，办完一张会在当前搜索结果中找下一张。新建申请可自动存草稿。办理已有审批时，离开详情页会提醒你还有修改未提交。直接退出微信小程序可能收不到提醒，未提交的内容也可能丢失（#605）。
- 转交、加签时，匹配超过 20 人也能继续找。网页端点「加载更多」，手机端可滑到底部继续加载，已选人员保留（#606）。
- 审批照片上传前会逐张检查。App 可转换 HEIC 并按需压缩大图，微信可压缩超限的 JPEG，H5 会提示图片超限。普通附件保留原件。微信打不开附件时会提示到电脑上查看（#607、#599）。
- 微信登录后能正常续期，清理旧登录记录时不会误删新记录（#594）。

**本版尚未在手机 App 和微信小程序上做真机测试，发布后补测。**

### 界面和构建

- App 和小程序的按钮、列表和操作面板样式更统一，Android 键盘弹出时面板会避让。后台组件沙箱可切换查看网页、App 和小程序三端效果（#596）。
- 网页端角色和数据权限的工具栏、审批中心及其他两栏页面的间距会跟随个人设置里的页面边距（#588、#600、#609）。
- 微信正式构建会检查 AppID、HTTPS 接口地址和主包大小，失败会清除旧包，避免误传。仅自行构建正式小程序时需提供 `WEAPP_APPID` 和 `TARO_APP_API_BASE`。构建不会自动提审或上架（#604）。
- 三份 README 补充了服务器赞助商及各自提供的服务（#589）。

### 升级与回退

先备份数据库，记下当前提交。按[镜像部署升级](#镜像部署升级)操作，`bash prod.sh pull` 和 `bash prod.sh up` 两步都将 `TAG` 设为 `sha-` 加上 v1.7.0 对应的完整提交号。用 `bash prod.sh status` 核对提交，确认 `/api/health/status` 返回 200 且版本为 `1.7.0`。先升级服务端，再更新客户端，以便审批选人能加载下一页。

退回 1.6.1 时，两步都用 `TAG=sha-23e49306a38fba0f1e25a6363431feda8ec50374`，恢复原监控配置并复查版本和健康状态，无需回退数据库。客户端需单独处理。**小程序从 1.7.0 退回旧版后，用户可能要重新登录**，因为旧版可能读不懂新版保存的登录记录（#594）。Android 通常不能直接覆盖降级，需要固定版本的桌面端请先关闭自动更新。

### OTLP 外发

:::caution
如果旧部署只靠默认地址 `fba_alloy:4317` 接收监控数据，**请在升级到 1.7.0 前手动在 API 挂载的 `.env.server` 中添加 `GRAFANA_OTLP_ENABLE=true`**。否则升级后 API 将停止向该地址发送日志、链路和指标。
:::

从 1.7.0 起，普通生产默认只保留本地日志、请求 ID 和 `/metrics`。新版全栈示例随附 Alloy，生产环境只配置过非空 `GRAFANA_OTLP_GRPC_ENDPOINT` 的部署也会继续外发。开发环境只填地址不会开启外发。

| 原有配置 | 升级操作 |
|---|---|
| 自建接收端叫 `fba_alloy`，过去靠默认地址收数据 | 加 `GRAFANA_OTLP_ENABLE=true`，否则 API 启动会提示默认关闭 |
| 维护自己的全栈 Compose 副本 | 同样显式开启，或同步新版 `fba_server` 的 `GRAFANA_ALLOY_DEPLOYED=true` |
| `GRAFANA_METRICS_ENABLE=false` | 旧版生产会忽略它。现在它会关掉两项，仍要采集请设 `GRAFANA_OTLP_ENABLE=true`，还要抓取指标就删掉旧行 |
| `GRAFANA_METRICS_ENABLE=`、`GRAFANA_OTLP_ENABLE=` 或 `GRAFANA_ALLOY_DEPLOYED=` 留空 | 按未设置处理，可删掉空行 |
| `GRAFANA_METRICS_ENABLE=true`，只抓指标 | 旧开关仍会同时开启外发，另加 `GRAFANA_OTLP_ENABLE=false` |

只改挂载的 `.env.server` 内容时，重启 API 即可。如果在全栈 Compose 的 `environment` 中补了标记，请运行 `docker compose up -d fba_server` 重建服务容器。`docker compose restart` 不会更新容器的环境变量。

新开关优先于旧开关和接收端地址。关闭外发时，API 忽略传入的 `X-Request-ID`，生成 32 位 ID 并通过同名响应头返回，不再沿用上游 `traceparent`。未捕获异常产生的 500 响应没有该响应头，这类响应以响应体的 `trace_id` 为准。开启时按链路 ID 关联日志，在接收端核对一次新请求和下一批指标。详见[监控配置](/features/monitoring/#配置项)。

## 升级到 1.6.1

从 1.6.0 升级**没有数据库迁移，也不用改配置**，换镜像就行：`bash prod.sh pull`、`bash prod.sh up`，再用[上面的办法](#镜像部署升级)验收。

这一版只调整界面。页面留白、卡片间距和圆角统一了，相邻元素对齐了，长页面滚到底也保留底边距。卡片之间、查询区到表格的间距跟随「页面边距」设置，默认 8 px，最大 16 px。fork 里有自己页面的，合并后看一下版面并跑 `pnpm arch:check`：`Card` 默认内边距从 24 px 改为 16 px，检查脚本也多了页面外壳、间距和圆角规则。

退回 1.6.0：`pull` 和 `up` 两步都把 `TAG` 设为 `sha-1e2dfdaa80efce8f27f6f26c95bf2a6073cb2010`，不用降级数据库。已经更新的桌面端和 Android 客户端不会跟着退回。

## 升级到 1.6.0

从 1.5.0 升级有 **1 条数据库迁移**。先检查流程草稿，再升级服务端和 Web，最后更新客户端。项目文档已迁至 [docs-fra.qihanglabs.com](https://docs-fra.qihanglabs.com/)，请更新书签。

### 升级前准备

1. 限制写入，只允许指定管理员校正展示信息，暂停其他编辑、发布和办理。记下部署提交和数据库修订，备份数据库并确认可恢复，单独保存未发布草稿。旧版草稿和发布版共用展示信息，校正也会影响旧版发起入口。
2. 用有查询权限的账号调用 v1.5.0 的 `GET /api/v1/sys/workflow/definitions/{pk}`（`pk` 为定义 ID），对照已发布的表单、流程和历史单据核对名称 `name`、分组 `category`、图标 `icon`、说明 `description` 和排序 `sort`。
3. 旧版「审批 → 流程定义 → 基础信息」只能校正其中的名称、分组和说明。页面保存会一并提交表单和流程草稿，先确认它们是最新的。图标和排序只能通过旧版定义接口校正。若需只改展示字段，用有编辑权限的账号向同一路径发 `PUT`，**仅提交待改字段**，例如只恢复排序就传 `{"sort": 0}`。省略的字段保持原值，不要回传整份详情、`form` 或 `model`。
4. 无需改动就跳过写入。最后用同一 `GET` 逐项读回五个值，确认无误后停止全部写入再迁移。**无法确认就暂停升级。**

**提前规划客户端回退。** Android 1.6.0 的 `versionCode` 为 `1006000`，1.5.0 为 `1005000`，通常不能直接覆盖降级。若需卸载重装，先保存本地数据和配置，准备重新登录。Windows 和 Linux AppImage 默认检查、下载更新并在退出时安装。需要固定版本时，提前在客户端 `config.json` 设置 `"autoUpdate": false`，另行检查已下载的更新，避免手动触发更新。macOS 手动更新。

### 升级顺序

1. **镜像部署**按[镜像部署升级](#镜像部署升级)操作。执行 `bash prod.sh pull` 和 `bash prod.sh up` 时都将 `TAG` 设为 `sha-` 加上 v1.6.0 对应的完整提交号。`up` 先跑迁移。**自有代码**按 [fork 项目升级](#fork-项目升级)合并 `v1.6.0`，运行 `pnpm db:upgrade`，测试通过后再上线。
2. 确认数据库从 `bc000000dashboard` 升至 `dde46e32c235`。镜像部署用 `bash prod.sh status` 核对提交。检查 `/api/health/status` 返回 200 且 `version` 为 `1.6.0`，再刷新 Web，更新桌面端和 Android。
3. 在启用新流程前，先用新版 Web 核对发起、办理和退回。旧客户端可能无法展示新字段或提交自定义动作，避免用旧设计器保存新版定义。App 和微信小程序遇到需业务按钮的任务会提示转到新版 Web，端内办理由 [#573](https://github.com/yile2020/fastapi-react-admin/issues/573) 跟踪。混用版本和真机行为未逐端验证。

### 流程版本快照

迁移给 `wf_definition_version` 增加五项展示信息和 `return_policy`。旧版本按**迁移当时的定义值**统一回填，包括尚未发布的改名，保留可空字段的空值和排序 0。无法还原历次发布时的原名。原实例标题、表单和流程 JSON 快照不变，历史标题可能与回填名称不同。`schemaVersion` 仍为 1。

- **规则 1**适用于首次从 1.5.0 迁移过来的版本，包括在途单和升级后仍从这些版本发起的单。普通退回仍按当前表单路径和历史通过记录决定，汇合后可能退入走过的分支。停用后启用、无改动重发都不会切换规则。
- **规则 2**适用于 1.6.0 新生成的版本，单独改名再发布也会生成新版本。普通退回和业务按钮的退回目标限发起人或本轮实际走过、仍在当前路径上的严格前驱人工节点。汇合后不能退入分支内部。

### 入口、权限与验收

在「系统管理 → 角色管理 → 功能权限 → 审批 → 流程定义」核对授权。迁移不新增菜单或授权。默认角色菜单模式下，非超管须有启用的角色及其已启用的菜单和相应权限，写入和 POST 校验还需后台操作资格（`is_staff=true`）。按职责授予下列权限。

| 权限码 | 用途 |
|---|---|
| `workflow:definition:list` | 查询列表和详情（GET）、查看版本、校验草稿 |
| `workflow:definition:edit` | 保存草稿（PUT）、AI 生成 |
| `workflow:definition:add` | 新建 |
| `workflow:definition:publish` | 发布、启用和停用 |
| `workflow:definition:del` | 删除 |

- **审批 → 流程定义**（`/workflow/definition`）。打开[流程设计器](/features/approval-workflow/)，点连线上的「＋」添加节点，在抽屉中确认。浏览器内试跑不创建实例、待办或通知。
- **审批 → 审批中心**（`/workflow/inbox`）。登录后即可进入，无需流程定义权限。服务端逐单判断可见字段和操作。按角色分配的业务任务会复核有效角色成员和部门范围，管理员改派单独授权。用普通账号核对发起列表和表单。在隔离环境改名只保存草稿，确认发起人仍见已发布名称。发布后对照新旧单的名称和退回目标。
- **个人中心 → 布局 → 页面边距**（`/profile?section=layout`）。[页面边距](/features/workspace/)按账号保存在当前浏览器。可选 8、12、16 px 或自定义 4–24 px（步长 2 px）。「重置页面边距」单独恢复到 8 px。

### 回滚到 1.5.0

先停写、备份并核对当前修订。检查新版定义、业务按钮和在途任务，旧代码可能无法解释或继续办理。按[回滚到旧版本](#回滚到旧版本)停服，用 **1.6.0** 的迁移环境执行 `alembic downgrade bc000000dashboard`，成功后再换回 1.5.0 服务，按预案处理客户端，复核提交、健康状态和待办。

降级删除五项展示快照和退回规则列，保留版本、实例和原始 JSON，**不会把新流程转换为旧格式**。旧代码再次共用定义行的展示信息，无法执行新退回规则。恢复升级前的数据库备份会丢失备份后的写入。

**降级后再升级**会按当时的定义重新回填，已有版本的 `return_policy` 一律为 1。此后从这些版本新发的单用规则 1。在途实例若仍保留 `return_path`，退回目标仍受该路径和严格前驱限制。旧代码不会维护这条路径，重新开放办理前须逐单复核回退期间处理过的实例、当前节点和退回目标。

## 升级到 1.5.0

从 1.4.0 升级有 **1 条数据库迁移**。先备份数据库，记下当前镜像的提交号，再升级服务端。已有个人工作台会保留，已有角色不会自动获得管理默认布局的权限。

### 升级与验收

1. 镜像部署按[镜像部署升级](#镜像部署升级)执行。要锁定版本，把 `TAG` 设为 `sha-` 加上 v1.5.0 对应的完整提交号，执行 `bash prod.sh pull` 和 `bash prod.sh up` 时都要传入。后者会先跑迁移。自有代码按 [fork 项目升级](#fork-项目升级)合并 `v1.5.0`，运行 `pnpm db:upgrade`。
2. 确认迁移从 `bb000000mcpdirgrant` 到 `bc000000dashboard`，新增表 `sys_dashboard_default`。用 `bash prod.sh status` 核对部署提交，检查 `/api/health/status` 返回 200 且 `version` 为 `1.5.0`。
3. 再更新客户端。桌面端和 Android 安装包在构建时取标签版本。1.4.0 的工作台不会读取新发布的默认布局，1.5.0 的工作台需要新版服务端接口。旧客户端与新版服务端的混用范围见[兼容承诺](#兼容承诺)，未逐端实测所有组合。

### 工作台权限

在「系统管理 → 角色管理」选中后台管理账号所属的角色，在「功能权限 → 仪表盘」按需勾选下列按钮，保存后让用户刷新页面。

| 按钮 | 权限码 | 在「仪表盘 → 管理默认布局」中可做的事 |
|---|---|---|
| 编辑工作台默认布局 | `sys:dashboard:edit` | 编辑、保存和预览共享草稿 |
| 发布工作台默认布局 | `sys:dashboard:publish` | 预览并确认发布已保存的草稿 |

迁移只在雪花主键模式下向已有的 `Dashboard` 菜单补按钮。使用自增主键或改过菜单的项目，请先在「菜单管理」核对父菜单和按钮，按上表补齐缺项再授权。预览按当前账号的权限展示，发布不会授予卡片的数据权限。

**布局优先级**为有效个人布局、已发布的默认布局、内置布局。只保存草稿不影响用户。发布后，没有个人布局的人下次加载时跟随新版。已有个人布局的人保留排序、宽度、显隐（包括全部隐藏）和常用入口。在「仪表盘 → 自定义 → 恢复默认」确认后，只会清除本人的 `dashboard.layout`，此后跟随默认布局。详见[工作台与界面](/features/workspace/#发布默认布局)。

### 主题与组件沙箱

- 在「个人中心 → 主题 → 主题预设」选择「默认」或「海松」，两套都支持浅色和深色。切回「默认」会恢复自选主色和圆角，密度单独设置。
- 在「开发工具 → 组件沙箱」打开 `/sandbox/components?c=query-grid`，可用客户筛选和表格示例局部预览主题、查看依赖和复制源码。找不到入口时，在「参数配置」核对 `DEV_CONFIG_STATUS=1` 和 `DEV_SANDBOX_ENABLED=true`。

### 回滚到 1.4.0

**先保存还要用的草稿、发布布局和授权记录。** 按[回滚到旧版本](#回滚到旧版本)拉取新旧两版镜像并停服。第 3 步用 **1.5.0** 的 `migrate` 容器在 `/app/backend` 执行 `alembic downgrade bb000000mcpdirgrant`，成功后再启动 1.4.0 镜像，核对提交和健康状态，客户端也切回对应版本。

降级会删除整张 `sys_dashboard_default` 表，包括草稿和发布版。雪花主键模式下，名称和 ID 仍与种子一致的两个按钮及其角色授权也会删除。降级不改个人偏好，也不会找回用户已主动清除的布局。若改用升级前的备份恢复数据库，备份后的写入会丢失。

## 升级到 1.4.0

从 1.3.2 升级**没有数据库迁移，不用做任何事**：按[镜像部署升级](#镜像部署升级)做就行；fork 的按下面 [fork 项目升级](#fork-项目升级)合并 `v1.4.0`。从更早的版本升上来，先看[升级到 1.3.2](#升级到-132)、[升级到 1.3.1](#升级到-131) 和[升级到 1.3.0 及以后](#升级到-130-及以后)。

这一版登录页可以显示演示账号和「联系我们」链接，**默认都不显示**。新增四项可选配置，写在 `.env.server`（开发环境是 `backend/.env`）里：

| 配置 | 作用 |
|---|---|
| `DEMO_LOGIN_USERNAME` · `DEMO_LOGIN_PASSWORD` | 两个都填才显示演示账号。会原样发给没登录的访客，只填公开的演示账号 |
| `LOGIN_CONTACT_URL` | 「联系我们」指向的网址，只收 `http://` / `https://` 开头的，否则启动报错 |
| `LOGIN_CONTACT_URL_EN` | 选填，界面不是中文时用它 |

用法见[部署到服务器](/getting-started/deployment/#登录页提示)。

**验收**：`https://<你的域名>/api/health/status` 返回 200，`version` 是 `1.4.0`。

**回滚到 1.3.2**：两版之间没有迁移，换回旧镜像就行，见[镜像部署升级](#镜像部署升级)。

## 升级到 1.3.2

从 1.3.1 升级**没有数据库迁移，环境变量和配置都不用改**，按[镜像部署升级](#镜像部署升级)做就行；fork 的按下面 [fork 项目升级](#fork-项目升级)合并 `v1.3.2`。从更早的版本升上来，先看[升级到 1.3.1](#升级到-131) 和[升级到 1.3.0 及以后](#升级到-130-及以后)。

这一版把演示站换到了 [fra.qihanglabs.com](https://fra.qihanglabs.com/sign-in)，原来的地址会停用。自己部署、连自己系统的不受影响。连演示站的客户端：

| 客户端 | 要做什么 |
|---|---|
| 手机 App，用的是默认地址 | 装 1.3.2 的安装包，默认地址就是新的。不装的话，在登录页最下面的「服务器」里改成 `https://fra.qihanglabs.com`（已登录的在设置页的「服务器」里改） |
| 手机 App 或桌面端，自己填过演示站的旧地址 | 升级不会改你填过的地址，手动改成 `https://fra.qihanglabs.com`。桌面端在登录页点「更换服务器」；已经登录的，先完全退出应用再打开，在「暂时连不上服务器」那一页更换 |

客户端检查新版本走的是 GitHub Releases，不依赖演示站。

**验收**：`https://<你的域名>/api/health/status` 返回 200，`version` 是 `1.3.2`。

**回滚到 1.3.1**：两版之间没有迁移，换回旧镜像就行，见[镜像部署升级](#镜像部署升级)。

## 升级到 1.3.1

从 1.3.0 升级**没有数据库迁移，环境变量和配置都不用改**，按[镜像部署升级](#镜像部署升级)做就行；fork 的按下面 [fork 项目升级](#fork-项目升级)合并 `v1.3.1`。从更早的版本升上来，先看[升级到 1.3.0 及以后](#升级到-130-及以后)。

权限管理的规则收紧了，**超级管理员不受影响**。把下面这些权限码授给过其他人的，看一眼有什么变化：

| 谁受影响 | 有什么变化 |
|---|---|
| 有 `sys:role:*` 的非超级管理员 | 只能管理权限不超过自己的角色；不能把自己加进或移出角色，不能修改、停用、删除自己持有的角色；只能增减自己数据范围内的用户，不能动超级管理员的角色；自己受数据过滤限制的，不能新建或改出不过滤数据的角色 |
| 有 `sys:menu:add` / `sys:menu:edit` 的非超级管理员 | 不能改菜单的权限标识、状态和上级菜单，也不能新建带权限标识的菜单（包括所有按钮）。标题、图标、排序等照旧能改 |
| 有 `data:rule:*` / `data:scope:*` 的非超级管理员 | 不能新增、修改、删除数据规则和数据范围，只能查看 |

MCP 里改角色和改菜单的工具守同样的规则。需要继续做这些事的，请超级管理员来操作；经常要管某些角色的，请超级管理员把缺的菜单和数据范围授给对方。完整规则见[分级管理](/features/rbac/#分级管理)。

**不要靠给同一个人叠加角色来收窄数据**：多个角色的数据规则是合并计算的，要收窄就改他原来的角色，见[数据权限](/features/data-permissions/)。

**验收**：`https://<你的域名>/api/health/status` 返回 200，`version` 是 `1.3.1`。

**回滚到 1.3.0**：两版之间没有迁移，换回旧镜像就行，见[镜像部署升级](#镜像部署升级)。

## 升级到 1.3.0 及以后

1.3.0 起本系统**不再内置对话助手**，改为通过 MCP 把能力交给外部的 agent 中枢（见 [MCP 接入](/features/ai-assistant/)）。下面写的是从 1.2.0 升级要做的事，镜像部署和 fork 都适用；从更早的版本升上来，先看[升级到 1.1.1 及以后](#升级到-111-及以后)，以及跳过的每个版本的发版说明。

对话功能是整块下线，没有可以并存的新接口，所以对话相关的内部接口这次**没有过渡期**，是上面兼容承诺「内部接口」一行的例外；MCP 的接口和配置键照常新旧并存到 2.0。

### 必须先处理

这三件事不处理，升级后会有功能停用，或者服务起不来。先看你属于哪一种：

| 谁受影响 | 不改会怎样 | 怎么改 |
|---|---|---|
| 用了审批里的 AI（预审、帮填表单、一句话生成流程） | 这三个功能停用，提示「管理员还没有配置模型」 | 配好 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`，见第 1 条 |
| `.env` 里写过 `AI_*` 配置 | 删掉的键不再起作用，启动不报错；改名的键到 2.0 失效 | 对照第 2 条的两张表改 |
| 自己写的或第三方的插件引用了对话代码 | 启动加载插件时 `ImportError`，**后端起不来** | 按第 3 条换导入路径 |

**1. 审批的 AI 功能改从 `.env` 读模型。** 原来用的是「模型密钥管理」里的默认模型，1.3.0 起只读下面三项，**没有任何回落**：

```bash
LLM_BASE_URL='https://api.deepseek.com/v1'
LLM_API_KEY='<API Key>'
LLM_MODEL='deepseek-chat'
```

写进 `.env.server`（fork 的开发环境写进 `apps/api/backend/.env`），api 和 worker 挂的是同一份文件。地址是 OpenAI 兼容接口、带 `/v1`，也可以直接指向 agent 中枢的模型网关。原来配的值不会自动迁过来，而且那张表会被删掉：**升级前先抄下地址和模型名**；API Key 在界面上只显示掩码，要到模型服务商的控制台重新取一份。没用审批 AI 的可以不配，其余功能不受影响。

可选的 `LLM_TIMEOUT`（**单次**请求超时，默认 120 秒）和 `LLM_MAX_RETRIES`（还没吐出内容之前的重试次数，默认 1）：这三个功能外面那层等待按「(重试次数 + 1) × 单次超时」推出来，另受各自的硬顶约束：填单 290 秒、一句话生成每轮 145 秒（两轮落在 nginx 的 300 秒里）、预审 240 秒（预审任务一共 300 秒）。配得超过硬顶的部分等不到。`LLM_VERIFY_SSL`（默认 `True`）和 `LLM_USE_PROXY`（默认 `False`）一般不用动。

**2. 配置键有删有改。** 下面这些键**直接删了**，没有新键，留在 `.env` 里不报错也不起作用：

| 删掉的键 | 原来管什么 |
|---|---|
| `AI_AGENT_ENGINE` · `AI_MAX_TOOL_ROUNDS` · `AI_CHAT_RATE_PER_MINUTE` | 网页对话的引擎、工具轮数、限流 |
| `AI_ENCRYPT_SECRET_KEY` | 模型密钥的落库加密。**回滚到 1.2.0 时还要用**，确认不回滚之前别丢 |
| `AI_CONFIRM_MUTATING_TOOLS` | 网页对话里写操作要不要确认。MCP 发起的写操作一直都要本人确认，不受它影响 |
| `AI_EXTERNAL_HTTP_TIMEOUT` · `AI_EXTERNAL_HTTP_USE_PROXY` | 天气工具的外部请求（天气工具已删） |

MCP 相关的键从 `AI_*` 改成 `MCP_*`。没设新键时旧键照样生效，启动日志里会有一条告警指出用到了哪些旧键；建议趁这次升级改掉：

| 旧键（2.0 删） | 新键 |
|---|---|
| `AI_MCP_ENABLED` | `MCP_ENABLED` |
| `AI_MCP_RATE_PER_MINUTE` | `MCP_RATE_PER_MINUTE` |
| `AI_TOOL_DOMAINS` | `MCP_TOOL_DOMAINS`（去掉了 `weather` 域） |
| `AI_WEB_BASE_URL` | `MCP_WEB_BASE_URL` |
| `AI_CONFIRM_TOKEN_EXPIRE_SECONDS` | `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` |
| `AI_CONFIRM_REDIS_PREFIX` | `MCP_CONFIRM_REDIS_PREFIX` |

**3. 插件引用的对话代码删了，没有兼容别名。** 在插件目录里搜 `backend.plugin.ai`，对照这张表改：

| 导入 | 1.3.0 |
|---|---|
| `backend.plugin.ai.llm` | 删了。业务里调模型改用 `backend.common.llm`，配置见第 1 条 |
| `backend.plugin.ai.model` 的 `AiConversation` / `AiMessage` / `AiProvider` | 删了，表也删了 |
| `backend.plugin.ai.model` 的 `AiMcpClient` | 删了，凭据并进了开放应用（`backend.plugin.open.model` 的 `OpenApp`，`mcp_*` 列） |
| `backend.plugin.ai.enums` 的 `MessageRole` / `ProviderType`、`backend.plugin.ai.core.ports` 的 `AgentRuntimePort` | 删了 |
| `backend.plugin.ai.core` 里的工具注册（`ai_tool`）、dispatcher、`RunContext` 等，以及 `AiToolInvocation` | 照旧能用，2.0 删；新代码从 `backend.plugin.mcp` 导入 |

### 对话功能下线

「AI 助手 → 对话助手」整页对话、顶栏的侧滑抽屉和「模型密钥管理」页删掉了，接口 `/api/v1/ai/chat/stream`、`/api/v1/ai/conversations`、`/api/v1/ai/providers` 一并删除。迁移会删掉 `ai_conversation`、`ai_message`、`ai_provider` 三张表和对应的菜单、权限码：**库里的对话记录和模型密钥升级后就没了**，要留的话升级前自己导出。降级不会把它们找回来，要恢复只能用升级前的备份。

### MCP 菜单与凭据

- **凭据并进了「能力开放 → 应用管理」。** 一个外部系统只登记一次：同一个应用上分别开通**开放接口**（AK/SK 签名）和 **MCP**（令牌代表用户），各自启停。迁移把每一份没删除的 MCP 凭据变成一个只开了 MCP 的应用：**令牌不变、照样能用**，凭据标识（审计里的 `mcp:<标识>`）、可代表的用户、写权限、工具白名单、限流都原样搬过去
- **应用的停用、过期、删除对 MCP 一起生效**；IP 白名单只管开放接口
- **菜单**：「MCP 凭据」页没了，开通 / 修改 / 撤销在「应用管理」每一行的「MCP」里；「调用日志」在顶层的「MCP 接入」下。旧地址 `/ai/mcp-client`、`/mcp/client` 跳到 `/open/app`，`/ai/tool-log` 跳到 `/mcp/tool-log`
- **权限不用手动补**：`ai:mcp:*` 改成 `mcp:client:*`，`ai:log:list` 改成 `mcp:log:list`，角色授权跟着走；原来有「MCP 凭据」页的角色自动补上「应用管理」（只管得了只开了 MCP 的应用，动开放接口照样要 `open:app:*`）
- **地址**：网关 `/api/v1/ai/mcp` 改成 `/api/v1/mcp`，管理接口 `/api/v1/ai/...` 改成 `/api/v1/mcp/...`，旧路径并存到 2.0。新代码管理应用上的 MCP 用 `/api/v1/open-apps/{id}/mcp`
- **写操作确认不再要权限码**：打开确认链接只要登录，而且只有被代表的那个人本人能打开；执行时照样按他的权限重新判

对接 MCP 的外部系统还要看一下这三处工具变化：

- `user_list` 的 `dept_id` 改收**字符串**（雪花 ID 超出 JS 安全整数，当数字传会变成别的部门）。老调用方照旧传数字也收，但经 JS 写的中枢传数字时值已经变了
- `dept_list` 每个节点只返回 `id`、`code`、`name`、`parent_id`、`leader_id`、`leader_name`、`status`、`sort`、`children`；`menu_list` 只返回 `id`、`title`、`name`、`type`、`path`、`perms`、`status`、`parent_id`、`children`
- `weather_query` 工具删了

### 桌面端与手机

**先升服务端，再升客户端。** 桌面端把前端打进了安装包，新旧混用时：

| 组合 | 表现 |
|---|---|
| 1.2 及以前的桌面端连 1.3.0 服务端 | 登录和其余页面照常；顶栏的 AI 抽屉还在，但发不出消息；侧边栏少了「MCP 凭据」「调用日志」 |
| 1.3.0 桌面端连 1.2.0 服务端 | **不支持**：应用管理、调用日志、清理消息等要用的接口旧服务端没有 |

Windows / Linux 的 1.2.0 桌面端会**自己**检查更新，新版发布后几个小时内就会下载、下次退出时装上。服务端暂时不升的，先在客户机的 `config.json` 里写 `"autoUpdate": false`。

手机 App 从 1.3.0 起第一次提供 Android 安装包。Release 里的安装包默认连演示站，自己部署的要在登录页把服务器地址改成自己的，而且必须是 `https://`，见[桌面端与移动端](/features/clients/)。以前自己构建的 App 没有调用这次删掉的接口。

### 其他变化

- **文件统计**：`GET /api/v1/sys/files/statistics` 要有 `sys:file:list` 权限。文件管理页不受影响；直接调这个接口的账号没有这个权限会收到 403
- **数据规则**：编辑规则用的几个元数据接口要有 `data:rule:list`，菜单里有数据规则页的角色本来就有
- **密码**：生产环境新设的密码最短 8 位（参数配置里填得更小也按 8 算），UTF-8 超过 72 字节会被拒绝，不能和当前密码相同。已有的密码照常登录
- **端口写法**：`.env` 里 `FBA_WEB_PORT=127.0.0.1:8080` 这种把地址写进端口的旧写法照样能用，`prod.sh` 会提示改成 `FBA_WEB_BIND=127.0.0.1` 加 `FBA_WEB_PORT=8080` 两行；下个次版本不再支持
- **镜像名**：旧名字 `fba-api` / `fba-web` 不再更新。1.1.x 起就用 `fra-*` 的不受影响；compose 里还是旧名字的，`prod.sh` 会拦下来让你先 `sync`
- **没有新增容器，默认端口不变**

下面这些是新增的可选功能，不配就和以前一样：

| 功能 | 配置 |
|---|---|
| 通行密钥登录 | `PASSKEY_RP_ID` 和 `PASSKEY_ORIGINS` **两项一起配**；生产环境只配一项，或者不是 https 域名，后端会拒绝启动 |
| 企业账号（OIDC）登录 | `OAUTH2_OIDC_ISSUER`、`OAUTH2_OIDC_CLIENT_ID`、`OAUTH2_OIDC_CLIENT_SECRET`，以及 `OAUTH2_OIDC_REDIRECT_URI`（默认是本地地址，生产要改成自己的） |
| MCP 委托 JWT | `MCP_DELEGATION_ISSUERS`、`MCP_DELEGATION_AUDIENCE`、`MCP_DELEGATION_MAX_TTL_SECONDS`。`sub` 按本系统的用户名对应，**启用前把两边账号人工对一遍**：同名不同人会代表错人，这边察觉不到，见[两种凭据](/features/ai-assistant/#两种凭据) |
| 外部审核引擎 | `WORKFLOW_AI_REVIEW_ENGINE`（默认 `llm`，用本系统配的模型） |

### 数据库迁移

一共 7 条，`bash prod.sh up` 自动按顺序跑，三种数据库用的是同一份：

| 迁移 | 做什么 | 降级 |
|---|---|---|
| `aw000000m2mparentidx` | 给四张关联表（用户角色、角色菜单、角色数据范围、数据规则）各加一个索引 | 干净还原 |
| `av000000userpasskey` | 新建通行密钥表 | 删表，已添加的通行密钥丢失 |
| `ax000000mcpmenu` | 权限码改名、菜单挪位；调用审计的会话列改成可空，并更新已有的行 | 还原 |
| `ay000000mcppaths` | 改两个菜单地址 | 还原 |
| `az000000dropaichat` | **删数据**：删对话的三张表、菜单和授权 | 只建回空表和菜单，数据和角色授权不恢复 |
| `ba000000mcpintoopen` | **搬数据**：MCP 凭据搬进开放应用，删 `ai_mcp_client` 表 | 凭据搬回 |
| `bb000000mcpdirgrant` | 给有「调用日志」等下级页面的角色补上「MCP 接入」目录 | 不做事 |

建索引和改表时会短暂挡住对应表的写入，调用审计很多的库在 `ax000000mcpmenu` 上会慢一些，挑业务空闲时升级。有 MCP 凭据、又把「能力开放」插件卸掉了的库，`ba000000mcpintoopen` 会直接报错停下，装回插件再跑。

升级路径实测过：2026-12-24 在 PostgreSQL 和 SQL Server 2019（都是雪花主键）上，用 v1.2.0 建的库升到这一版，7 条迁移全部通过、和模型的结构差异为 0，原有的 MCP 令牌照常能用。MySQL 没有做过从 1.2.0 升级的实测，建议先在测试库上升一遍。

### 升级步骤

镜像部署，在服务器上和 `docker-compose.prod.yml` 同一层执行：

```bash
# 1. 备份数据库，另存一份 .env.server；记下 status 显示的旧提交，回滚要用
bash prod.sh status
# 2. 更新部署脚本和 compose
curl -fsSL https://raw.githubusercontent.com/yile2020/fastapi-react-admin/main/deploy/prod.sh -o prod.sh
bash prod.sh sync
# 3. 按上面「必须先处理」改 .env.server
# 4. 拉镜像、跑迁移、启动
bash prod.sh pull
bash prod.sh up
```

**验收**：`https://<你的域名>/api/health/status` 返回 200，`version` 是 `1.3.0`；登录后「MCP 接入」「能力开放 → 应用管理」打得开；用审批 AI 的，发起一条带 AI 预审的审批看一眼。fork 的按下面 [fork 项目升级](#fork-项目升级)合并 `v1.3.0`。

### 回滚到 1.2.0

按上面[回滚到旧版本](#回滚到旧版本)做，1.2.0 的迁移 head 是 `au000000aiproxydefault`，换回旧镜像时把升级前的 `.env.server` 一起换回来。

:::danger
**要完整回到升级前的样子，只能恢复数据库备份。** 只降级的话 1.2.0 能启动、能登录，MCP 令牌也能用（实测），但对话记录、模型密钥和角色对「AI 助手」各页的授权都不会回来，要重新配；升级后添加的通行密钥也会丢。
:::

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

- 桌面端：从 [Releases](https://github.com/yile2020/fastapi-react-admin/releases) 下载新安装包覆盖安装。1.2.0 起 Windows / Linux 版会定时检查更新、下次退出时装上，macOS 版要手动下载，见[桌面端与移动端](/features/clients/)
- 移动端：1.3.0 起从 Releases 下载 Android 安装包覆盖安装，App 里也能检查更新；自己构建分发的，重新构建一次

旧版客户端会拿旧前端调新后端，所以内部接口的删改会保留一个次版本的过渡期（见上面的兼容约定）。

## 升级前检查清单

- [ ] 读过目标版本（以及跳过的每个版本）发版说明里的「升级」一节
- [ ] 备份了数据库
- [ ] 确认这一版有没有迁移、要不要改配置；从 1.1.0 升级的，先看上面[那一段](#升级到-111-及以后)；升到 1.3.0 的，先导出要留的 AI 对话记录、抄下模型地址和模型名、查一遍自己的插件（见[那一段](#升级到-130-及以后)）
- [ ] 测试环境先升一遍，跑过冒烟测试（登录、几个核心页面、一条审批）
- [ ] 准备好回滚用的镜像标签（`sha-<旧提交>`）
- [ ] 生产升级后检查 `/api/health/status` 返回 200
