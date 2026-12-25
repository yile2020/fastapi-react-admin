# 搜索引擎收录（站长平台）

文档站有两份，内容一样，分开给国内和海外的搜索引擎：

| 站点 | 地址 | 给谁 | sitemap |
|---|---|---|---|
| 国内 | https://fra.qihanglabs.com/docs/ | 百度（主推） | `https://fra.qihanglabs.com/docs/sitemap-0.xml` |
| 海外 | https://yile2020.github.io/fastapi-react-admin/ | Google、Bing | `https://yile2020.github.io/fastapi-react-admin/sitemap-index.xml` |

两份都是中文在根路径、英文在 `/en/`。每页的 canonical 指向自己那份，不会被当成重复内容。

## 🔴 GitHub 改名后要做的（yilecoding → yile2020，2026-11-19）

改名后旧的 `yilecoding.github.io/fastapi-react-admin/` 整站 404，GitHub **不会**给 Pages 做跳转（仓库页和 raw 会跳）。
Google 那边收录的、文章里链出去的旧地址全部失效。国内那份 `fra.wubunan.com/docs/` 和百度**不受影响**。

- [x] 用新账号把 `yilecoding` 占住（2026-11-19）。这个账号下**不要建 `fastapi-react-admin` 仓库**，会顶掉旧仓库地址的跳转
- [x] 代码里的站点地址改成新名（#389，2026-11-19 合并）。Pages 已重新发布，sitemap、canonical、og:url 都是新名（第一次发布遇到 GitHub 偶发错误，重跑后成功）
- [x] **旧地址做跳转**（2026-11-19 做完：仓库 `yilecoding/yilecoding.github.io`，三个文件已上传，Pages 自动用 main 根目录；实测旧地址带路径 / 参数 / 锚点都跳到新站同一页）：在 `yilecoding` 账号下建仓库 `yilecoding.github.io`（用户站点，名字必须一字不差），
      放 Claude 准备的三个文件（`404.html` · `index.html` · `fastapi-react-admin/index.html`），Settings → Pages 选 main 分支根目录。
      效果：`yilecoding.github.io/fastapi-react-admin/<任意路径>` 自动跳到 `yile2020.github.io/fastapi-react-admin/<同一路径>`。
      它和「不要建 `fastapi-react-admin` 仓库」不冲突 —— 是另一个仓库名
- [x] **Google Search Console 加新资源**（2026-11-19 做完：资源 HTML 文件自动验证通过 · `sitemap-index.xml` 已提交 · 首页和 `/en/` 已请求编入索引）：网址前缀 `https://yile2020.github.io/fastapi-react-admin/`，选「HTML 文件」验证。
      验证文件 `google354ce5fed9937af4.html` 已经在新地址上（验证码绑的是 Google 账号，不是网址，同一个文件能用），直接点验证。
      然后提交 sitemap `sitemap-index.xml`，首页和 `/en/` 各「请求编入索引」一次
- [ ] 旧资源（`yilecoding.github.io/…`）**先别删**：里面有到现在的收录和搜索词数据，做了跳转后还能看到 Google 把旧页挪到新地址的过程。
      「设置 → 地址更改」工具用不了（它只认域名根，子路径的 github.io 资源不支持），靠跳转 + 新 sitemap 让 Google 自己迁
- [x] Bing（2026-11-19 做完：从 GSC 导入，新站和 `sitemap-index.xml` 都过来了，状态 Processing）：上面新资源验证好之后再「从 Google Search Console 导入」，导进来就是新地址
- [x] 服务器上国内文档站重新拉一次包（2026-11-19 拉完，页面里已是新名；服务器到 github.io 只有 ~40KB/s，要先整包下载到文件再解压，管道直解会超时）（拉的是新地址的 `docs-site.tar.gz`）：现在页面里的 GitHub 链接还是旧名（会跳转，不急）
- [x] （2026-11-19 做完：zread 新地址 200 正常；DeepWiki 新名下原是「Repository Not Indexed」，已填通知邮箱点了 Index Repository，状态 Indexing in Progress，建完发邮件，2–10 分钟）DeepWiki / zread：两家按仓库路径建索引。zread 新旧地址都能开；DeepWiki 打开 `deepwiki.com/yile2020/fastapi-react-admin`，没有内容就点重新索引

## 进度

### 百度搜索资源平台 https://ziyuan.baidu.com

> 2026-12-25：演示站和国内文档站换到 `fra.qihanglabs.com`，旧站已停。下面带 `wubunan.com` 的是当时在旧域名上做过的记录，保留原样；
> 新域名当天已在三个平台重新登记，见下面「新域名登记」。

#### 新域名登记（2026-12-25）

- [x] 百度：添加站点 `https://fra.qihanglabs.com`，文件验证成功（主域已验证，子域仍要单独验证）
- [x] 百度：手动提交 `/docs/`、`/docs/getting-started/quick-start/`、`/docs/guides/first-module/`。sitemap 提交上限是 0，没法交 `sitemap-0.xml`
- [x] robots.txt 补上 `sitemap-0.xml` 一行（百度不认索引型 sitemap）
- [x] Google：添加网址前缀资源 `https://fra.qihanglabs.com/docs/`，自动验证；`sitemap-0.xml` 状态「成功」，发现 64 页；`/docs/`、`/docs/en/` 已请求编入索引
- [x] Bing：从 Google Search Console 导入；`sitemap-0.xml` 状态 Processing；「网址提交」交了全部 64 个网址
- [ ] 百度「抓取诊断」：2026-12-26 做（要过滑块）
- [x] 旧域名 301 到新域名同一路径（2026-12-25 生效，http 和 https 各测 64 个文档页，都是一次跳到位；`/api/` 不跳）。跳转至少保持到 2027-03-25
- [ ] 百度「网站改版」：先看旧域名索引量，是 0 就不用提交。它要求单级 301、跳转至少保持三个月，且只处理已被收录的旧链接
- [ ] 2027-01-08 复查三家的收录

同一天顺手看的 `yile2020.github.io/fastapi-react-admin/`：Google 已编入索引 12、未编入 1（12/21 更新）；Bing 已收录 41（整个 `yile2020.github.io`）。

- [x] 添加站点 `https://fra.wubunan.com`，HTML 标签验证（2026-11-02）
- [x] （2026-12-03 更正：**主体备案号早已填好** —— 百度「站点属性」里显示「主体备案号：已填写」，工信部查 `wubunan.com` 也有个人备案；11/19 那次只是在普通收录页上没找到入口，就误记成了没填。备案号是公开信息，但它关联到个人，不写进这个公开仓库，要用去工信部查）「资源提交 → 普通收录 → sitemap」下面点「去填写」，填 `wubunan.com` 的**主体备案号**（`X ICP备xxxxxxxx号`，不带 `-1`）。
      备案号在腾讯云控制台 https://console.cloud.tencent.com/beian 「我的备案」里，或者 https://beian.miit.gov.cn 查 `wubunan.com`
- [ ] 隔几天回来看「今日提交上限」（2026-11-21 复看：上限、存量上限仍是 0）。不是 0 了就提交：
      ```
      https://fra.qihanglabs.com/docs/sitemap-0.xml
      ```
      ⚠️ **不要提交 `sitemap-index.xml`**：百度不再支持索引型 sitemap，提交了也不抓
      （[百度搜索学堂：普通收录](https://ziyuan.baidu.com/college/courseinfo?id=267&page=2)）
- [x] 「手动提交」先交这几页（2026-11-19 交了，提示「链接提交成功」；API 提交没用）：
      ```
      https://fra.wubunan.com/docs/
      https://fra.wubunan.com/docs/getting-started/quick-start/
      https://fra.wubunan.com/docs/guides/first-module/
      ```

配额是百度按站点质量评估的，新站是 0 很正常；填备案号有帮助，但不保证马上放开。
**配额一直是 0 也没关系**，robots.txt 已经放行 `/docs/`，百度蜘蛛自己会来，只是慢（以周计）。

### Google Search Console https://search.google.com/search-console

- [x] 添加资源「网址前缀」`https://yilecoding.github.io/fastapi-react-admin/`（改名前的旧地址），HTML 文件验证（2026-11-02）。新地址的资源见上面「GitHub 改名后要做的」
- [x] 提交 sitemap `sitemap-index.xml`（刚提交时显示「无法抓取」、上次读取时间为空，是 Google 还没去读，不是错）
- [x] （2026-11-19 作废，不是做完：这条看的是旧资源的 sitemap，已被新资源上重新提交的 `sitemap-index.xml` 取代；新资源的 sitemap 状态跟下面「11/9」那条一起复查）11/4 前后回来看 sitemap 状态。还是「无法抓取」就再提交一个 `sitemap-0.xml`，仍不行截图找 Claude
- [x] （可选）顶部搜索框输入首页地址 →「请求编入索引」，`/en/` 也来一次（2026-11-19 在新资源 `yile2020.github.io` 上都请求了，进了优先抓取队列）
- [x] （2026-11-19 做完：同一个 `google354ce5fed9937af4.html` 就能自动验证，不用再放文件；`sitemap-index.xml` 已提交）（可选）再加一个网址前缀资源 `https://fra.wubunan.com/docs/`，把给的 `googleXXXX.html` 文件名交给 Claude 放到服务器上

不要加 robots.txt：GitHub Pages 的 robots.txt 只认 `yile2020.github.io/robots.txt`（域名根，归 `yile2020.github.io` 这个仓库管，我们没建），我们的站在子路径下放了也不生效。
根上没有 robots.txt = 全部放行，现在就是最好的状态。

### Bing Webmaster https://www.bing.com/webmasters

- [x] （2026-11-19 做完：导入的是新资源 `yile2020.github.io`，站点和 `sitemap-index.xml` 一起过来，状态 Processing）登录后选「从 Google Search Console 导入」，授权即可，站点和 sitemap 一起过来，不用再验证。
      Bing 的索引也供给 DuckDuckGo、ChatGPT 搜索等

### GitHub 仓库

- [x] Settings → General → Social preview：2026-11-19 换成新版卡片（#390，大标题 + 榫卯 + `yile2020/fastapi-react-admin`），
      核对过 GitHub 上的预览图、Pages 的 `og.png`、仓库里的 `apps/docs/public/og.png` 是同一个文件。
      以后改图：改 `apps/docs/scripts/gen-og.mjs` → `pnpm --filter @admin/docs og` → 合进 main 后把 `og.png` 重新传一次（GitHub 不会自动同步）。
      新图不带透明层，PNG 直接传就行（旧图带透明层时报过「Something went really wrong」）
- [x] （2026-11-19 决定不改：About 的 Website 保持直接指向演示站 `https://fra.wubunan.com`，文档站入口放在 README 里；中间试过改成文档站，用户看了后改回）（可选）仓库首页右侧 About 的 Website 改成文档站地址

## 之后什么时候回来看

- [x] **11/9 周一**：Google「网页」报告看收录了几页（总共 34 页）；百度看配额放开没有（2026-11-21 补看，见下面「数据快照」：Google 旧资源收录 2 页，新资源还在处理；百度配额仍是 0）
- [x] **11/16 周一**：Google「效果」看有哪些搜索词带来展示；百度「索引量」（2026-11-21 补看：Google 只有 1 次展示、没有有意义的搜索词；百度索引量 2）
- [ ] **12/1 前后**：Google 新资源（`yile2020.github.io`）的「网页」报告现在还是「正在处理数据，请过 1 天左右再来查看」，等它出数；`sitemap-index.xml` 状态若还是「无法抓取」，就在新资源下再提交 `sitemap-0.xml`
      （2026-11-26 实看：首页已编入索引（11/19 手动请求的，上次抓取也是那天）；`sitemap-index.xml` 11/19 之后没再被读，仍「无法抓取」，但直接请求它和 `sitemap-0.xml` 都是 200、后者 64 个新域名网址，说明是 Google 没去读。**当天已在新资源下提交 `sitemap-0.xml`**，刚提交也显示「无法抓取」，等 Google 去读。效果报告 11/18–11/24 共 3 次展示 · 0 点击）
- [ ] 之后每月看一次。收录少或报错，截图找 Claude

## 数据快照

**2026-11-21**（Claude 用已登录的浏览器逐个平台实看，数据都是各平台后台给的原值）：

| 平台 | 资源 | 收录 / 索引 | 展示 / 点击 | sitemap | 备注 |
|---|---|---|---|---|---|
| Google | 新 `yile2020.github.io/fastapi-react-admin/` | 报告「正在处理数据」，无数字 | 1 次展示 · 0 点击（11/18–11/19，平均排名 3） | `sitemap-index.xml` 读取 11/19，状态「无法抓取」（0 页） | 实测该 sitemap 地址直接访问返回 200，「无法抓取」是 Google 还没真去读；新资源才建两天 |
| Google | 旧 `yilecoding.github.io/fastapi-react-admin/` | **已编入索引 2 页**，另有 1 页「已抓取 - 尚未编入索引」（11/16 更新） | 14 次展示 · 1 次点击（点击率 7.1%，平均排名 4.4） | 读取 11/2，「无法抓取」 | 唯一的热门查询是 `http://localhost:8888`（1 次展示），不是真搜索词 |
| Bing | `yile2020.github.io/fastapi-react-admin/` | 已编入索引 0（Site Explorer 无数据） | 0 · 0 | `sitemap-index.xml` **Success**，11/19 读取 | 从 GSC 导入的，抓取正常，还没出索引 |
| 百度 | `fra.wubunan.com` | 索引量 **2**（11/20；峰值 3，11/15–11/18） | 近期有 1 次展示 · 0 点击（关键词「dict业务包含哪些」，排名 45） | 今日提交上限仍是 **0**、存量上限 0，没法提交 | 抓取异常无数据；快速收录无权限 |

结论：
- 三家都在「已发现、慢慢收」的阶段，没有报错，也没有真正带来流量的搜索词。收录总数（Google 旧资源 2 + 百度 2）远低于文档站的 34 页。
- 旧资源的 2 页收录没有自动搬到新资源，Google 迁移要等它重新抓取跳转；旧资源继续留着，别删。
- 百度 sitemap 配额仍是 0，靠蜘蛛自己来，以周计。（这里原来写「备案号没填的话大概率一直是 0」，是错的，备案号早就填了，见上面 12/03 的更正）
- 下一次重点看 Google 新资源「网页」报告是否出数、收录页数有没有往 34 页涨。

**2026-12-03**（Claude 用 ego 浏览器实看。Bing 站长工具和百度资源平台这次都是**未登录**，只看了搜索结果页）：

| 平台 | 收录 / 索引 | 展示 / 点击 | sitemap | 备注 |
|---|---|---|---|---|
| Google 新资源 | 「网页」报告出数了：**已编入索引 2**（首页、`/en/`），未编入 0（11/27 更新） | 11/18–11/30 共 **13 次展示** · 0 点击，平均排名 11.6；热门查询「无数据」 | `sitemap-index.xml`（11/19）和 `sitemap-0.xml`（11/26 提交）**都还是「无法抓取」**，一直没被读过 | 收录的两页正好是 11/19 手动「请求编入索引」的两页 —— 其余 62 页 Google 还不知道。`site:` 搜索也只有这两页 |
| Google 旧资源 | 已编入索引 2，「已抓取 - 尚未编入索引」1（11/27 更新） | —— | —— | 没变化 |
| Bing | `site:yile2020.github.io/fastapi-react-admin` 有 **5 条结果**（首页、安全总览、英文的性能页和安全页等，日期 11/20） | 后台没登录，没看 | 后台没登录，没看 | 11/21 是 0，**开始收了**。搜 `fastapi react admin`：掘金那篇系统介绍排第 2，GitHub 仓库排第 4 |
| 百度 | `site:fra.wubunan.com` 显示「抱歉，未找到相关结果」 | 后台没登录，没看 | —— | 百度的 `site:` 对小站常常不准，以资源平台的索引量为准（11/20 是 2）。搜 `fastapi react admin`：Gitee 仓库和掘金的 01 文章能搜到 |

结论：
- **Google 卡在站点地图上**：两张 sitemap 两周都没被读，只靠手动请求进了 2 页。下一步是用「网址检查 → 请求编入索引」手动推几页重要的（每天 10 个左右），先推功能页
- **12/03 当天已在 Google「网址检查」里请求编入索引 10 页**（全部成功，没碰到配额）：
  `getting-started/introduction/`（检查时显示**已收录**，报告还没更新到）· `getting-started/quick-start/` · `features/overview/` ·
  `features/rbac/` · `features/data-permissions/` · `features/multi-tab/` · `features/approval-workflow/` · `features/ai-assistant/` ·
  `features/open-api/` · `features/databases/`。下一批（隔一两天）：其余 `features/*`、`guides/*`、`reference/faq/`，再轮到 `/en/` 那一份
- **Bing（12/03 登录后台补看）**：11/19–11/30 共 1 次展示、0 点击；Site Explorer 显示已收录 1（比 `site:` 搜到的 5 条落后）。
  `sitemap-index.xml` 是 Success，但「发现的网址」只有 1～2 个 —— 读了索引文件、没往下读子地图。
  当天做了两件事：**「网址提交」一次提交了站点地图里全部 64 个网址**（每天额度 100，提交后剩 36）；**单独补交 `sitemap-0.xml`**（状态 Processing）
- **百度（12/03 登录后台补看）**：**索引量 11/25 从 2 掉到 0**，之后一直是 0；点击、展现都是 0；抓取异常 0 条。
  robots.txt 正常（只放行 `/docs/`），用 Baiduspider 的 UA 请求文档页返回 200。掉到 0 的原因后台看不出来
  （之前收的是哪两页没记录；一种可能是收的是被 robots 挡住的根路径页面，百度重读 robots 后去掉了 —— 推测，没验证）。
  能用的提交方式：API 推送返回 `over quota`（额度 0；**备案号已填，不是它卡的**。同页「站点属性」里还有一项「**关联主体：未关联**」，说明写着「站点关联主体后即可提交资源并有机会享有快速进入搜索的权益」—— 卡额度的更可能是这一项，推断，没验证）· 快速抓取「暂无权限」·
  「百度收录 Skill」只给 Agent 平台生成的 HTML，拿普通站点去提交会被关停，**别用** ·
  「抓取诊断」每周 70 次，`docs/getting-started/introduction/` 抓取成功；但**每点一次都要过一次滑块验证**，其余没做
- **百度的下一步：关联主体（要本人做实名认证，Claude 代办不了）**。12/03 点进去看过流程（只看，没提交任何东西）：
  「站点属性 → 关联主体」打开「站点关联主体」页。「关联已有主体」只能按企业信用代码查对公主体，选「个人用户」会提示
  「暂不支持将站点关联到其他个人主体，如果您是个人用户，请选择注册新主体」。
  「注册新主体 → 个人」要填：**姓名、身份证号、手持身份证照片**（免冠正面、身份证举在面部右侧、≤3M）、**手机号 + 短信验证码**，
  勾选《智能小程序服务协议》后提交审核。注意：**只有 5 次提交审核机会**；关联后 **7 天内不能解除**；
  搜索资源平台、小程序、百家号是统一账号，注册的主体会通到百家号。关联后回普通收录页看额度有没有放开（页面说明是「有机会」，不保证）
- **GitHub Pages 那个地址加不进百度（12/03 实测）**：在资源平台「添加网站」填 `https://yile2020.github.io`，提示
  「该主域可添加站点数量超过限制，无法添加更多站点」—— 百度把 `github.io` 当成一个主域，别人加满了，跟验证文件无关。
  所以百度只能走国内那份 `fra.qihanglabs.com/docs/`，不用再为 GitHub 那份建 `yile2020.github.io` 仓库
- **服务器上的国内文档站 12/03 已更新**：原来停在 11/19（60 个网址），重新拉了 `docs-site.tar.gz`，现在线上 sitemap 是 **64 个网址**，和 GitHub Pages 那份一致；旧版本在 `docs.old`。服务器出境单连接很慢（单连接十几分钟只下了 2.8M），改成 16 段并发 + 重试才下完，脚本在服务器 `/root/docs-fetch.sh`
- **Bing 比 Google 先动**：sitemap 在 Bing 是 Success，已经收了至少 5 页
- Google 搜 `fastapi react admin`，第 1 名是一个同名的别人的仓库（`googlb/fastapi-react-admin`，1 星）；第 2 名是我们的系统介绍文章（标题「一个FastAPI + React 19 的中后台底座是怎么搭起来的」，是哪个平台的那份没核对）；GitHub 仓库和文档站都不在第一页，第一页上还有 zread（还是旧名 `yilecoding`）和几个聚合站

## 这些东西放在哪，不要删

| 东西 | 位置 | 删了会怎样 |
|---|---|---|
| 百度验证 meta | 原来加在旧服务器的 nginx 里（不进仓库：别人 fork 不该带着我们的验证码），随旧站停用失效 | 新域名要上百度得重新验证 |
| 百度验证文件（新域名） | 演示站反向代理的配置里，地址是域名根目录下的 `baidu_verify_codeva-*.html` | 百度的验证失效 |
| Google 验证文件 | 仓库 `main` 的 `apps/docs/public/google354ce5fed9937af4.html`（#208） | 同上 |
| 文档站的服务器配置 | 演示站部署目录里的 Caddyfile：`/docs/` 静态文件 + 只放行 `/docs/` 的 robots.txt | 国内文档站 404 |
| 文档站文件 | 演示站部署目录 `/srv/fra-demo/infra/docs/`（布局见 `main` 的 `deploy/DEMO.md`） | 同上，重新拉包即可 |

**文档更新后**：GitHub Pages 那份合进 `main` 自动更新；服务器那份要重新拉包，做法见 `main` 的 `apps/docs/AGENTS.md`，或者直接让 Claude 拉。
还没有定时任务。
