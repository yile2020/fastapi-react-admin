# apps/web —— 业务应用（壳 + 路由 + 构建）

> 路由只声明 schema 与守卫，页面由 `TabOutlet` 挂载（根 `CLAUDE.md` 硬纪律 1/3）。
> 这份分册放**只在这一层才有的东西**：构建注入、发版相关、错误页。
> E2E 单独一份：[`e2e/AGENTS.md`](e2e/AGENTS.md)。
>
> 这份文件是根 [`CLAUDE.md`](../../CLAUDE.md) 的**模块分册**，Claude Code 读到本目录下的文件时
> 才把它加载进上下文（惰性加载），所以它可以写得比根文件细。跨模块的硬纪律只在根
> `CLAUDE.md` 里有一份；**新增结论请追加到离代码最近的那一份**。

## 页面入口用查询权限（#323）

只读角色能看到菜单、进入却跳 403，可能是路由 `beforeLoad` 错用了新增、编辑或删除权限。
列表和设置页的 `requirePerm` 应与后端查询接口对齐，写操作仍由页面内的 `Can` / `usePerm` 控制。
超管会跳过守卫，不能拿 admin 的访问结果证明权限配置正确。
实测：`e2e/tests/readonly-routes.spec.ts` 用两套真实普通账号覆盖 10 页，20 条通过：
仅查询权限可进入、查询接口返回 200、写入口隐藏；仅有菜单而无查询权限仍跳 403。
反向验证把操作日志守卫恢复成删除权限后，对应只读用例失败。

## 组件沙箱随正式后台构建

生产环境没有 DEV 组时关闭沙箱，初始化 SQL 则显式开启。登录后读运行时开关，同一镜像或桌面安装包随时可能打开沙箱。
`pnpm --filter web build` 在 Vite 清空 dist 后用 [独立脚本](scripts/build-sandboxes.mjs) 构建两份静态示例。
只部署完整的 dist，别把本地演示服务或演示版 H5 放进去。桌面端从同一目录打包，预览显式请求 index.html。

外层反代也要检查嵌入策略。只允许 `/app-sandbox/` 和 `/mobile-sandbox/` 的响应被同源页面嵌入。
额外的 `X-Frame-Options: DENY` 或 `frame-ancestors 'none'` 会挡住手机框。不要改变其他路径的策略。
Taro 的脚本名不带哈希，两个目录都用 no-store，缺文件返回 404，避免装进后台首页。

## 「服务端发新版了，请刷新」

多页签保活鼓励用户**长时间开着一堆 tab 不刷新**，而 `nginx.conf` 那套缓存防护
（`/assets/` 永久缓存 + `index.html` `no-store`）只保证「**下一次**加载拿到的是
配套的壳子和 chunk」—— 对一个已经开了一天的页面什么都做不了。那个页面上：

- 后端接口做了破坏性变更（哪怕只是加个必填字段），旧前端拿到不认识的结构
- 点到懒加载分片（文件预览那条链是真的 `lazy(() => import('./viewer'))`），
  而那个 hash 文件已被新构建覆盖删除 → `import()` 直接 404

两种都表现成「一个说不清原因的报错」，而用户不知道**刷新一下就好了**。

实现是两条检测、一个出口（`src/lib/app-version.ts`）：

| 路径 | 触发 | 覆盖面 |
|---|---|---|
| `version.json` 轮询 | 切回标签页（60 秒节流）/ 每 10 分钟 | 全部，**包括「旧前端 + 新后端」这种前端根本不报错的情形** |
| 懒加载失败特征串 | 真的取不到分片时 | 精准，但只覆盖动态 import |

🔴 **只做「捕获懒加载失败」是不够的**，尽管它更便宜（不需要新文件/接口）：
这个仓库**几乎没有路由级代码分割** —— `src/lib/page-registry.tsx` 静态注册页面入口（隐藏 tab 要能自己解析组件，见硬纪律 1）。
组件沙箱的入口在模块顶层定义，按需加载整页，保持组件身份和页签状态。隐藏的沙箱页签也会加载，入口分片取不到时只在该页签内提示保存后刷新，避免卸载其他页签。渲染时的异常仍交给页签边界。
除沙箱和 file-viewer 外，大多数页面仍然打在主包里。所以那个触发点很窄，而更常见的「旧前端配新后端」
不产生任何前端错误，没有轮询就完全检测不到。

三条纪律：

- 🔴 **`version.json` 必须 `no-store`**（`nginx.conf` 里单独一条 `location`）。
  被缓存住的话前端永远比对到那个旧 `buildId`，提示再也不会出现 ——
  而且**看不出坏了**，界面上一切正常
- 🔴 **不自动刷新，只给一个按钮。** 中后台的用户可能正在填一张长表单，
  替他刷新等于把没提交的东西扔了
- ⚠️ **`buildId` 不能用 vite 的产物 hash。** `import.meta.env` 的替换发生在
  转换阶段，而产物 hash 要等 bundle 生成完才知道。现在的值是
  `git sha + 时间戳`（`vite.config.ts` 的 `buildIdPlugin`），生产镜像里没有
  `.git`（Dockerfile 只 COPY 源码），所以真正兜底的是时间戳 —— 每次构建必然不同

- 🔴 **`version.json` 里的 `version` / `commit`（#378）不参与新版检测，`buildId` 才是判据。** 两者回答的不是
  一个问题：`buildId` 每次构建必然不同；`commit` 是「哪份源码」，同一个提交重新构建（换了构建参数 / 基础镜像）
  还是同一个值，拿它做判据就检测不到那次发版。`commit` 来自环境变量 `GIT_SHA`（Dockerfile 的 `ARG`），
  给 `deploy/prod.sh` 和后端对账、给「关于」弹窗（帮助菜单，`shell/about-dialog.tsx`）显示用。
  ⚠️ 那份 JSON 要保持紧凑的一行，原因见 [`deploy` 分册](../../deploy/AGENTS.md)「线上是哪一版」

提示本身是 `src/components/update-notice.tsx` 那张卡片（#444）：品牌色、新旧版本号、实心「立即刷新」+「稍后」。
它走 `toast.custom`（`packages/ui` 的通用插槽），**不要另起一个 fixed 浮层** —— 右上角同时弹的别的 toast 会和它撞在同一个角上，
走同一个视口才会排队。`version.json` 的 `version` 只拿来显示，判据照旧是 `buildId`。

开发期 `apply: 'build'` 让插件整个不生效，`BUILD_ID` 回落成 `dev`，
`/version.json` 404 → 检测静默跳过（dev 没有「发版」这件事）。
E2E 靠 `page.route` 造一个不同的 `buildId` 来验，见
[`e2e/AGENTS.md`](e2e/AGENTS.md)。

## 错误页分两支（`src/routes/-error.tsx`）

「分片取不到」不是 500，**它是版本不一致**。照旧渲染 `500` + 原始文案的话，
用户读到的是 `Failed to fetch dynamically imported module: …/assets/viewer-D3f1.js`
—— 没人会从这句话想到「刷新一下就好了」。所以 `isStaleAssetError(error)` 单独一支，
说人话 + 一个刷新按钮。

⚠️ 特征串判**过宽**的代价是把普通网络错误说成「发新版了」，所以只认那几条
明确和模块加载相关的文案（Chrome / Firefox / Safari 各不相同，是一组不是一条），
**不要**放宽到 `Failed to fetch`。

## 登录页左栏的 3D 榫卯（`src/routes/_guest/-tenon-stage.tsx`）

纯 CSS 3D：每片零件是 30 层 `clip-path` 薄片沿 Z 轴叠出来的，轮廓和侧边栏那枚
`TenonMark` 共用 `src/components/tenon-outline.ts`。尺寸全走 `cqw`，舞台边长随左栏变。

🔴 **`prefers-reduced-motion` 的覆盖规则，选择器必须和挂动画的那条一样具体。**
症状：系统开了「减弱动态效果」，榫块照样来回滑，而且截图那一刻停在离卯最远的位置 ——
看起来像两块不相干的方块，不像一枚标记。
根因：动画挂在 `.tenon-piece--t .tenon-slide`（特异性 0,2,0）上，减弱动效里写的是裸
`.tenon-slide { animation: none }`（0,1,0）。`@media` 不加特异性，于是输给了前者，
`animation` 一个字都没被覆盖，`transform` 的静止值也就轮不到。
修法：媒体查询里逐条写成同样的复合选择器（`.tenon-piece--t .tenon-slide, .tenon-piece--m .tenon-slide`）。
**不要靠 `!important` 压**：以后有人给某一片加更具体的动画规则，`!important` 会把它也一起吃掉，
而那正是这里要避免的「改一处、另一处静默跟着变」。
实测：Playwright `reducedMotion: "reduce"` 截图，修前榫块停在 `translateX(-24%)`（动画起点），
修后停在 `translateX(3%)`、光缝半亮，与设计一致。

⚠️ 换主题、换语言都不用碰舞台：配色是 `.tenon-stage-box` / `.dark .tenon-stage-box` 上的一组
自定义属性，文案在 `-sign-in-brand.tsx`。验收截图要覆盖 390 / 1024 / 1280 / 1440 / 1920 五档宽度、
浅深两套、英文一套、减弱动效一套 —— 英文标题会换成三行，最容易在 1024 宽把舞台挤扁。

## TLS 在外层终结时，容器的 `$scheme` 仍是 HTTP（#322）

**症状**：HTTPS 站点登录正常，但 refresh / OAuth2 state cookie 不带 `Secure`，不会有报错。
**根因**：外层 LB / 宝塔把 HTTPS 转成 HTTP，`nginx.conf` 原来用 `$scheme` 覆盖了上游协议；
后端 `COOKIE_SECURE=None` 跟着 `request.url.scheme` 走，看到的一直是 HTTP。
**修法**：web 的 API / uploads / ws 代理保留单个 `http` / `https`，缺失、非法协议和逗号列表回退到连接协议。
外层入口必须覆盖客户端传入的协议头，web 端口仅对可信入口开放；Uvicorn 的转发信任范围仍须限到代理网段。
HTTPS 生产配置另外显式设 `COOKIE_SECURE=true`（生产示例已开启），prod 未开启时告警，HTTP 开发保留自动模式。

**实测证据**（2026-11-13）：[`deploy/tests/test_forwarded_proto.py`](../../deploy/tests/test_forwarded_proto.py)
用真实 nginx 容器覆盖 3 条代理路径 × 8 种协议头，共 24 组，URI / 查询串也原样到达后端；恢复旧转发后 6 组失败。
本地使用缓存的 nginx 1.31.3（生产固定镜像拉取超时），CI 默认读取 Dockerfile 中固定的镜像版本。
后端 `test_cookie_transport.py` 用真实 Uvicorn 代理中间件验证 refresh / OAuth2 cookie 的设置与清除，12 条通过：
可信 HTTPS 加 Secure、HTTP 不加、不可信代理头不生效、显式 true / false 优先；移除 prod 告警后对应 2 条测试失败。

## E2E 用的构建（`VITE_E2E_HOOKS` · `dist-e2e`）

`e2e/playwright.config.ts` 的 `PREVIEW`：设了 `CI` 或 `E2E_PREVIEW=1` 时，前端是 `vite build` + `vite preview`，
不是开发服务器（开发服务器不打包，登录页冷加载 633 个请求，构建产物 8 个；CI 上每片的用例步骤从 5–7 分钟降到 2–4 分钟）。
本地默认还是开发服务器。三件事要记住：

- 🔴 **用例拿应用内部对象只能走 `window.__e2e`**（`api` / `endSession` / `tokenStore`，`src/main.tsx` 在
  `VITE_E2E_HOOKS=1` 时挂上）。按开发服务器的模块地址 `import("/@fs/…/token-store.ts")` 在构建产物上不存在 ——
  实测（PR #465 第一轮 CI）：`presence-reconnect` / `refresh-identity` 5 条全挂，报 `token store was not loaded`，
  而本地开发服务器上是绿的。要多拿一个对象就往那个钩子里加，别再按地址 import。
- 🔴 **E2E 的构建写在 `apps/web/dist-e2e`，不能写 `dist`**：带钩子的包能读到内存里的 access token，
  而桌面端打包直接抓 `../web/dist` 且不重建。static job 里有一步核对生产构建里没有 `__e2e`。
- `BUILD_ID` 钉成 `dev`（和开发期编译进去的值相同），否则 `new-version.spec.ts` 会被真的轮询抢先弹出卡片。
- ⚠️ 本地 `reuseExistingServer` 是开着的：1126 上已经有一个前端在跑时，`E2E_PREVIEW=1` **不会**重新构建，
  实际测的是那个已有的服务。要照 CI 跑就先把 1126 上的进程停掉。

## 🔴 `parseSearch` 不能套 `parseSearchWith`：雪花 ID 会被先转成 number（#499）

**症状**：地址栏是 `?c=2239776241832038400`，页面拿到的 `search.c` 却是 **number**。值一位不差，类型变了 ——
`id === search.c` 永远不成立、按 id 拼的 react-query key 对不上，表现在 AI 对话页是「气泡和报错被清掉、左栏不高亮」，
而且只对一部分 ID 发生（E2E 偶发红）。AI 对话页已随内置 Agent 删除（#523），但这道闸对所有带雪花 ID 的 search 参数都成立。

**根因**：`lib/search-params.ts` 原来是 `parseSearchWith(parseValue)`。TanStack 的 `parseSearchWith` 先过自己的 `qss.decode`，
它对每个值跑 `toValue`：`+v + '' === v` 就转成 number。我们的 `parseValue`（超安全范围的纯整数保持字符串，硬纪律 6 那道闸）
只收得到**还是字符串**的值 —— 被 `toValue` 转过的已经不归它管了。雪花 ID 在 2^60～2^61 之间、是 256 的倍数时是精确的双精度数，
末尾再是 `00` 时最短十进制写法就是它自己，于是过得了 `toValue`。`2202097973238829056` 那种（原始事故里的角色 ID）写回来是 `…829000`、
过不了，所以原来的守卫测试一直绿。
页面经 `onSearchChange` 写进去的是字符串，页签快照里读回来的却是 number（临时在 tab-store 上挂订阅打日志实测，失败那 4 轮都是）。

**修法**：自己拆 query 串，每个值只过一遍 `parseValue`；同一个键多次出现收成数组，数组里每一项也各过一遍 `parseValue`
（`qss.decode` 是每项过 `toValue`，所以这里的数组元素和原来不完全一样：超安全范围的纯整数照样是字符串）。
结果对象是 `Object.create(null)`：普通对象的话 `?__proto__={"c":"…"}` 会改掉原型，`search.c` 从原型上读得出来、过得了 zod（评审实测）。

**实测证据**（2026-12-03）：`scripts/tests/search-params.test.mjs`（`pnpm test:ci`，Node 22 直接 import 这份 .ts）5 条；
换回 `parseSearchWith(parseValue)` 红 2 条（「整的」ID 解析成 number · 写出去读不回来），另一条断言 qss 的 `toValue` 真会把那批 ID 转成 number（前提不成立时提醒回来看）。
当时 E2E `ai-chat-limit` 第二条把会话 ID 钉成 `2239776241832038400`，只换回旧解析时 3/3 红（那条 E2E 随内置 Agent 删了，#514；守卫留在上面的单测）。
