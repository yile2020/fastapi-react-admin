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

同一个 Pages artifact 包含文档、E2E 报告与独立的 `/docs/` 静态压缩包。

| `DOCS_PAGES_CUSTOM_DOMAIN` | 产物 | 允许的 Pages 绑定 |
| --- | --- | --- |
| 未设置 | 旧项目路径产物 | 无自定义域名 |
| `transition` | 旧项目路径构建，完整复制到产物的 `fastapi-react-admin/` 下 | 无自定义域名，或 `docs-fra.qihanglabs.com` |
| `true` | 独立域根路径构建，附旧前缀兼容入口 | `docs-fra.qihanglabs.com`，已启用 Enforce HTTPS |

## 独立复验

在新工作区用 Node 22.23.4 或更高版本，逐次设置下表的 `DOCS_SITE` 和 `DOCS_BASE`。
同一工作区的构建会覆盖 `apps/docs/dist`。PR 阶段的三模式检查只有读取权限，没有发布步骤。

| 模式 | `DOCS_SITE` | `DOCS_BASE` |
| --- | --- | --- |
| 旧 Pages | `https://yile2020.github.io` | `/fastapi-react-admin` |
| 独立域 | `https://docs-fra.qihanglabs.com` | `/` |
| 自托管 | `https://fra.qihanglabs.com` | `/docs` |

```sh
pnpm install --frozen-lockfile --filter @admin/docs
pnpm --filter @admin/docs build
node --test apps/docs/scripts/*.test.mjs
pnpm --filter @admin/docs preview --host 127.0.0.1
# 完成当前模式的预览后运行
pnpm --filter @admin/docs preview stop
```

- 每种模式预览中英文首页和同语言数据库深链，刷新、切换语言、搜索「数据库」和「database」并打开结果。
  抽查 CSS、图片、脚本、Pagefind 请求和错误，演示链接应为 `https://fra.qihanglabs.com/sign-in`。
  检查 canonical、hreflang、OG 图、sitemap 与 `llms.txt`。独立域主页面资源应从根路径加载。
- 先构建自托管包并打包 `tar -czf /tmp/docs-site.tar.gz -C apps/docs/dist .`，再从仓库根运行
  `bash apps/docs/scripts/build-pages.sh transition <尚未创建的过渡对端目录>`。
  将包与 E2E 报告或 CI 的无报告说明页放入 `apps/docs/dist`，先运行
  `node apps/docs/scripts/add-pages-transition-mount.mjs`，再运行
  `node apps/docs/scripts/copy-pages-peer-assets.mjs transition <过渡对端目录>`。同一包分别从域名根目录及项目子目录提供，
  项目路径入口模拟边缘层剥除初始项目名前缀。例如在另一个临时 Web 根目录里，将
  `fastapi-react-admin` 链接到过渡包目录，用 `python3 -m http.server --bind 127.0.0.1 --directory <Web根目录>`
  提供项目路径入口。独立端口直接提供过渡包目录可测试域名根路径。反向恢复时，用同一包先验证根目录，再验证项目子目录。
  两种挂载均检查首页、深页及锚点、资源、搜索、E2E 报告和 tar 包。过渡期站内链接统一使用旧前缀，
  深链直接提供页面，canonical 仍指向旧 Pages，旧前缀入口没有重定向脚本。
- 独立域先运行 `bash apps/docs/scripts/build-pages.sh root <尚未创建的根站对端目录>`。
  拼入报告和压缩包，再运行 `node apps/docs/scripts/add-pages-legacy-paths.mjs` 与
  `node apps/docs/scripts/copy-pages-peer-assets.mjs root <根站对端目录>`。
  以域名根目录提供产物，测试旧前缀双语首页、深链和 E2E 入口。
  浏览器启用 JS 时应保留 `?check=1#_top` 等参数和锚点。兼容入口只在根路径产物中生成。
- 在同一 HTTP 源保留标签并切换完整产物目录，双向覆盖首次搜索、已打开搜索、结果点击和延迟资源。
  测试应核对换包后文档的 `performance.timeOrigin` 在点击结果前保持不变。

## 开发验证记录

此前的 64 条 `/sign-in` 告警出现在开发中的临时检查器。独立复验和本次基线复测均未重现，
撤回其为基线缺陷的归因。已知缺口是自托管的同域绝对地址
`https://fra.qihanglabs.com/docs#bad572` 在前一提交漏检，以及
`https://fra.qihanglabs.com/features/databases/` 缺少挂载点时漏检。
新检查器按 URL 的 origin、pathname 和 hash 判定，两项都失败，合法锚点、查询串、演示入口和真正站外地址通过。

| 本地检查 | 结果 |
| --- | --- |
| 三模式构建 | 各 65 个 HTML、5,858 条站内链接、854 条源码链接，0 断链。字阶和标题检查通过 |
| 自动正反例 | 三模式均通过。在自托管产物上，坏片段的基线 / 前一提交 / 返修版退出码为 1 / 0 / 1。已知路由漏前缀为 0 / 0 / 1。原演示 URL 为 0 / 0 / 0 |
| 元数据 | 三模式各 64 个页面的 canonical、hreflang、sitemap 和演示链接通过 |
| ego lite | 三模式双语回归通过。同一过渡包按旧项目入口 → 新域根路径及带前缀入口 → 旧项目入口的顺序通过。中英文数据库深链保留查询与锚点，语言切换、搜索、资源和带脚本的本地报告样例均通过，无跳转循环或 HTTP 4xx/5xx |
| 下载包及发布条件 | 新域根路径、旧前缀和旧项目入口所下 tar 包的 SHA-256 一致。旧、过渡、根站模式的部署判断用本地 Pages API 响应样例覆盖八种允许或拒绝情形 |
| 上下文 | `pnpm ctx:check` 为 0 错误，根说明与脚本分册各有一条原有篇幅警告 |

PR #574 的换包回归使用同一个 HTTP 源和端口，保留已打开标签，通过 `performance.timeOrigin` 确认没有刷新。
返修前实际产物双向出现 404，分别为旧路径的 `pagefind.js` 和根路径 Redis 查询的索引分片。
返修后双向、双语、首次和已初始化搜索共八组通过，点击结果进入相应语言的数据库或监控深页，
延迟图片请求返回 200。同一挂载的索引及其分片在两份产物中一致，语言元数据允许 JSON 键顺序不同。
实际自托管产物的 Markdown、LLM 索引和 sitemap 各加漏前缀探针，前一提交放行，返修版拦截。
真正的 Actions 发布及 Pages 边缘路由、DNS 和 TLS 的公网行为仍待窗口验收。


## 切换窗口

需要仓库管理员、DNS 管理员、能改仓库 Actions 变量和触发 `main` CI 的人员，
以及按环境设置批准 `github-pages` 部署的人员。TXT 已验证并保留。
操作前由维护者确认当班负责人、窗口和回退阈值，验证备用入口
`https://fra.qihanglabs.com/docs/` 和 `https://fra.qihanglabs.com/docs/en/`。

1. 冻结 `main` 合并和其他发布，确认没有并行、排队或等待审批的 Pages 部署。
   原有 workflow 按 ref 串行且发布前检查 main SHA。由同一负责人操作，每次改变量后新触发一次 `main` CI，
   等待当前部署完成并验证后再进行下一步。取消过期运行，禁止重跑旧尝试来切换状态。
2. 记录旧 Pages SHA、run、artifact ID、DNS 和配置快照。下载完整的 `github-pages` artifact，
   保存原始文件大小及 SHA-256，确认解包有双语首页、`_astro`、`pagefind`、`e2e` 与 `docs-site.tar.gz`。
   对过渡包也执行同样留存和完整性检查，核对 Pages 大小上限，报告和静态文件会复制一份。
3. 使用同一个冻结的 main SHA 完成过渡发布、根站发布和必要的反向过渡。发布 job 从该 SHA 构建两种挂载，
   根站索引在 `/pagefind-root/`，旧索引在项目路径的 `pagefind/`，两种包保留对方的延迟资源。
   已打开标签跨不同源码 SHA 的长期兼容不在这对产物的保证范围内。
   绑定前以 `transition` 部署过渡包，先在旧域验证双语首页、深链、搜索、报告和下载。
   确认 TXT Verified 后，在仓库 Pages 保存 `docs-fra.qihanglabs.com`，保留 Actions 发布源，
   再添加 CNAME 指向 `yile2020.github.io.`。参见 [GitHub 子域配置](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)。
4. 对照权威 DNS 和至少两个公共解析器，检查 CNAME、TLS 握手和证书域名，启用 Enforce HTTPS。
   先验证过渡包在新域根目录以及保留旧前缀的访问路径，再用 `true` 新触发 CI 发布根站。
   检查部署 SHA、HTTP 到 HTTPS、旧域中英文首页和深链的每一跳、资源与搜索、报告和压缩包。
5. 公网验收后再另提 README 和 Web 文档入口变更。自托管更新脚本如需调整下载地址，另经演示服务器维护者授权。

过渡包解决静态路径错配。GitHub 可能在新 DNS 生效或证书可用前就转发旧域流量，
DNS、TLS 和平台缓存的空窗仍受平台与解析器控制，本地无法证明公网连续可用。
实际重定向丢失路径、查询串或锚点的范围要在窗口中记录。根站旧前缀兼容页覆盖可到达的新域路径，
旧哈希素材和报告历史子路径需另验。建议每分钟从两个网络检查双语首页与深链的 HTTPS、状态码、最终路径和重定向次数，
并检查图像、Pagefind、报告与下载。建议连续两轮出现 TLS 错误、重定向循环或关键路径 4xx/5xx 就启动回退，
DNS/TLS 在绑定后 15 分钟仍无可用结果则结束本窗口。负责人应按业务可接受时长确认这些阈值，
GitHub 的证书签发可能需要更长时间。

## 回退

1. 暂停后续发布。若目前是根站且 CI 可用，保持绑定，将变量改为 `transition` 并部署过渡包。
   验证新域双语页面和旧前缀均正常后才能解绑。若仍处于过渡包阶段，可直接开始撤销绑定。
2. 撤销新 CNAME，移除仓库自定义域名绑定，保留验证 TXT，并核验原有的 Actions 发布源与 HTTPS 设置。
   对照旧域的中英文入口、深链、资源、搜索、报告及压缩包。解绑与 DNS 缓存同样独立，继续监测。
   旧域稳定后再清除变量并重新发布普通旧项目路径包。
3. CI 不可用且仍是过渡包时，可恢复设置并依靠同一包服务旧路径。若在线的是根站，单独解绑不能恢复旧路径资源，
   保存的 artifact 也不能通过当前发布流程离线恢复。优先保持可用的绑定并公布上面的 `/docs/` 备用入口，
   由维护者恢复 CI 后再部署过渡包。若绑定自身故障而必须解除，先确认业务接受旧 Pages 可能继续失效，
   依靠备用入口等待 CI 恢复。备用站本身不可用时，只有经额外授权的静态托管恢复途径。
4. 若已改公开链接或演示服务器下载地址，恢复原链接。演示站若曾单独更新文档，由其维护者恢复留存目录。

本地开发、独立复验和公网切换在 Issue 分别记录。实际 Actions 部署、DNS/TLS、旧域公网跳转待切换授权后验收。
