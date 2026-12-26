# 演示站的布局与更新

https://fra.qihanglabs.com ，部署目录 `/srv/fra-demo`：

```
app/       生产部署那三份文件（docker-compose.prod.yml · .env · .env.server）加 prod.sh
infra/     单独一份 compose：PostgreSQL、Redis、Caddy；docs/ 是文档站的静态文件
bin/       备份、恢复、重置演示数据、更新文档站、换域名的脚本（不在本仓库）
backups/   每天一份数据库和上传文件；baseline/ 是重置演示数据用的基线
```

- **入口**：Caddy（`network_mode: host`）终结 HTTPS，反代到 `127.0.0.1:8080` 的 web 容器
  （`app/.env` 里 `FBA_WEB_BIND=127.0.0.1`、`FBA_WEB_PORT=8080`）
- **数据和应用分两份 compose**：应用 `down` 碰不到数据库和 Redis。PostgreSQL、Redis 的端口只绑
  Docker 网桥地址（Docker 发布的端口会绕过 ufw，不能不带地址）
- **发新版**：先跑 `bin/backup.sh`，再改 `app/.env` 的 `TAG`，然后 `bash app/prod.sh pull`、`bash app/prod.sh up`
- **换域名**：解析先指到这台机器（否则证书申请不下来），再跑 `bin/95-domain.sh <域名>`。它同时改 Caddy 的站点地址和
  `CORS_ALLOWED_ORIGINS`；后者要保留 `app://local`，漏了桌面端的请求全部被拦
- **文档站**不跟着应用发版，单独跑 `bin/30-docs.sh`，见 [`apps/docs` 分册](../apps/docs/AGENTS.md)
- **登录页的演示账号和「联系我们」**：`app/.env.server` 里的 `DEMO_LOGIN_USERNAME` · `DEMO_LOGIN_PASSWORD` ·
  `LOGIN_CONTACT_URL` · `LOGIN_CONTACT_URL_EN`（说明见模板 `.env.server.example`），改完 `bash app/prod.sh up`。
  账号要和基线数据里的那个一致 —— 改了基线里的密码而这里没跟着改，访客点「填入」会登不进去
