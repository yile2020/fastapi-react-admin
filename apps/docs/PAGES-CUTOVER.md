# 文档站域名切换

适用仓库为 `yile2020/fastapi-react-admin`，仓库 ID 为 `1342236826`。Issue #572 开发基线为
`a313443da5bd2922dcbad7e95943701a9c5ed953`。基线 Pages 部署 ID 为 `8876351226`，
[CI #52069406864](https://github.com/yile2020/fastapi-react-admin/actions/runs/52069406864)。

## 切换前的站点

| 入口 | 2026-12-27 只读核对 |
| --- | --- |
| 旧 Pages | `https://yile2020.github.io/fastapi-react-admin/`，中英文首页、快速开始、E2E 报告和部署包均返回 200 |
| Pages 配置 | Source 为 GitHub Actions，`cname` 为空，`https_enforced` 为 `true` |
| 新域名 | `docs-fra.qihanglabs.com` 的 CNAME 查询返回 NXDOMAIN，TXT 所有权验证已完成，[见 Issue 记录](https://github.com/yile2020/fastapi-react-admin/issues/572#issuecomment-8116693401) |
| 演示站 | `https://fra.qihanglabs.com/sign-in` 和 `/docs/` 均返回 200 |

默认构建继续使用旧 Pages 路径。开启仓库 Actions 变量 `DOCS_PAGES_CUSTOM_DOMAIN=true` 后，
Pages 构建才使用独立域名和根路径。部署前还会核对 Pages API 返回的绑定域名，独立域模式要求启用 Enforce HTTPS。
`/docs/` 的独立构建和 E2E 报告一起保存在同一 Pages artifact 中，服务器可继续单独更新静态包。

## 独立复验

在新工作区检出待评审提交，使用 Node 22.23.4 或更高版本，分别构建和预览三种产物。
同一个工作区每次构建会覆盖 `apps/docs/dist`，按表逐个执行。

```sh
pnpm install --frozen-lockfile --filter @admin/docs

DOCS_SITE=https://docs-fra.qihanglabs.com DOCS_BASE=/ pnpm --filter @admin/docs build
DOCS_SITE=https://docs-fra.qihanglabs.com DOCS_BASE=/ pnpm --filter @admin/docs preview --host 127.0.0.1

env -u DOCS_SITE -u DOCS_BASE pnpm --filter @admin/docs build
env -u DOCS_SITE -u DOCS_BASE pnpm --filter @admin/docs preview --host 127.0.0.1

DOCS_SITE=https://fra.qihanglabs.com DOCS_BASE=/docs pnpm --filter @admin/docs build
DOCS_SITE=https://fra.qihanglabs.com DOCS_BASE=/docs pnpm --filter @admin/docs preview --host 127.0.0.1
```

- 按预览地址加上当前 base，访问中英文首页和 `features/databases/`，刷新深层页面并切换语言。
  搜索「数据库」和「database」，打开对应页面。检查图像、CSS、脚本、Pagefind 请求和浏览器错误。
- 检查每页的 canonical、zh-CN / en / x-default、分享卡片，以及 sitemap 和中英文 `llms.txt` 中的
  地址与当前 hostname/base 一致。根路径构建的资源地址应在 `/_astro/`、`/pagefind/` 等根目录下。
  中英文首页的演示按钮应指向 `https://fra.qihanglabs.com/sign-in`。
- 本地单独构建时，Pages 的 E2E 报告和 `docs-site.tar.gz` 还未拼入，按 CI 的步骤组装后再验证
  `/e2e/`、`/docs-site.tar.gz`。根路径产物可运行
  `node apps/docs/scripts/add-pages-legacy-paths.mjs` 检查别名，再打开
  `/fastapi-react-admin/en/features/databases/?check=1#_top`，应落到
  `/en/features/databases/?check=1#_top`。中文版同理。

## 开发验证记录

- Node 24.24.0、pnpm 11.21.0。三种 `pnpm --filter @admin/docs build` 均通过，每种检查 65 个 HTML、
  5,858 条站内链接、854 条源码链接，0 断链。字阶检查 0 越界，64 页共 1,080 条标题通过。
- 用 ego lite 预览三套静态产物。各模式的中英文首页、数据库支持深页、刷新、语言切换及中英文 Pagefind
  搜索结果均通过。抽查页面图像、CSS、脚本加载，最终轮服务日志无 4xx/5xx。每种模式另检查 64 个页面的
  canonical、语言替代链接、分享图、sitemap 与演示地址，以及中英索引合计 62 条 Markdown 地址。
- `/docs/` 首轮把同域的绝对 `/sign-in` 认作文档路径，误报 64 页。检查器现按当前挂载点识别同域绝对链接。
  用临时页面加入不存在的绝对文档地址、缺少 base 的根相对链接和无效锚点，三项依然触发失败，
  同页真实的演示链接通过。演示按钮的地址经三种构建逐页核对。
- 本地按 CI 组装自托管 tar 包和无报告说明页，用 ego lite 验证旧前缀的中英文首页、深链和 E2E 入口。
  深链保留查询参数和锚点，旧前缀下载包与根路径下载包内容相同。真实 Playwright 报告随 Actions 发布核对。
- 以 Pages API 的当前只读结果运行部署检查，旧模式通过，独立域模式正确拒绝部署。
  `pnpm ctx:check` 为 0 错误，报告 `CLAUDE.md` 和 `scripts/AGENTS.md` 的既有篇幅警告。

## 切换窗口

需要仓库管理员设置 Pages、`yile2020` 账户所有者验证域名、DNS 管理员写入验证 TXT 及新子域 CNAME，
以及能编辑 GitHub Actions 仓库变量、触发 `main` CI 和批准 `github-pages` 环境部署的人员。
若 Caddy 下载脚本需要改下载地址，另需演示服务器文档部署权限，可在公网验收后单独办理。

1. 完成独立复验后，记录当时成功的 Pages 部署 SHA、Actions run、artifact 和 DNS/Pages/变量原值。
   确认可重新运行 `main` 的 CI，安排能覆盖 DNS、证书及 CI 的维护窗口。变量保持未设置，合并后可先确认旧站照常服务。
2. 核对 `yile2020` 的 Pages 已显示域名 Verified，保留已发布的验证 TXT。
   在本仓库 Settings → Pages 保存 `docs-fra.qihanglabs.com`，保留 GitHub Actions 发布源，
   DNS 管理员再将 `docs-fra.qihanglabs.com` 的 CNAME 指向 `yile2020.github.io.`。
   Actions 发布时 Pages 设置控制绑定。参见 [验证域名](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages)
   和 [配置子域](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)。
3. 在权威 DNS 和公共解析器确认 CNAME。核对 Pages 的 DNS 检查、证书主机名及有效期，启用 Enforce HTTPS，
   验证 HTTPS 握手成功。绑定、DNS 和 artifact 部署分开生效，窗口内旧站可能先被 GitHub 转到新域，
   而旧 artifact 仍按旧前缀生成资源。如果 DNS、证书或 CI 超出窗口，按回退步骤恢复旧入口。
4. 设 `DOCS_PAGES_CUSTOM_DOMAIN=true`，新触发 `main` 的 CI，检查成功的 Pages 部署 SHA 和环境地址。
   用浏览器检查新站 `/`、`/en/`、中英文深链、刷新、语言切换、搜索、资源，以及 HTTP 跳 HTTPS。
   从旧域的中英文首页和相同深链进入，记录每一跳和浏览器最终 URL，同时检查带查询参数和原语言锚点的链接。
   核对新站 sitemap、E2E 和 `docs-site.tar.gz`，并再次验证演示登录页和 `/docs/`。
5. 公网验收通过后，另提交 README.md、README.zh-CN.md、README.tr.md 和 `apps/web/src/lib/brand.ts`
   的文档入口，以及 README 中属于本站的文档深链和 E2E 链接。核对仓库首页网址和服务器上实际拉包 URL。
   仓库主页当前指向演示域名。若需要，把拉包 URL 改到新域 `/docs-site.tar.gz` 并从站长平台提交新 sitemap。
   演示登录页、演示域名上的 `/docs/` 和发行历史链接继续使用各自的原地址。

GitHub 控制旧域的 HTTP 重定向，实际跳转链要在切换窗口验收。若 GitHub 保留项目名前缀且请求到了新域，
根路径产物的同名 HTML 入口会跳到对应页面。浏览器启用 JS 时保留查询参数和锚点，禁用 JS 时按相同路径跳转。
旧前缀下的 Markdown、LLM 文本、sitemap 和部署包也有副本。独立引用的旧构建哈希资源、
历史报告内部素材，以及到站前被平台丢弃的路径或参数，依赖平台实际转发。如旧深链被平台导向首页、
丢失路径或返回 404，记录受影响 URL、更新可控来源。若 Issue 验收要求仍无法满足，执行回退。

## 回退

1. 停止正在进行的根路径发布，删除或关闭 `DOCS_PAGES_CUSTOM_DOMAIN`。撤销本次新增的 CNAME，
   取消本仓库的自定义域名绑定，保留账户的域名验证 TXT。恢复既有 GitHub Actions 发布源和 HTTPS 设置。
   复核 Pages API 的 `cname` 恢复为空。
2. 新触发 `main` 的 CI 生成并部署旧项目路径 artifact。对照切换前保存的部署和 artifact，检查
   旧首页、英文首页、中英文深链、资源、搜索、E2E 报告和部署包。在 DNS 和平台缓存过期后重新检查。
3. 若已更新公开入口或文档下载地址，撤回相应链接提交或恢复服务器上记录的旧地址。
   核对演示登录页和 `/docs/`。如果演示站静态包在窗口内曾单独更新，再由其维护人员恢复事前留存的文档目录。

Issue 中分别记录开发本地验证、独立复验和公网切换。DNS、TLS、Pages 发布及旧域实跳待授权切换后验收。
