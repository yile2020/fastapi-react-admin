---
title: 部署到服务器
description: 用 CI 推到 GHCR 的镜像 + Docker Compose 部署：服务器上只放三份文件，先迁移再启动，一个健康检查地址，按提交号回滚。
sidebar:
  order: 2
---

生产环境跑的是 CI 构建好的 Docker 镜像：`main` 每次全绿后，CI 把镜像推到 GitHub Container Registry（GHCR）。服务器上只需要 Docker 和三份文件：`docker-compose.prod.yml`、`prod.sh` 脚本、填好配置的 `.env.server`。`prod.sh up` 会先跑 Alembic 迁移，成功了才启动服务。

## 服务组成

`docker-compose.prod.yml` 启动 API、两个 Celery worker（`worker` 跑心跳、通知投递这类短任务，`worker-long` 跑导出、AI 预审、日志清理这类长任务）、单独的 Celery beat（调度器）和 web 容器（nginx 托管前端产物并反代 API）。数据库和 Redis 用你自己的，在 `.env.server` 里指过去。

:::caution
开发环境的 worker 内嵌了 beat（`celery worker -B`）。生产不能这么跑：多副本时每个副本都会起一个 beat，同一条定时任务会被触发 N 次。生产只跑一个 beat 容器。
:::

## 首次安装

不需要 clone 仓库：

```bash
mkdir -p /srv/fastapi-react-admin && cd $_
base=https://raw.githubusercontent.com/yile2020/fastapi-react-admin/main
curl -fsSLO $base/docker-compose.prod.yml
curl -fsSL  $base/deploy/prod.sh -o prod.sh
curl -fsSL  $base/apps/api/deploy/backend/docker-compose/.env.server.example -o .env.server

# 填掉所有 CHANGE_ME，再把文件交给容器里的用户（uid 1000）
vi .env.server
chown 1000:1000 .env.server && chmod 600 .env.server

# 本机的差异只写在这里，compose 文件保持和仓库逐字节一致
cat > .env <<'EOF'
FBA_ENV_FILE=./.env.server
FBA_WEB_BIND=127.0.0.1
FBA_WEB_PORT=8080
FBA_PULL_MIRROR=ghcr.nju.edu.cn
EOF

bash prod.sh pull

# 新库只做一次：建表 + 灌初始数据 + 设 admin 密码（不设这个变量会在终端里问）
FBA_INIT_ADMIN_PASSWORD='<强口令>' bash prod.sh init

bash prod.sh up
```

`FBA_PULL_MIRROR` 是给国内服务器用的 GHCR 镜像加速，能直连 ghcr.io 就去掉这一行。

`FBA_WEB_BIND=127.0.0.1` 让 web 端口只在本机可达，由同一台机器上的反代（nginx、Caddy、宝塔）对外；前面没有反代、要直接对外时去掉这一行（不设时 IPv4 / IPv6 的全部地址都监听）。以前把地址写进 `FBA_WEB_PORT`（比如 `127.0.0.1:8080`）的写法还能用，`prod.sh` 会提示改成两行，下个小版本起不再支持。

`prod.sh init` 只在空库上执行：库里已经有表时它直接拒绝，不会删除任何东西。漏了这一步时，`prod.sh up` 里的迁移会停下来并提示先跑它 —— 迁移只负责在已有结构上做增量，不能从空库建出整套表。

配置文件不存在、对组或其他用户可读、或者还残留 `CHANGE_ME` 时，`prod.sh` 会拒绝启动。TLS 交给前面的负载均衡、Caddy 或宝塔反代，这套编排只出一个明文 HTTP 端口。

如果连的是已有数据库，第一次部署前先备份。

## 上线前检查清单

- [ ] `.env.server` 里的 `CHANGE_ME` 全部换掉。`ENVIRONMENT='prod'` 时后端会逐项校验长度和随机性，弱值直接拒绝启动
- [ ] `TOKEN_SECRET_KEY` 用 `python -c "import secrets;print(secrets.token_urlsafe(32))"` 新生成，不要从别的环境复制
- [ ] `CORS_ALLOWED_ORIGINS` 写成你真实的访问地址；前面有 nginx 或负载均衡时配好 `TRUSTED_PROXIES`，否则限流和 IP 白名单看到的都是代理的地址
- [ ] 在界面上配 SMTP 授权码等参数密钥的，配好 `CONFIG_ENCRYPT_SECRET_KEY`（`python -c "import secrets;print(secrets.token_hex(32))"` 生成并备份）—— 没配时保存会报错；**从 1.1.0 升级、库里已有这类值时没配它，迁移会中止**，见[从 1.1.0 升级](/reference/upgrade/#升级到-111-及以后)
- [ ] 用到对象存储、群机器人、开放平台的，配好各自的加密密钥（`STORAGE_ENCRYPT_SECRET_KEY`、`NOTIFICATION_ENCRYPT_SECRET_KEY`、`OPEN_SECRET_KEY`）—— 没配时保存相应配置会直接报错，不会存明文
- [ ] 用到审批的 AI 预审 / 填单 / 设计器生成的，配好 `LLM_BASE_URL`（带 `/v1`）、`LLM_API_KEY`、`LLM_MODEL` —— 没配时这几个功能会提示「管理员还没有配置模型」
- [ ] 数据库连接数够用：每个进程最多占 `DATABASE_POOL_SIZE + DATABASE_POOL_MAX_OVERFLOW`（默认 10 + 20）个连接，api 的 worker 数和 celery worker 进程数加起来乘上它，不能超过数据库的 `max_connections`，否则高峰期请求报 `too many clients` 失败。加 worker 前先算一下，不够就调小这两个值或调大数据库上限
- [ ] 配好 `DATA_CHANGE_CHAIN_KEY`（`python -c "import os;print(os.urandom(32).hex())"`），并和数据库分开保管。数据变更记录的签名链靠它防篡改，留空时谁都能重算签名；**设了就别换**
- [ ] `NOTIFICATION_WEB_BASE_URL` 改成真实地址，否则邮件和群消息里的链接指向 `localhost:8888`
- [ ] 管理员密码是初始化时新设的强口令，没有沿用演示站的 `123456`
- [ ] 第一次部署到已有数据库前做了备份；设好定时备份
- [ ] TLS 由前面的反代或负载均衡提供，HTTP 会跳转到 HTTPS
- [ ] 反代和这套编排在同一台机器上时，`.env` 里写了 `FBA_WEB_BIND=127.0.0.1`：web 的明文端口只给本机的反代用，不直接暴露在外网
- [ ] 外部监控探的是 `/api/health/status`，不是 `/healthz`
- [ ] 日志留存符合你们的合规要求。登录日志、操作日志默认保留 180 天，因为《网络安全法》要求网络日志留存不少于六个月。要改天数，去「定时任务 → 任务调度 → 清理历史日志」改 `days` 参数；数据变更记录的保留天数在「参数配置 → 日志」里单独设。操作日志一条平均约 2 KB，每天记 1 万条的话，180 天大约 4 GB，按这个量预留磁盘
- [ ] 记下当前镜像标签（`sha-<提交>`），出问题时知道回滚到哪

## 登录页提示

演示账号和「联系我们」链接默认都不显示。要显示的话在 `.env.server` 里加，然后 `bash prod.sh up` 让 api 容器重建：

```bash
# 两个都填才显示。会原样发给没登录的访客，只填公开的演示账号
DEMO_LOGIN_USERNAME='demo'
DEMO_LOGIN_PASSWORD='<演示账号的密码>'
# 只收 http(s)；_EN 选填，界面不是中文时用它
LOGIN_CONTACT_URL='https://example.com/contact'
LOGIN_CONTACT_URL_EN='https://example.com/en/contact'
```

这几项只从环境变量 / `.env` 读，「参数配置」里改不了。账号要先在系统里建好，这里只负责显示。

## 更新与回滚

```bash
bash prod.sh status   # 服务器上跑的是哪个提交，落后 main 多少
bash prod.sh pull
bash prod.sh up
```

CI 推了新镜像**不会**自动更新服务器，部署是人明确决定的一步。跨版本升级前先看目标版本的升级须知，从 1.1.0 升级要先配好 `CONFIG_ENCRYPT_SECRET_KEY`，见[版本升级](/reference/upgrade/#升级到-111-及以后)。每个镜像除了 `latest` 还带 `sha-<短 SHA>` 和 `sha-<完整 SHA>` 两种标签，回滚就是拉旧标签，不用等重新构建：

```bash
TAG=sha-abc1234 bash prod.sh pull
TAG=sha-abc1234 bash prod.sh up
```

⚠️ 这样直接换镜像只适用于新旧两版之间**没有数据库迁移**的情况。带迁移的版本要先用新镜像降级数据库，否则旧镜像的 migrate 失败、整站停掉，步骤见[怎么回滚到旧版本？](/reference/upgrade/#回滚到旧版本)。

## 外部监控

只探一个：`https://<你的域名>/api/health/status`。它列出 API、数据库、Redis、调度器（beat）、worker 和长任务 worker（`worker_long`）的状态，全部正常返回 **200**，任何一项异常返回 **503**。

```json
{"status":"ok","services":{"api":{"status":"ok"},"database":{"status":"ok"},"redis":{"status":"ok"},"scheduler":{"status":"ok","last_seen_seconds":12},"worker":{"status":"ok","last_seen_seconds":31},"worker_long":{"status":"ok","last_seen_seconds":14}},"heartbeat_max_age_seconds":180}
```

:::caution
从 v1.1.3 及更早升级时要多起一个 `worker-long` 容器（`bash prod.sh sync` 换上新的 compose 就有）。没有它，导出、AI 预审、日志清理会一直排在队列里不执行，`worker_long` 那一项报 `missing`。
:::

:::caution
不要拿 `/healthz` 做外部监控。它是 nginx 自己返回的 `200`，API 和数据库全挂了照样是绿的。同理，经域名访问一个不存在的路径会落到前端的 history fallback，返回 `200` 加 `index.html`——判断时要看响应内容，不能只看状态码。
:::

### 集中采集

普通生产 Compose 不带 Alloy，API 默认不外发。要收日志、链路和指标，在 `.env.server` 加入以下配置，换成 API 可达的 OTLP/gRPC 地址并重启 API。自带 Alloy 的全栈示例沿用 `fba_alloy:4317`。

```dotenv
GRAFANA_OTLP_ENABLE=true
GRAFANA_OTLP_GRPC_ENDPOINT=collector:4317
```

只需本地日志和指标时设 `GRAFANA_OTLP_ENABLE=false`。健康检查不验证采集端，升级时请先看[旧开关兼容规则](/reference/upgrade/#otlp-外发)。

## 自行构建镜像

可以，用于服务器访问不了 GHCR 的情况，这时整个仓库要在那台机器上：

```bash
pnpm deploy:prod:build
pnpm deploy:prod
```

`pull` 和本地构建二选一，不要混用，否则 `up` 跑的是哪次的镜像，取决于最后碰过本地镜像缓存的是哪条命令。

## 延伸阅读

- [`deploy/README.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/deploy/README.md)——所有命令。
- [`deploy/AGENTS.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/deploy/AGENTS.md)——这些规矩背后踩过的坑，以及为什么刻意不做自动部署。
- [桌面端与移动端](/features/clients/)——安装包由单独的发版流程构建。
