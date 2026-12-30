# apps/miniprogram —— 微信小程序 + H5（issue #447）

> 这份文件是根 [`CLAUDE.md`](../../CLAUDE.md) 的**模块分册**，Claude Code 读到本目录下的文件时
> 才把它加载进上下文（惰性加载）。跨模块的硬纪律只在根 `CLAUDE.md` 里有一份；
> **新增结论请追加到离代码最近的那一份**。

Taro 4.3.3 + React 19，一套页面编两端。和 [`apps/mobile`](../mobile/AGENTS.md) 是兄弟：直接依赖 `@admin/api` / `@admin/i18n`，
不经过 `ui`、不经过 `platform`。

已有：登录（含二次验证）· 首页 / 应用 / 我的 · 通知 · 公告 · 审批（发起、收件箱、详情、办理、被退回后重新提交）· 用户查询 · 个人资料 / 改密码 · 设置。
**没有**：审批的 AI 帮填和预审（去网页端）、微信登录、绑手机 / 邮箱。

```bash
pnpm mp:dev:h5        # http://localhost:8890，/api 转给本机 8088
pnpm mp:dev:weapp     # 产物在 dist/weapp，用微信开发者工具打开 apps/miniprogram
TARO_APP_API_BASE=https://api.example.com pnpm --filter @admin/miniprogram build:weapp
```

接口地址**构建期定死**：小程序只能请求后台登记过的合法域名；H5 默认同源（refresh cookie 是 `SameSite=Lax`，要和后端同站部署）。

## 微信正式构建与提审

上面的 `build:weapp` 仍是调试包。正式构建在仓库根运行，下面两个值都是假的，请在本机环境里替换，别提交：

```bash
WEAPP_APPID=wx0000000000000000 TARO_APP_API_BASE=https://api.example.invalid \
  pnpm --filter @admin/miniprogram release:weapp
```

AppID 用 `wx` 加 16 位十六进制字符，接口用完整 HTTPS 域名，可带路径，不带账号密码、查询串或片段。
命令先清除旧正式包，再校验配置、编译、检查域名校验开关、接口地址、游客号、本机地址和主包大小（最多 2 MB）。
🔴 **只认成功摘要里的 `apps/miniprogram/release/weapp`**。普通构建会匹配所有 `build:` 脚本，Turbo 还会恢复 `dist/**` 缓存，所以正式命令和目录都单独放。
实测用示例值出包后换游客号重跑，退出码 1，旧正式目录已移除。仓库的 `project.config.json` 保留游客号。

提审前由有权限的人在微信公众平台登记 request、uploadFile、downloadFile 三类合法域名，填写用户隐私保护指引。
用微信开发者工具直接打开上述正式目录，核对 AppID、接口域名和版本后手动上传、提审。命令只检查本地产物，无法确认平台登记情况。

## 🔴 React 19 靠两份补丁撑着，升级 Taro 必须重新核对

Taro 只支持 React 18（上游 NervJS/taro#16996 没有进展）。根目录 `patches/` 里两份 + `pnpm-workspace.yaml` 的一条 override，**三样同进同退**：

| 改了什么 | 不改的表现（实测） |
|---|---|
| override：`react-reconciler` 0.29.0 → 0.33.0 | 小程序一加载就崩：`reading 'ReactCurrentOwner'` |
| `@tarojs/react`：host config 补 React 19 要的方法 · `commitUpdate` 换签名 · `createContainer` 换参数 | 首次渲染崩：`resolveUpdatePriority is not a function` |
| `@tarojs/plugin-framework-react`：`version.startsWith('18')` → `>= 18` · 不再 import 已删除的 `findDOMNode` / `render` | 🔴 **H5 构建成功、打开是空白页、控制台没有报错** |

`config/index.js` 的 `mini.debugReact: true` 是同一件事：不开的话 `--watch` 会去找 React 18 才有的那批压缩版产物（文件名带 production.min）（实测报 `Module not found`）。

**真机验证通过之前不要用 19 独有的写法**（`useActionState`、把 `ref` 当普通属性传）—— 留着退回 18 的路。

升级 Taro：删掉旧补丁 → 看新版 peer 是不是已经支持 19 → 不支持就用 pnpm 自带的 patch / patch-commit 重做 → 跑 `pnpm --filter @admin/miniprogram build && pnpm --filter @admin/miniprogram test`。

## 🔴 小程序没有的 web 全局量，漏一个不一定报错

`src/platform/web-globals.ts` 补了 `Headers` / `Request` / `Response` / `FormData` / `AbortController` / `atob` / `queueMicrotask`，
由 `config/index.js` 的 `ProvidePlugin` 按名字注入。**`atob` 是静默的那个**：`@admin/api` 用它从 token 取 `sub`，外面包着
`try/catch`，缺了不报错，而是每次 401 都被当成「换了账号」—— token 一过期就再也续不上。

往 `@admin/api` / `@admin/i18n` 里加新的 web API 时，同时问一句「小程序里有吗」。

## 两端的差异只放在 `src/platform/`

Taro 按后缀选文件：`http.ts`（H5，什么都不注入）/ `http.weapp.ts`（`Taro.request`、`Taro.uploadFile`）。页面里不写 `if (weapp)`。

- **会话续期**：小程序没有 cookie jar，`cookie-jar.ts` 自己存 `Set-Cookie`、只带给 `/api/v1/auth/` 下的接口。后端不用改
  - 🔴 登录和续期同时下发认证路径的新凭证、删除根路径的同名旧凭证。按名称和路径一起更新，别调后端顺序（桌面端取第一条）。
    实测（#591），模拟服务补上第二条后，只按名称存的版本登录成功却读到 `auth.cookies` 为 `undefined`。
- **access token 只放内存**，冷启动靠 refresh cookie 恢复，和 web 一样
- **`wx.request` 不支持 PATCH**，`http.weapp.ts` 会直接拒绝。后端目前一个 PATCH 接口都没有
- 🔴 **登录报的端是 `web`，不要改成 `mobile`**：`SESSION_MOBILE_MAX` 默认 1，登小程序会把手机 App 踢下线。等后端加了 `miniprogram` 端再换

## 加一个页面

1. `src/pages/<名字>/index.tsx` + `index.config.ts`，登记进 `src/app.config.ts`；跳转用 `lib/nav` 的 `go()`
2. 外壳用 `Screen`：它管「没登录就去登录页、登录完回到这一页」和启动时没连上的重试。页面内容写成**它的子组件**，写在同一层的话没登录也会发请求
3. 列表：`useInfiniteQuery` + `lib/paging` + `ListFooter`，下拉刷新用 `lib/refresh`（要在 `index.config.ts` 里开 `enablePullDownRefresh`）
4. 图标：往 `scripts/gen-icons.mjs` 的 `ICONS` 加名字再跑一遍，`icons.css` 不要手改

- **会话放模块里（`lib/session.ts`），不放 Context**：退出时要连 react-query 的缓存一起清，否则下一个人看得到上一个人的公告和待办
- 🔴 **页签页切走不卸载**，react-query 不当成重新进入：`useTabBar` 在每次显示时重取过期的查询。实测（Chromium，2026-12-23）：
  不做的话过 40 秒切回首页，待办数一个请求都不发
- 审批动作的幂等键由 `useAct` 管，页面不要自己生成，见 [`packages/api`](../../packages/api/AGENTS.md)「幂等键」
- **右上角不放按钮**：那里是微信的胶囊
- 组件是手写的，没用 NutUI / Taroify：它们的 peer 还停在 React 18（2026-12-22 查），`tdesign-miniprogram` 编不了 H5

🔴 **取顶层页面用 `pages[pages.length - 1]`**。微信开发者工具里实测 `getCurrentPages().at(-1)` 抛出
`Function has non-object prototype 'undefined' in instanceof check`，审批成功后只剩骨架屏。测试的页面栈也禁用了 `at`。
同一轮走查中，模拟接口立即成功、面板尚未卸载时连点收到了两次提交。成功后保持提交锁直到关闭面板，失败才解锁重试。
`tests/weapp.test.mjs` 在成功提示后追加一次点击，修复前记录了 2 个请求。

微信工具曾因 WXSS 中的通配符选择器拒绝编译整个项目。用明确的类名选中元素，`tests/weapp.test.mjs` 会检查所有编译出的 WXSS。

## 审批表单（`components/workflow-form.tsx`）

发起、审批时填写、被退回后修改三处共用，口径照[移动端那份](../mobile/src/components/AGENTS.md)；草稿和 AI 标记的取舍用 `@admin/api` 的 `draft-save.ts` / `ai-marks.ts`。

- 有 `my_task_id` 才展示 `business_actions`，普通动作看 `capabilities`。业务按钮走共享 `businessRequest` 和 `customPayload`，免校验时整个 `form` 都省略，不能套普通操作的 `resume` 默认值。
- `useAct` 挂在详情层。切后台重验时隐藏表单，重验失败只允许原样重放结果不明的业务请求。任务变化清编辑及意见，保留 409 原因。模拟微信曾复现双 503 后面板卸载、重试换键，现由 `tests/weapp.test.mjs` 检查原键和请求体。
- `useUploads` 在页面层同步锁住选择器和上传，字段重挂不能并行再选，迟到的结果按任务丢弃。上传中拦发起和依赖表单的动作，免校验按钮仍可用。
- 上传结束后失去字段权限也要过滤页面层的上传提示。只清表单错误或只取消在途上传，恢复权限时会重新显示旧文件名。实测 `tests/weapp.test.mjs` 的「附件上传失败后只清除失权字段」在修复前再次看到「病假条.pdf：服务端拒绝503」。
- 🔴 **提交前 `await draft.stop()`**：不停的话迟到的自动保存会把服务端刚删掉的草稿又写回来
- 🔴 **附件要先拷成原来的名字再传**（`files.weapp.ts`）：`wx.uploadFile` 不能指定文件名，用的是临时路径的末段，而后端按扩展名判类型
- 🔴 **`Taro.chooseMessageFile` 只能用回调**：类型写着返回 Promise，Taro 4.3.3 的名单里没有它，`.then` 当场报错，用户看到的是点了没反应。
  用一个没用过的 `Taro.xxx` 之前，先在 `@tarojs/shared` 的 `needPromiseApis` 里查一下
- **H5 的小数输入框不用 `type='digit'`**（`platform/decimal.ts`）：Taro 把它变成 `<input type=number>`，打到「1.」时拿到的是空值
- 文件名显示用 `original_name`，`name` 是服务器上的存储名

**实测证据**（2026-12-24）：`tests/weapp.test.mjs`「发起审批」走完选流程、联动、附件、月历、草稿、字段报错、提交；去掉 `draft.stop()` 就红在最后那句「草稿该是空的」。
H5 在 Chromium 里用假数据看过浅色和深色。**没对真后端提交过，也没上过真机。**

## 样式照移动端来

两端共用的颜色和尺寸来自 [移动端规则](../../packages/ui/mobile/tokens.json)。在根目录运行 `pnpm mobile:tokens` 后提交两端生成物，`pnpm mobile:check` 校验是否同步。
生成的 `src/mobile-tokens.css` 用实际像素（Taro 保留大写 PX）。旧页面其余尺寸沿用 750 稿。按钮和输入框最小高度 48，小按钮 32，触摸区至少 44，系统大字可以撑高。

- [基础与组合组件](src/components/mobile.tsx) 和 [审批组件](src/components/mobile-workflow.tsx) 分开导入，目录展示用不到会话和文件下载。图标名取自 `components/icons.css`。
- 页面使用 `Button`。页面 CSS 的字号和圆角从规则取值，禁止单独覆盖按钮样式或另写色值，运行小程序测试校验。次按钮为 `secondary`，驳回入口用 `reject`，只有最后一步危险确认用 `danger`。操作顺序、禁用条件和输入草稿由调用方管理。
- 确认面板底部已有「返回」，不再显示关闭图标。普通面板保留带「关闭」读屏名的图标。微信会先将返回交给原生面板，提交成功须等面板收起再离开详情。
- [沙箱目录](catalog/pages/demo/index.tsx) 用 `pnpm --filter @admin/miniprogram catalog:h5` 单独编译。将生成的 dist/catalog 目录内容放到后台同源 `/mobile-sandbox/`，不加到正式小程序或普通 H5 路由。父窗口通过登录和开发开关后才加载它，通过网址参数传入示例数据，不传业务数据。窗口内切换语言不能写后台的语言偏好。
- 本地可从仓库根目录构建 web、目录和演示版 H5（`pnpm --filter @admin/miniprogram demo:h5`）后运行 `node apps/miniprogram/prototype/server.mjs 18893=apps/web/dist`，端口可以替换。用演示账号登录，打开 `/sandbox/components?c=mobile-action-bar`。演示服务仅限本机，不能部署到正式环境。

- 🔴 **每个页面最外层用 `.page`**：H5 的页面容器 `.taro_page` 自带白底，底色只写在 `body` 上看不见（实测：白卡片糊在白底上，深色模式下半屏是白的）
- **`Button` 的样式要叠两个类名**（`.btn.btn-primary`）：Taro 自带的是「标签名 + 属性选择器」，单个类名压不过，禁用时文字会变成看不清的浅色
- **H5 样式里不能用 `input` / `button` 这类标签名选原生元素**：Taro 会改写成 `taro-input-core` 这种组件名，规则静默不生效。按类名选（`.weui-input`）
- **图标用 CSS 遮罩画**（`.icon`）：小程序没有 svg 组件
- 🔴 **公共组件的样式只在 `src/app.tsx` 里引，顺序固定**。写在各组件里，小程序合并样式时先后会乱（实测：构建只给一条
  `Conflicting order` 警告），同权重的规则谁赢就看运气
- 两个页面都用的类要放 `components/` 的样式里：留在某一页的 `index.css`，另一页用了不报错，只是没样式（选项面板就这样裸过）
- 导航栏是自定义的，状态栏高度走 `platform/insets`。页面样式跟随深浅色，已在微信开发者工具 320 宽深色和 H5 验证。小程序未启用 `darkmode`，原生状态栏和页签栏的真机配色仍需核对。

## 体积：语言包按端裁剪

小程序主包上限 2 MB，现在约 1 MB。`config/locale-loader.js` 构建时只留源码里出现过的文案（全量两份约 0.48 MB）。

🔴 **不要拿服务端数据当 key**（`t(row.name)`）：源码里没有那句话，会被裁掉，英文界面下**静默**显示中文。动态取的文案要在源码里写全（像 `STATUS_TEXT` 那样的表）。

## 测试跑的是构建产物

`pnpm --filter @admin/miniprogram test`（先 `build`；从根目录走 `pnpm test:js` 会自动先构建）：

| 文件 | 验什么 |
|---|---|
| `tests/h5.test.mjs` | jsdom 里打开 H5，登录表单真的渲染出来 |
| `tests/release.test.mjs` | 正式构建配置、产物检查和失败清理 |
| `tests/weapp.test.mjs` | 模拟的 `wx` 里走真实页面：登录 · 二次验证 · 续期 · 公告附件 · 审批（办理、发起）· 换头像 · 冷启动恢复 · 登出；沙箱里刻意不给 `fetch` / `atob` 这些 |

- **模拟点击要逐级冒泡**：父级也绑了点击时，Taro 把子级的回调攒到父级收到事件才执行。只触发节点自己，弹层里的按钮点了没有任何反应
- **`dev:h5` 和 `build:h5` 写同一个 `dist/h5`**：开着开发服务跑测试会报找不到 `index.html`

**实测证据**（2026-12-22）：把产物里的挂载判断改回 `startsWith("18")` → H5 那条红；让 `atob` 失效 → 小程序那条红在「续期」。
H5 另在 Chromium 里连本机真后端逐页看过浅色和深色；审批页用的是假数据，办理动作没对真后端提交过。

⚠️ **还没验过的**：微信开发者工具和真机。`Set-Cookie` 读不读得到、`cookie` 请求头带不带得出去、`Intl` 时区在各机型上全不全，模拟环境证明不了。

**依赖告警**：进 H5 运行时的 `swiper` / `lodash-es` 已经用 overrides 抬到修复版（2026-12-23）。还剩的是 webpack 5.91 和
webpack-dev-server 4 那条链，只在构建和开发时用，Taro 4.3.3 锁着版本，等它升。
