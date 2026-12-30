/**
 * 小程序产物在**模拟的** `wx` 里跑一遍：登录 → 续期 → 公告附件 → 审批（办理、发起）→ 换头像 → 冷启动恢复 → 登出。
 *
 * 沙箱里刻意不给 `fetch` / `Request` / `Headers` / `atob` / `XMLHttpRequest` / `AbortController`…… —— 真机上也没有，
 * 哪条路漏了注入就在这里炸。⚠️ 它证明不了微信自己的行为（`Set-Cookie` 读不读得到、`cookie` 头带不带得出去），那要真机。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

import { createFakeApi, until } from './fake-api.mjs'

const DIST = path.resolve(import.meta.dirname, '../dist/weapp')

function boot({ api, storage, pickErrors = [], supportsAlert = true, media = {} }) {
  const alerts = []
  let app
  /** 最近一次 `Page()` 收到的定义；页面脚本只跑一次，每次打开都从定义新建一个实例 */
  let definition
  const definitions = new Map()
  /** 页面栈，最后一个是当前页 */
  const stack = []
  const files = new Map()
  const opened = []
  const scrolls = []
  const toasts = []
  let onToast

  const send = (method, url, header, body, file) =>
    api.handle({ method, path: url.replace(/^https?:\/\/[^/]+/, ''), headers: header, body, file })
  const later = (o, res) => setTimeout(() => { o.success?.(res); o.complete?.(res) })
  const task = () => ({ abort() {}, onProgressUpdate() {}, onHeadersReceived() {}, offHeadersReceived() {} })

  const info = { SDKVersion: '3.5.0', windowWidth: 375, windowHeight: 667, pixelRatio: 2, platform: 'devtools' }
  const known = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getSystemInfoSync: () => info,
    getWindowInfo: () => info,
    getAppBaseInfo: () => info,
    getDeviceInfo: () => info,
    canIUse: name => supportsAlert || !name.endsWith('AlertBeforeUnload'),
    enableAlertBeforeUnload: ({ message }) => alerts.push(message),
    disableAlertBeforeUnload: () => alerts.push(null),
    nextTick: (fn) => setTimeout(fn),
    getStorageSync: (k) => storage.get(k) ?? '',
    setStorageSync: (k, v) => void storage.set(k, structuredClone(v)),
    removeStorageSync: (k) => void storage.delete(k),
    request(o) {
      const res = send(o.method, o.url, o.header, o.data)
      const data = o.responseType === 'arraybuffer' ? (res.bytes ?? Buffer.from(res.text)) : res.text
      const result = { statusCode: res.status, header: res.header ?? {}, cookies: res.cookies, data: data.buffer ? new Uint8Array(data).buffer : data }
      const reply = () => later(o, result)
      if (api.inbox.immediate && !res.gate) {
        o.success?.(result)
        o.complete?.(result)
      } else if (res.gate) res.gate.then(reply)
      else reply()
      return task()
    },
    uploadFile(o) {
      media.reads?.push(o.filePath)
      if (o.filePath.startsWith('wxfile://usr/') && !files.has(o.filePath)) {
        setTimeout(() => o.fail({ errMsg: 'uploadFile:fail file not found' }))
        return task()
      }
      // 真机上文件名就是路径的末段，没有别的地方能给
      const res = send('POST', o.url, o.header, undefined, o.filePath.split('/').pop())
      const reply = () => later(o, { statusCode: res.status, data: res.text })
      if (res.gate) res.gate.then(reply)
      else reply()
      return task()
    },
    // Taro 只接 `wx` 上真有的接口，这里没列的在它那边就是「不支持」
    onAppShow() {}, onAppHide() {}, stopPullDownRefresh() {},
    ...Object.fromEntries(
      ['setTabBarItem', 'setTabBarBadge', 'removeTabBarBadge'].map((k) => [k, (o) => later(o, {})]),
    ),
    chooseMedia(o) {
      assert.deepEqual([...o.mediaType], ['image'])
      assert.deepEqual([...o.sizeType], o.count === 1 ? ['original', 'compressed'] : ['original'])
      assert.deepEqual([...o.sourceType], ['album', 'camera'])
      if (media.cancel) return setTimeout(() => o.fail({ errMsg: 'chooseMedia:fail cancel' }))
      later(o, { tempFiles: media.picked ?? [{ tempFilePath: 'wxfile://tmp/a.png', size: 123 }] })
    },
    getImageInfo: o => later(o, { width: 3600, height: 5400, type: 'jpeg' }),
    compressImage(o) {
      media.calls.push([o.src, o.quality, o.compressedHeight])
      const reply = () => {
        const tempFilePath = 'wxfile://tmp/compressed-' + media.calls.length
        files.set(tempFilePath, media.results.shift())
        later(o, { tempFilePath })
      }
      if (media.gate) media.gate.promise.then(reply)
      else reply()
    },
    showToast: (o) => { toasts.push(o.title); onToast?.(o.title); later(o, {}) },
    pageScrollTo: (o) => { scrolls.push(o.selector); later(o, {}) },
    showActionSheet: (o) => later(o, { tapIndex: media.picked ? 1 : 0 }),
    chooseMessageFile: (o) => {
      if (pickErrors.length) return setTimeout(() => o.fail(pickErrors.shift()))
      later(o, { tempFiles: [media.chat ?? { path: 'wxfile://tmp/9f3a', name: '病假条.pdf', size: 3 }] })
    },
    showModal: (o) => later(o, { confirm: true, cancel: false }),
    openDocument: (o) => {
      if (o.filePath.endsWith('.txt')) return setTimeout(() => o.fail({ errMsg: 'openDocument:fail filetype not supported' }))
      assert.ok(!o.filePath.endsWith('.png'), '图片应使用 previewImage')
      opened.push(o.filePath)
      later(o, {})
    },
    navigateTo: (o) => { open(o.url); later(o, {}) },
    redirectTo: (o) => { close(); open(o.url); later(o, {}) },
    navigateBack: (o) => { close(); stack.at(-1).onShow?.(); later(o, {}) },
    reLaunch: (o) => { while (stack.length) close(); open(o.url); later(o, {}) },
    switchTab: (o) => { while (stack.length) close(); open(o.url); later(o, {}) },
    previewImage: (o) => { opened.push(...o.urls); later(o, {}) },
    getFileSystemManager: () => ({
      statSync: p => ({ size: files.get(p)?.size }),
      readFileSync(p) {
        const source = media.chat?.path === p ? media.chat : media.picked?.find(x => x.tempFilePath === p)
        return new Uint8Array((files.get(p) ?? source).bytes).buffer
      },
      mkdirSync(p) {
        assert.ok(!files.has(p))
        files.set(p, null)
      },
      rmdirSync(p, recursive) {
        if (recursive) {
          for (const key of files.keys()) if (key.startsWith(p + '/')) files.delete(key)
        }
        files.delete(p)
      },
      writeFileSync: (p, d) => files.set(p, new Uint8Array(d)),
      copyFileSync: (from, to) => files.set(to, from),
      unlinkSync: (p) => files.delete(p),
    }),
  }
  const wx = new Proxy(known, { get: (t, k) => (k in t || k === 'webpackJsonp' ? t[k] : () => {}) })

  const sandbox = vm.createContext({
    console, setTimeout, clearTimeout, setInterval, clearInterval, wx,
    App: (o) => { app = o },
    Page: (o) => { definition = o },
    Component() {}, Behavior() {},
    getApp: () => app,
    // 微信开发者工具里的页面栈不支持 Array.prototype.at。
    getCurrentPages: () => Object.assign([...stack], { at: undefined }),
  })
  const cache = new Map()
  const load = (file) => {
    const f = file.endsWith('.js') ? file : `${file}.js`
    if (cache.has(f)) return cache.get(f).exports
    const mod = { exports: {} }
    cache.set(f, mod)
    vm.runInContext(`(function(require,module,exports){${fs.readFileSync(f, 'utf8')}\n})`, sandbox, { filename: f })(
      (r) => load(path.resolve(path.dirname(f), r)), mod, mod.exports,
    )
    return mod.exports
  }

  const close = () => {
    const p = stack.pop()
    p.onHide?.()
    p.onUnload?.()
  }
  const open = (url) => {
    const [route, qs = ''] = url.replace(/^\//, '').split('?')
    if (!definitions.has(route)) {
      load(path.join(DIST, `${route}.js`))
      definitions.set(route, definition)
    }
    const page = { ...definitions.get(route), route, data: {}, tree: {} }
    // Taro 用 `root.cn.[0].cn.[1]` 这种路径增量更新，照着写回一棵树
    page.setData = (patch, cb) => {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.replaceAll('[', '').replaceAll(']', '').split('.')
        let at = page.tree
        for (const p of parts.slice(0, -1)) at = at[p] ??= {}
        at[parts.at(-1)] = structuredClone(value)
      }
      if (cb) setTimeout(cb)
    }
    stack.push(page)
    // 真机给的参数是**没解过码**的
    page.onLoad(Object.fromEntries(qs.split('&').filter(Boolean).map((kv) => kv.split('='))))
    page.onReady?.()
    page.onShow?.()
  }

  load(path.join(DIST, 'app.js'))
  app.onLaunch?.({ path: 'pages/index/index', query: {} })
  open('/pages/index/index')

  const walk = function* (node) {
    if (!node || typeof node !== 'object') return
    yield node
    for (const v of Object.values(node)) yield* walk(v)
  }
  const find = (id) => [...walk(stack.at(-1)?.tree.root)].find((n) => n.uid === id || n.sid === id)
  /** 从页面根到这个节点的一路 */
  const pathTo = (node, id) => {
    if (node.uid === id || node.sid === id) return [node]
    for (const child of node.cn ?? []) {
      const rest = child && pathTo(child, id)
      if (rest) return [node, ...rest]
    }
    return null
  }
  /**
   * 点击要像真机一样逐级冒泡：父级也绑了点击时，Taro 把子级的回调攒着，**等父级收到同一个事件才一起执行**。
   * 只触发节点自己的话，弹层里的按钮点了没有任何反应
   */
  const fire = (id, type, detail = {}) => {
    const path = pathTo(stack.at(-1).tree.root, id)
    assert.ok(path, `页面上没有 #${id}`)
    const page = stack.at(-1)
    const at = (n) => ({ id: n.uid ?? n.sid, dataset: { sid: n.sid }, offsetLeft: 0, offsetTop: 0 })
    const target = at(path.at(-1))
    const timeStamp = Date.now()
    for (const n of type === 'tap' ? path.toReversed() : [path.at(-1)]) {
      if (n.sid) page.eh({ type, detail, target, currentTarget: at(n), timeStamp })
    }
  }
  const text = () => [...walk(stack.at(-1)?.tree.root)].map((n) => (typeof n.v === 'string' ? n.v : '')).filter(Boolean).join('|')
  return {
    fire, files, opened, text, scrolls, toasts, alerts, go: open,
    onToast: fn => { onToast = fn },
    makeError: (message) => new (vm.runInContext('Error', sandbox))(message),
    hide: () => stack.at(-1).onHide?.(),
    show: () => stack.at(-1).onShow?.(),
    route: () => stack.at(-1)?.route,
    page: () => stack.at(-1),
    has: (id) => Boolean(find(id)),
    node: id => JSON.stringify(find(id)),
    retry: () => fire([...walk(stack.at(-1).tree.root)].find(n => n.cl === 'link' && n.cn?.some(c => c.v === '重试')).sid, 'tap'),
    tapChoice: label => fire([...walk(stack.at(-1).tree.root)].find(n => n.cl === 'choice' && n.cn?.[0]?.cn?.[0]?.cn?.[0]?.v === label).sid, 'tap'),
    bottom: () => stack.at(-1).onReachBottom?.(),
    classes: (id) => find(id)?.cl ?? '',
    /** 等到能点了再点：灰着的按钮点了没反应，测试会偶发地红 */
    async tap(id) {
      await until(`#${id} 可以点`, () => find(id) && !/btn-disabled|btn-busy|row-disabled/.test(find(id).cl ?? ''))
      fire(id, 'tap')
    },
    see: (what) => until(`「${what}」`, () => text().includes(what)),
    at: (page) => until(`到 ${page} 页`, () => stack.at(-1)?.route === `pages/${page}/index`),
  }
}

test('微信编译器不接受通配符或子组合符后直接接伪类，检查全部样式产物', () => {
  const styles = fs.readdirSync(DIST, { recursive: true }).filter(f => f.endsWith('.wxss'))
  assert.ok(styles.includes('app.wxss'))
  for (const file of styles) {
    const css = fs.readFileSync(path.join(DIST, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, selector] of css.matchAll(/([^{}]+)\{/g)) {
      assert.doesNotMatch(selector, />\s*:/, file + '：' + selector)
      assert.doesNotMatch(selector, /(?:^|[\s,>+~(])\*/, file + '：' + selector)
    }
  }
})

test('小程序：登录 · 续期 · 公告附件 · 审批 · 换头像 · 冷启动恢复 · 登出', async () => {
  const api = createFakeApi()
  const storage = new Map()
  let mp = boot({ api, storage })

  await mp.at('login')
  await until('登录表单', () => mp.has('login'))
  mp.fire('username', 'input', { value: 'admin' })
  mp.fire('password', 'input', { value: 'wrong' })
  await mp.tap('login')
  await mp.see('用户名或密码有误')

  mp.fire('password', 'input', { value: 'right' })
  await mp.tap('login')
  await mp.at('index')
  await mp.see('停机通知')
  const initial = checkRefresh(api, storage)

  // 续期：token 过期 → 401 → 带 cookie 刷新 → 重放，公告照常打开
  api.expireToken()
  await mp.tap(`notice-${api.ids.notice}`)
  await mp.at('notice')
  await mp.see('今晚 |停机')
  checkSent(api, initial)
  const rotated = checkRefresh(api, storage)
  assert.ok(rotated !== initial, '轮换后的 refresh token 要存下来')

  // 必须确认的公告：打开不算读过，点了「我已阅读」才算
  await until('确认按钮', () => mp.has('notice-ack'))
  assert.equal(api.notice.read, false)
  await mp.tap(`file-${api.ids.file}`)
  await until('附件打开', () => mp.opened.length === 1)
  assert.deepEqual([...mp.files.get(mp.opened[0])], [1, 2, 3])
  await mp.tap('notice-ack')
  await until('确认后按钮收起', () => api.notice.read && !mp.has('notice-ack'))

  await mp.tap('nav-back')
  await mp.at('index')
  await mp.tap('wf-todo')
  await mp.at('workflow')
  await mp.see('经办人：张三；事由：出差；备注：3 天')
  await mp.see('张三 · 请假 · 主管审批')
  await mp.tap(`wf-${api.ids.workflow}`)
  await mp.at('workflow-detail')
  await mp.tap('wf-approve')
  await until('意见框', () => mp.has('wf-opinion'))
  mp.fire('wf-opinion', 'input', { value: '可以' })
  // 这一步有必填的字段：没填就说缺哪个，不发出去
  await mp.tap('wf-submit')
  await mp.see('请先填写：备注')
  assert.equal(api.acts.length, 0)
  mp.fire('input-note', 'input', { value: '注意交接' })
  await mp.tap('sheet')
  const opened = api.calls.filter((c) => c.route === `GET /api/v1/sys/workflow/instances/${api.ids.workflow}`)
  assert.equal(opened.length, 1, '标已读不该连带把详情再拉一遍')
  // 服务端办成了但答复丢了：再点一次要沿用同一个幂等键，否则报「已经处理过了」
  api.loseNextReply()
  await mp.tap('wf-submit') // 点面板里面不能把面板关掉
  await mp.see('网关没有收到答复')
  await mp.tap('wf-submit')
  await mp.at('workflow')
  await mp.see('没有待你审批的单子')
  assert.equal(api.acts.length, 2)
  assert.equal(api.acts[0].key, api.acts[1].key)
  assert.equal(api.acts[0].opinion, '可以')
  assert.deepEqual(api.acts[0].form, { note: '注意交接' }, '没动过的天数不能带上，会签时会盖掉别人改的')
  assert.ok(api.acts[0].key.length >= 8 && api.acts[0].key.length <= 64, '幂等键后端要 8–64 位')

  mp.go('/pages/profile-edit/index')
  await mp.tap('avatar-pick')
  await until('头像存成绝对地址', () => /^https?:\/\/.+\/uploads\/a\.png$/.test(api.user().avatar ?? ''))

  // refresh token 只该出现在 /api/v1/auth/ 下
  assert.ok(api.calls.every((c) => !c.cookie || c.route.split(' ')[1].startsWith('/api/v1/auth/')))

  // 冷启动：内存没了，靠存下来的 cookie 恢复
  mp = boot({ api, storage })
  await mp.see('停机通知')
  checkSent(api, rotated)
  const restored = checkRefresh(api, storage)
  assert.ok(restored !== rotated, '冷启动续期也要轮换')

  mp.go('/pages/me/index')
  await mp.tap('logout')
  await mp.at('login')
  assert.ok(api.calls.findLast((c) => c.route === 'POST /api/v1/auth/logout')?.cookie === `fba_refresh_token=${restored}`)
  assert.equal(storage.has('auth.cookies'), false, '登出要删掉本地的 refresh token')
  mp = boot({ api, storage })
  await mp.at('login')
  assert.ok(api.calls.findLast((c) => c.route === 'POST /api/v1/auth/refresh')?.cookie === '')
})

test('小程序：二次验证 · 登录后回到原来要去的页面', async () => {
  const api = createFakeApi()
  const mp = boot({ api, storage: new Map() })
  await mp.at('login')
  // 没登录时打开一条公告，登录完要回到这一条，单号一位都不能变（硬纪律 6）
  mp.go(`/pages/notice/index?id=${api.ids.notice}`)
  await mp.at('login')
  await until('登录表单', () => mp.has('login'))
  mp.fire('username', 'input', { value: 'admin' })
  mp.fire('password', 'input', { value: 'mfa' })
  await mp.tap('login')
  await until('动态码', () => mp.has('otp'))
  mp.fire('otp', 'input', { value: '000000' })
  await mp.tap('otp-submit')
  await mp.see('动态码不对')
  mp.fire('otp', 'input', { value: '123456' })
  await mp.tap('otp-submit')
  await mp.at('notice')
  await mp.see('停机通知')
})

async function enterCredentials(mp, username) {
  await mp.at('login')
  await until('登录表单', () => mp.has('login'))
  mp.fire('username', 'input', { value: username })
  mp.fire('password', 'input', { value: 'right' })
  await mp.tap('login')
}

async function login(mp, username = 'admin') {
  await enterCredentials(mp, username)
  await mp.at('index')
  // 路由切换时首页请求还没发完。等它加载完再模拟冷启动，避免两个实例同时续期。
  await mp.see('停机通知')
}

// 断言只比较布尔结果，失败时不打印凭证和请求头。
function checkRefresh(api, storage) {
  const jar = storage.get('auth.cookies')
  assert.ok(Array.isArray(jar) && jar.length === 1, '只应保留一条续期凭证')
  const [cookie] = jar
  assert.equal(cookie.path, '/api/v1/auth')
  assert.equal(cookie.name, 'fba_refresh_token')
  assert.ok(cookie.value && cookie.value === api.refreshValue(), '要存下刚下发的凭证')
  assert.ok(cookie.expiresAt > Date.now(), '要保留有效期，不能在 Expires 中间拆开')
  return cookie.value
}

function checkSent(api, value) {
  const last = api.calls.findLast((c) => c.route === 'POST /api/v1/auth/refresh')
  assert.ok(last?.cookie === `fba_refresh_token=${value}`, '续期只应带上一次下发的凭证')
}

for (const [format, response] of [
  ['res.cookies 逆序', (cookies) => ({ cookies: cookies.toReversed() })],
  ['响应头数组', (cookies) => ({ header: { 'Set-Cookie': cookies } })],
  ['合并响应头含 Expires 逗号', (cookies) => ({ header: { 'set-cookie': cookies.join(', ') } })],
]) {
  test(`小程序：双路径续期 · ${format}`, async () => {
    const api = createFakeApi()
    const storage = new Map()
    const handle = api.handle
    api.handle = (req) => {
      const res = handle(req)
      if (!res.cookies.length) return res
      const { cookies, ...rest } = res
      return { ...rest, ...response(cookies) }
    }
    const mp = boot({ api, storage })
    await mp.at('login')
    // 即使只解析了第一条也能登录。预留根路径旧项，确认第二条确实被执行。
    storage.set('auth.cookies', [{ name: 'fba_refresh_token', path: '/', value: crypto.randomUUID() }])
    await login(mp)
    const value = checkRefresh(api, storage)
    await boot({ api, storage }).see('停机通知')
    checkSent(api, value)
    assert.ok(checkRefresh(api, storage) !== value)
  })
}

test('小程序：旧格式存储可续期，换账号只保留新凭证', async () => {
  const api = createFakeApi()
  const storage = new Map()
  await login(boot({ api, storage }))
  const first = checkRefresh(api, storage)
  const firstId = api.user().id
  storage.set('auth.cookies', { fba_refresh_token: first })
  await boot({ api, storage }).see('停机通知')
  checkSent(api, first)
  const previous = checkRefresh(api, storage)
  // 服务端会话失效，本机仍留着上个账号的凭证。
  api.expireSession()
  await login(boot({ api, storage }), 'second')
  assert.equal(api.user().username, 'second')
  assert.notEqual(api.user().id, firstId)
  const next = checkRefresh(api, storage)
  assert.ok(next !== previous)
  await boot({ api, storage }).see('停机通知')
  checkSent(api, next)
})

test('小程序：缺省 Path、同名分路径删除和路径边界', async () => {
  const api = createFakeApi()
  const storage = new Map()
  const handle = api.handle
  api.handle = (req) => {
    const res = handle(req)
    if (req.path === '/api/v1/auth/login') {
      const [current, clearRoot] = res.cookies
      const pair = current.split(';')[0]
      res.cookies = [
        `${pair}; Path=/`, current.replace('; Path=/api/v1/auth', ''), clearRoot,
        `${pair}; Path=/api/v1/auth/ref`,
        `${pair}; Path=/api/v1/auth/refresh; Max-Age=0`,
        `${pair}; Path=/api/v1/auth/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
      ]
    }
    return res
  }
  await login(boot({ api, storage }))
  const jar = storage.get('auth.cookies')
  assert.deepEqual(jar.map((c) => c.path).sort(), ['/api/v1/auth', '/api/v1/auth/ref'])
  const value = api.refreshValue()
  await boot({ api, storage }).see('停机通知')
  checkSent(api, value)
})

test('附件打开：TXT 提示到电脑端查看，PNG、PDF、DOCX 正常打开', async () => {
  for (const ext of ['txt', 'png', 'pdf', 'docx']) {
    const api = createFakeApi()
    api.file.original_name = `附件.${ext}`
    const mp = boot({ api, storage: new Map() })
    await login(mp)
    await mp.tap(`notice-${api.ids.notice}`)
    await mp.tap(`file-${api.ids.file}`)
    if (ext === 'txt') {
      await until('打开失败提示', () => mp.toasts.includes('微信无法打开此文件，请在电脑端查看'))
      assert.ok(!mp.toasts.includes('[object Object]'))
    } else {
      await until(ext, () => mp.opened.includes(`wxfile://usr/open.${ext}`))
    }
  }
})

test('选文件：取消静默，errMsg、Error、字符串原样显示，未知对象兜底', async () => {
  const api = createFakeApi()
  const pickErrors = [{ errMsg: 'chooseMessageFile:fail cancel' }]
  const mp = boot({ api, storage: new Map(), pickErrors })
  await login(mp)
  mp.go('/pages/workflow-start/index')
  await mp.tap('start-leave')
  await mp.tap('input-kind')
  await mp.tap('option-s')
  const count = mp.toasts.length
  await mp.tap('file-add-proof')
  await until('取消后解锁', () => !pickErrors.length && mp.has('file-add-proof') && !mp.classes('file-add-proof').includes('btn-busy'))
  assert.doesNotMatch(mp.text(), /cancel|object Object|未知错误/)
  assert.equal(mp.toasts.length, count)
  for (const [err, expected] of [[{ errMsg: '未授权' }, '未授权'], [mp.makeError('选择出错'), '选择出错'], ['读取失败', '读取失败'], [{}, '未知错误']]) {
    pickErrors.push(err)
    await mp.tap('file-add-proof')
    await mp.see(expected)
  }
  assert.deepEqual(api.uploads, [])
})

test('小程序：发起审批 · 联动 · 附件 · 草稿 · 字段报错 · 提交', async () => {
  const api = createFakeApi()
  const mp = boot({ api, storage: new Map() })
  await login(mp)

  mp.go('/pages/workflow-start/index')
  await mp.tap('start-leave')
  await mp.at('workflow-fill')
  await until('表单', () => mp.has('input-kind'))
  assert.ok(!mp.has('field-secret'), '发起人看不到的字段不出现')
  assert.ok(!mp.has('field-proof'), '没选病假时不要证明')

  // 什么都没填就提交：指出来，不发请求
  await mp.tap('fill-submit')
  await mp.see('请填写「类型」')
  assert.equal(api.starts.length, 0)

  await mp.tap('input-kind')
  await mp.tap('option-s')
  await until('病假证明出现', () => mp.has('file-add-proof'))
  await mp.tap('file-add-proof')
  await mp.see('病假条.pdf')
  assert.deepEqual(api.uploads, ['病假条.pdf'], '要用原来的文件名传，后端按扩展名判类型')
  assert.equal(mp.files.size, 0, '临时拷贝传完要删')

  await mp.tap('input-range')
  await until('月历', () => mp.has('cal-done'))
  const month = /(\d+) 年 (\d+) 月/.exec(mp.text())
  const day = (d) => `${month[1]}-${month[2].padStart(2, '0')}-${d}`
  await mp.tap(`day-${day('10')}`)
  await mp.see('再点一下结束日期')
  await mp.tap(`day-${day('12')}`)
  await mp.tap('cal-done')
  await mp.see(`${day('10')} ~ ${day('12')}`)

  await until('选部门', () => mp.has('input-dept'))
  await mp.tap('input-dept')
  await mp.tap(`dept-${api.ids.dept}`)
  mp.fire('input-hours', 'input', { value: '9.' })
  mp.fire('input-hours', 'input', { value: '9.5' })
  await mp.tap('row-add-items')
  await until('明细行', () => mp.has('input-items-0-what'))
  mp.fire('input-items-0-what', 'input', { value: '钥匙' })
  await mp.tap('wf-select-boss')
  await mp.tap(`pick-${api.ids.user}`)
  await mp.tap('picker-done')

  const form = {
    kind: 's', proof: [api.ids.upload], range: [day('10'), day('12')], dept: api.ids.dept, hours: 9.5, items: [{ what: '钥匙' }],
  }
  await until('草稿存上', () => JSON.stringify(api.draft()?.form) === JSON.stringify(form))

  // 后端指出某个字段不对：挂在那个字段下面，改了就消失
  await mp.tap('fill-submit')
  await until('字段报错', () => mp.has('error-hours'))
  mp.fire('input-hours', 'input', { value: '8' })
  await until('报错消失', () => !mp.has('error-hours'))
  await mp.tap('fill-submit')
  await mp.at('workflow-detail')
  const [first, sent] = api.starts
  assert.deepEqual(sent.form, { ...form, hours: 8 })
  assert.deepEqual(sent.selected, { boss: [api.ids.user] })
  assert.equal(sent.key, first.key, '一次填写一个幂等键')
  // 服务端删掉的草稿不能被迟到的自动保存写回来
  await new Promise((r) => setTimeout(r, 1800))
  assert.equal(api.draft(), null)
})

test('小程序：加签选人跳过不可选整页，触底失败重试、去重和换词保留姓名', async () => {
  const api = createFakeApi()
  const handle = api.handle
  const base = '/api/v1/sys/workflow'
  const rows = Array.from({ length: 46 }, (_, i) => ({
    id: '20496291082452336' + String(i).padStart(2, '0'),
    nickname: i === 45 ? '新结果' : '张伟' + (i + 1),
    username: 'picker' + (i + 1), dept_name: '测试组',
  }))
  const slow = Promise.withResolvers()
  const calls = []
  let offline = true
  api.handle = (req) => {
    if (req.path.startsWith(base + '/directory/users')) {
      const params = new URL(req.path, 'http://localhost').searchParams
      const keyword = params.get('keyword')
      const after = params.get('after_id')
      calls.push([keyword, after])
      const send = (data, gate) => ({ status: 200, text: JSON.stringify({ code: 200, msg: 'ok', data }), cookies: [], gate })
      if (keyword === '慢') return send([{ ...rows[0], id: '8', nickname: '迟到' }], slow.promise)
      if (keyword === '新') return send(rows.slice(45))
      if (keyword === '边界') return send(after ? [] : rows.slice(20, 40))
      if (!keyword) return send(after ? [rows[20]] : rows.slice(0, 20))
      if (!after) return send(rows.slice(20, 40))
      if (offline) return { status: 422, text: JSON.stringify({ code: 422, msg: 'failed' }), cookies: [] }
      return send(rows.slice(39, 45))
    }
    const result = handle(req)
    if (req.path !== base + '/instances/' + api.ids.workflow) return result
    const body = JSON.parse(result.text)
    const d = body.data
    d.tasks.push(...rows.slice(0, 20).map((u) => ({ ...d.tasks[0], id: u.id, assignee_id: u.id })))
    d.capabilities.push({ action: 'add_sign', enabled: true, reason: null })
    return { ...result, text: JSON.stringify(body) }
  }
  const mp = boot({ api, storage: new Map() })
  await login(mp)
  mp.go('/pages/workflow-detail/index?id=' + api.ids.workflow)
  await mp.tap('wf-more')
  await mp.tap('more-add_sign')
  await mp.tap('wf-users')
  await mp.see('picker21')
  assert.deepEqual(calls, [[null, null], [null, rows[19].id]])
  assert.doesNotMatch(mp.text(), /没有匹配的人/)
  const search = value => mp.fire('picker-search', 'input', { value })
  const bottom = () => mp.fire('picker-list', 'scrolltolower', { direction: 'bottom' })
  search('张伟')
  await mp.see('picker40')
  await mp.tap('pick-' + rows[20].id)
  bottom()
  await mp.see('加载更多失败')
  assert.match(mp.text(), /picker21/)
  offline = false
  await mp.tap('picker-more')
  await mp.see('picker45')
  assert.equal(mp.text().split('picker40').length, 2)
  assert.deepEqual(calls.at(-1), ['张伟', rows[39].id])
  await mp.tap('pick-' + rows[44].id)
  search('边界')
  await until('新词首屏', () => mp.has('picker-more') && mp.text().includes('picker40'))
  bottom()
  await until('满页后取空停止', () => calls.at(-1)[1] === rows[39].id && !mp.has('picker-more'))
  assert.deepEqual(calls.slice(-2), [['边界', null], ['边界', rows[39].id]])
  search('慢')
  await until('慢请求发出', () => calls.at(-1)[0] === '慢')
  search('新')
  await mp.see('新结果')
  slow.resolve()
  await mp.tap('pick-' + rows[45].id)
  await mp.see('确定（3）')
  assert.doesNotMatch(mp.text(), /迟到|picker40/)
  await mp.tap('picker-done')
  await mp.see('张伟21、张伟45、新结果')
})

test('小程序：关联标题只认本次详情与受限目录，重进、迟到和失权不回显旧值', async () => {
  const api = createFakeApi()
  const id = '9007199254740993123'
  const route = '/api/v1/sys/workflow'
  const detail = `${route}/instances/${api.ids.workflow}`
  const handle = api.handle
  const lookups = []
  let mode = 'custom'
  let directory = [{ id, title: '已核准的登记' }]
  let detailGate
  let directoryGate
  let opened = 0
  api.handle = (req) => {
    if (req.path.startsWith(`${route}/directory/records?`)) {
      lookups.push(new URL(req.path, 'http://localhost').searchParams.get('ids'))
      const result = directory ? { code: 200, msg: 'ok', data: directory } : { code: 503, msg: 'failed' }
      return { status: result.code, text: JSON.stringify(result), cookies: [], gate: directoryGate?.promise }
    }
    const res = handle(req)
    if (req.method !== 'GET' || req.path !== detail) return res
    opened++
    const body = JSON.parse(res.text)
    const d = body.data
    const field = { type: 'relation', source: 'my_approved', label: '来源', id: 'ref' }
    if (mode !== 'revoked') {
      d.form_schema.fields.push(field, { ...field, id: 'empty', label: '空关联' }, { ...field, id: 'private', label: '隐藏项' })
      Object.assign(d.form_data, { ref: id, private: '9007199254740993124' })
      Object.assign(d.field_perms, { ref: 'readonly', empty: 'readonly', private: 'hidden' })
    }
    if (mode === 'custom') {
      d.business_actions = [finish]
      d.capabilities = []
    }
    if (mode === 'readonly') {
      d.field_perms = { ...d.field_perms, note: 'readonly', days: 'readonly' }
      d.capabilities = []
    }
    return { ...res, text: JSON.stringify(body), gate: detailGate?.promise }
  }
  const mp = boot({ api, storage: new Map() })
  await until('登录表单', () => mp.has('login'))
  mp.fire('username', 'input', { value: 'admin' })
  mp.fire('password', 'input', { value: 'right' })
  await mp.tap('login')
  await mp.see('停机通知')
  const enter = () => mp.go(`/pages/workflow-detail/index?id=${api.ids.workflow}`)
  const masked = () => {
    assert.doesNotMatch(mp.text(), /已核准的登记|90071992547409931|隐藏项/)
    assert.equal(mp.has('field-private'), false)
  }
  enter()
  await mp.see('已核准的登记')
  await mp.see('办结')
  assert.ok(!mp.has('wf-approve') && !mp.has('wf-reject') && mp.has('input-note'))
  assert.deepEqual(lookups, [id])
  await mp.tap('nav-back')
  await mp.at('index')
  mode = 'revoked'
  detailGate = Promise.withResolvers()
  enter()
  await until('缓存尚新也重读详情', () => opened === 2)
  masked()
  detailGate.resolve()
  await mp.see('天数')
  masked()
  assert.deepEqual(lookups, [id])

  // 页面还在栈里，前一轮有权的目录答复比撤权后的详情晚到。
  mp.fire('input-note', 'input', { value: '保留未提交编辑' })
  const hide = async () => {
    mp.hide()
    await until('离开即隐藏申请内容', () => !mp.has('field-days'))
  }
  await hide()
  mode = 'ordinary'
  directoryGate = Promise.withResolvers()
  mp.show()
  await until('展示普通审批并已发目录请求', () => mp.has('field-ref') && lookups.length === 2)
  assert.match(mp.node('input-note'), /保留未提交编辑/)
  masked()
  await hide()
  mode = 'revoked'
  detailGate = Promise.withResolvers()
  mp.show()
  await until('重新显示后必须重查详情', () => opened === 4)
  masked()
  assert.deepEqual(lookups, [id, id])
  detailGate.resolve()
  await mp.see('天数')
  directoryGate.resolve()
  await until('仍可填写普通审批', () => mp.has('input-note'))
  assert.match(mp.node('input-note'), /保留未提交编辑/)
  masked()
  assert.deepEqual(lookups, [id, id])
  assert.equal(api.acts.length, 0)
  assert.equal(api.draft(), null)

  for (const [records, message] of [[[], '关联记录不可用'], [null, '关联记录读取失败']]) {
    await hide()
    mode = 'readonly'
    directory = records
    mp.show()
    await mp.see(message)
    masked()
  }
  await hide()
  directory = [{ id, title: '重新授权的登记' }]
  mp.show()
  await mp.see('重新授权的登记')
  masked()
  assert.deepEqual(lookups, Array(5).fill(id))
  assert.equal(api.acts.length, 0)

  // 目录变化不影响可编辑的备注。但详情已明确把它改成只读，恢复权限也不能复用旧值。
  await hide()
  mode = 'ordinary'
  mp.show()
  await mp.see('重新授权的登记')
  await until('恢复填写备注', () => mp.has('input-note'))
  assert.doesNotMatch(mp.node('input-note'), /保留未提交编辑/)
  assert.equal(mp.alerts.at(-1), null)
  await mp.tap('wf-approve')
  await mp.tap('wf-submit')
  await mp.see('请先填写：备注')
  assert.equal(api.acts.length, 0)
  await mp.tap('wf-return')
  await until('关面板重填备注', () => !mp.has('sheet'))
  mp.fire('input-note', 'input', { value: '重新填写的备注' })
  await mp.tap('wf-approve')
  await mp.tap('wf-submit')
  await until('确认后提交', () => api.acts.length === 1)
  await mp.at('index')
  assert.equal(api.acts.length, 1)
  assert.deepEqual(api.acts[0].form, { note: '重新填写的备注' })
  assert.equal(api.draft(), null)
})

const finish = { id: 'finish', name: '办结', style: 'primary', target: 'next', validate: true, opinion: 'optional', businessStatus: '待验收' }
const cancel = { id: 'stop', name: '取消办理', style: 'danger', target: 'cancel', validate: false, opinion: 'required' }

async function customCase({ buttons = [cancel, finish], message = false, sum = false, media } = {}) {
  const api = createFakeApi()
  api.workflow.buttons = buttons
  const state = { attempts: [], fail: 0, readFailure: 0 }
  const handle = api.handle
  const path = '/api/v1/sys/workflow/instances/' + api.ids.workflow
  const failure = (code) => ({
    status: code, cookies: [], text: JSON.stringify({ code, msg: '服务端拒绝' + code, data: code === 400 ? state.fields ?? { note: '备注格式不符' } : null }),
  })
  api.handle = req => {
    if (req.path === path + '/actions') {
      state.attempts.push(JSON.parse(req.body))
      if (state.fail) return failure(state.fail)
    }
    if (req.path === path && state.readFailure) return failure(state.readFailure)
    const result = handle(req)
    if (req.file) {
      if (media) {
        const body = JSON.parse(result.text)
        body.data.id += String(api.uploads.length)
        result.text = JSON.stringify(body)
      }
      return { ...(state.uploadFailure ? failure(503) : result), gate: state.upload?.promise }
    }
    if (req.path !== path || result.status !== 200) return result
    const body = JSON.parse(result.text)
    const d = body.data
    d.form_schema.fields.push(
      { id: 'proof', type: 'attachment', label: '凭证', widget: media ? 'image' : undefined },
      { id: 'secret', type: 'text', label: '内部字段' },
      { id: 'extra', type: 'text', label: '附加', visibleWhen: { var: 'note', op: 'eq', value: 'show' } },
    )
    if (sum) {
      d.form_schema.fields.push(
        { id: 'rows', type: 'table', label: '明细', columns: [{ id: 'amt', type: 'amount', label: '金额' }] },
        { id: 'total', type: 'amount', label: '合计', calc: { kind: 'sum', field: 'rows', column: 'amt' } },
      )
      Object.assign(d.field_perms, { rows: 'editable', total: 'readonly' })
      d.form_data.rows = [{ amt: '123.45' }, { amt: '6.78' }]
    }
    Object.assign(d.field_perms, { proof: 'editable', extra: 'editable', secret: 'hidden' })
    if (state.proofReadonly) d.field_perms.proof = 'readonly'
    if (state.daysReadonly) d.field_perms.days = 'readonly'
    if (state.readonly) d.field_perms.note = 'readonly'
    return { ...result, text: JSON.stringify(body), gate: state.read?.promise }
  }
  const mp = boot({ api, storage: new Map(), media })
  await until('登录表单', () => mp.has('login'))
  mp.fire('username', 'input', { value: 'admin' })
  mp.fire('password', 'input', { value: 'right' })
  await mp.tap('login')
  await mp.at('index')
  if (message) {
    mp.go('/pages/notifications/index')
    await mp.see('请办理：出差；补充说明：周三前确认')
    await mp.tap('n-93')
    await until('催办消息已读', () => api.workflow.notifyRead)
  } else {
    await mp.tap('wf-todo')
    await mp.tap('wf-' + api.ids.workflow)
  }
  await mp.at('workflow-detail')
  if (!buttons) {
    await until('普通审批', () => mp.has('wf-approve'))
    return { api, mp, state }
  }
  await until('主操作', () => mp.has('wf-custom-finish'))
  assert.ok(!mp.has('wf-approve') && !mp.has('wf-reject'))
  const input = (id, value) => mp.fire('input-' + id, 'input', { value })
  const open = async () => {
    input('note', '本次编辑')
    await mp.tap('wf-custom-finish')
    await until('弹出确认', () => mp.has('wf-submit'))
  }
  const hide = async () => {
    mp.hide()
    await until('后台隐藏表单', () => !mp.has('field-note'))
  }
  return { api, mp, state, input, open, hide }
}

test('业务办理：待办、必填定位、条件隐藏、禁止意见、连点只发一次并只返回一层', async () => {
  const { api, mp, input } = await customCase({ buttons: [{ ...finish, opinion: 'none' }] })
  await mp.tap('wf-custom-finish')
  await until('字段标红并滚动', () => mp.has('error-note') && mp.scrolls[0] === '#field-note')
  assert.ok(!mp.has('sheet') && !api.acts.length)
  input('note', 'show')
  await until('联动显示', () => mp.has('input-extra'))
  input('extra', '不能带')
  input('note', 'hide')
  await until('条件隐藏', () => !mp.has('field-extra'))
  await mp.tap('wf-custom-finish')
  await mp.see('待验收')
  assert.ok(!mp.has('sheet-close'))
  await mp.tap('wf-return')
  await until('返回不提交且保留编辑', () => !mp.has('sheet') && !api.acts.length && !mp.has('input-extra'))
  await mp.tap('wf-custom-finish')
  await until('保留必填项后可以重新打开', () => mp.has('wf-submit'))
  assert.ok(!mp.has('wf-opinion'))
  await mp.tap('wf-submit')
  mp.fire('wf-submit', 'tap')
  await mp.at('workflow')
  assert.equal(api.acts.length, 1)
  assert.deepEqual(api.acts[0], { action: 'custom', task_id: '9', action_id: 'finish', key: api.acts[0].key, form: { note: 'hide' } })
})

test('业务办理：消息进详情、上传中禁止校验，危险操作二次确认、必填意见和完全省略 form', async () => {
  const { api, mp, state, input } = await customCase({ message: true })
  state.upload = Promise.withResolvers()
  input('note', '不提交')
  await mp.tap('file-add-proof')
  await until('限速上传', () => api.uploads.length === 1 && mp.classes('wf-custom-finish').includes('btn-disabled'))
  await mp.tap('wf-more')
  await until('更多面板有关闭按钮', () => mp.has('sheet-close'))
  await mp.tap('wf-custom-stop')
  await mp.see('不会提交本次表单修改')
  await mp.see('终止流程')
  assert.match(mp.classes('wf-submit'), /btn-danger/)
  mp.fire('wf-opinion', 'input', { value: '   ' })
  mp.fire('wf-submit', 'tap')
  assert.equal(state.attempts.length, 0)
  mp.fire('wf-opinion', 'input', { value: '  无需继续  ' })
  await mp.tap('wf-submit')
  await mp.at('notifications')
  state.upload.resolve()
  assert.deepEqual(api.acts[0], { action: 'custom', task_id: '9', action_id: 'stop', key: api.acts[0].key, opinion: '无需继续' })
})

test('业务办理：400 挂到字段，前后台保留编辑，401 续期重放原键，成功丢回复由记录确认', async () => {
  const { api, mp, state, open, hide } = await customCase()
  await open()
  state.fail = 400
  await mp.tap('wf-submit')
  await mp.see('备注格式不符')
  assert.ok(mp.has('error-note'))
  assert.ok(!mp.toasts.some(t => t.includes('未显示')))
  await hide()
  state.read = Promise.withResolvers()
  mp.show()
  assert.ok(!mp.has('input-note'))
  state.read.resolve()
  await until('重验', () => mp.has('input-note'))
  await mp.tap('wf-custom-finish')
  state.fail = 0
  api.expireToken()
  api.loseNextReply()
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.equal(state.attempts.length, 3)
  assert.notEqual(state.attempts[0].key, state.attempts[1].key)
  assert.deepEqual(state.attempts[1], state.attempts[2])
  assert.equal(api.acts.length, 1)
  assert.deepEqual(api.acts[0].form, { note: '本次编辑' })
})

test('业务办理：提交与重取都失败仍保留面板、表单与意见，原键重试', async () => {
  const { api, mp, state, open } = await customCase()
  await open()
  mp.fire('wf-opinion', 'input', { value: '已检查' })
  state.fail = state.readFailure = 503
  await mp.tap('wf-submit')
  await mp.see('未收到办理结果')
  assert.ok(mp.has('sheet') && mp.has('wf-opinion'))
  state.fail = state.readFailure = 0
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.equal(state.attempts.length, 2)
  assert.deepEqual(state.attempts[0], state.attempts[1])
  assert.equal(api.acts.length, 1)
  assert.equal(api.acts[0].opinion, '已检查')
  assert.deepEqual(api.acts[0].form, { note: '本次编辑' })
})

for (const status of [403, 404, 409]) test('业务办理：失权或改派 ' + status + ' 禁止再提交', async () => {
  const { api, mp, state, open } = await customCase()
  await open()
  mp.fire('wf-opinion', 'input', { value: '旧意见' })
  state.fail = status
  api.workflow.task = '10'
  await mp.tap('wf-submit')
  await mp.see('服务端拒绝' + status)
  // 409 的错误文案和重取后的任务分别更新，等面板切到失效状态再检查控件。
  if (status === 409) await mp.see('操作不可用')
  assert.ok(!mp.has('wf-submit') && !mp.has('wf-opinion'))
  if (status !== 409) assert.ok(!mp.has('sheet') && !mp.has('input-note'))
  assert.equal(state.attempts.length, 1)
  assert.equal(api.acts.length, 0)
  assert.equal(mp.alerts.at(-1), null)
  if (mp.has('sheet')) await mp.tap('sheet-mask')
  await mp.tap('nav-back')
  await mp.at('workflow')
})

test('业务办理：后台重验换任务，重挂期间不重复选，迟到的附件和旧编辑不进入新任务', async () => {
  const { api, mp, state, input, hide, open } = await customCase()
  state.upload = Promise.withResolvers()
  input('note', '旧任务')
  await mp.tap('file-add-proof')
  await until('上传开始', () => api.uploads.length === 1)
  await hide()
  api.workflow.task = '10'
  mp.show()
  await until('任务重新加载', () => mp.has('input-note'))
  assert.match(mp.classes('file-add-proof'), /btn-busy/)
  mp.fire('file-add-proof', 'tap')
  assert.equal(api.uploads.length, 1)
  state.upload.resolve()
  await mp.tap('wf-custom-finish')
  await until('旧值已清空', () => mp.has('error-note'))
  await open()
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.equal(api.acts[0].task_id, '10')
  assert.deepEqual(api.acts[0].form, { note: '本次编辑' })
})

test('业务办理：未知去向只提示更新，禁用业务按钮且不冒充普通同意', async () => {
  const { mp, state } = await customCase({ buttons: [{ ...finish, target: 'future' }] })
  await mp.see('请更新客户端')
  assert.match(mp.classes('wf-custom-finish'), /btn-disabled/)
  mp.fire('wf-custom-finish', 'tap')
  assert.ok(!mp.has('sheet') && state.attempts.length === 0)
})

test('业务办理：后台重验失败不能照旧权限提交', async () => {
  const { mp, state, open, hide } = await customCase()
  await open()
  await hide()
  state.readFailure = 503
  mp.show()
  await mp.see('审批单打不开')
  assert.match(mp.classes('wf-submit'), /btn-disabled/)
  mp.fire('wf-submit', 'tap')
  assert.equal(state.attempts.length, 0)
})

test('业务办理：409 后重取失败不能提交', async () => {
  const { mp, state, open } = await customCase()
  await open()
  state.fail = 409
  state.readFailure = 503
  await mp.tap('wf-submit')
  await mp.see('服务端拒绝409')
  assert.match(mp.classes('wf-submit'), /btn-disabled/)
  assert.equal(state.attempts.length, 1)
})

test('业务办理：结果不明且重验失败时修改意见不能用旧权限发送新请求', async () => {
  const { mp, state, open } = await customCase()
  await open()
  state.fail = state.readFailure = 503
  await mp.tap('wf-submit')
  await mp.see('未收到办理结果')
  mp.fire('wf-opinion', 'input', { value: '新意见' })
  await until('不同请求禁用', () => mp.classes('wf-submit').includes('btn-disabled'))
  mp.fire('wf-submit', 'tap')
  assert.equal(state.attempts.length, 1)
})

test('业务办理：未知的次要按钮不阻断其他操作的编辑，连点只上传一次', async () => {
  const { api, mp, state, open } = await customCase({ buttons: [finish, { ...cancel, target: 'future' }] })
  state.upload = Promise.withResolvers()
  await mp.tap('file-add-proof')
  mp.fire('file-add-proof', 'tap')
  await until('开始上传', () => api.uploads.length > 0)
  state.upload.resolve()
  await open()
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.equal(api.uploads.length, 1)
  assert.equal(api.acts[0].form.note, '本次编辑')
  assert.equal(api.acts[0].form.proof.length, 1)
})

test('普通审批：待办列表延迟 2 秒，详情先刷新后手动关闭面板仍返回列表', async () => {
  const { api, mp } = await customCase({ buttons: null })
  const handle = api.handle
  let waiting = false
  api.handle = req => {
    const result = handle(req)
    if (!req.path.startsWith('/api/v1/sys/workflow/inbox/todo')) return result
    waiting = true
    return { ...result, gate: new Promise(resolve => setTimeout(() => {
      waiting = false
      resolve()
    }, 2000)) }
  }
  await until('备注可填', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '同意出差' })
  await mp.tap('wf-approve')
  api.workflow.task = null
  await mp.tap('wf-submit')
  await mp.see('任务已变化，请重新查看。')
  await mp.tap('sheet-close')
  await until('面板已关闭', () => !mp.has('sheet'))
  assert.ok(waiting, '必须在待办列表刷新完成前关闭面板')
  await mp.at('workflow')
  await mp.see('没有待你审批的单子')
  assert.equal(api.acts.length, 1)
})

test('普通审批：400 后修改字段再开面板保留意见，换任务清除旧意见', async () => {
  const { api, mp, state } = await customCase({ buttons: null })
  mp.fire('input-note', 'input', { value: '初稿' })
  await mp.tap('wf-approve')
  await until('意见框', () => mp.has('wf-opinion'))
  assert.ok(!mp.has('sheet-close'))
  mp.fire('wf-opinion', 'input', { value: '仅限原任务' })
  state.fail = 400
  await mp.tap('wf-submit')
  await mp.see('备注格式不符')
  await until('重验后可修改备注', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '修订' })
  await mp.tap('wf-approve')
  await mp.tap('wf-submit')
  // 400 后会重验详情，期间也会卸载输入框。等它重新出现再 hide，
  // 否则会把重验误当成隐藏完成，hide / show 在同一轮被合并，根本没有重取新任务。
  await until('再次拒绝并重验完成', () => state.attempts.length === 2 && !mp.has('sheet') && mp.has('input-note'))
  assert.equal(state.attempts[1].opinion, '仅限原任务')
  api.workflow.task = '10'
  mp.hide()
  await until('隐藏', () => !mp.has('input-note'))
  mp.show()
  await until('新任务', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '新内容' })
  state.fail = 0
  await mp.tap('wf-approve')
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.equal(api.acts[0].opinion, undefined)
})

test('业务办理：编译产物能渲染明细金额合计', async () => {
  const { mp } = await customCase({ sum: true })
  await mp.see('130.23')
})

test('改派后提交被拒，待办和角标刷新，详情只重取一次', async () => {
  const { api, mp, state, open } = await customCase()
  await open()
  const before = api.calls.length
  state.fail = 409
  api.workflow.task = '10'
  await mp.tap('wf-submit')
  await mp.see('服务端拒绝409')
  const gets = api.calls.slice(before).map(c => c.route).filter(r => r.startsWith('GET /api/v1/sys/workflow/'))
  assert.ok(gets.includes('GET /api/v1/sys/workflow/inbox/todo'))
  assert.ok(gets.includes('GET /api/v1/sys/workflow/inbox/counts'))
  assert.equal(gets.filter(r => r.endsWith('/instances/' + api.ids.workflow)).length, 1)
})

test('后台上传失败后，重挂的表单仍显示错误，换任务后清除', async () => {
  const { api, mp, state, hide } = await customCase()
  state.upload = Promise.withResolvers()
  state.uploadFailure = true
  await mp.tap('file-add-proof')
  await until('上传开始', () => api.uploads.length === 1)
  await hide()
  state.upload.resolve()
  mp.show()
  await mp.see('服务端拒绝503')
  await hide()
  api.workflow.task = '10'
  mp.show()
  await until('新任务显示', () => mp.has('file-add-proof'))
  assert.ok(!mp.text().includes('服务端拒绝503'))
})

for (const mixed of [false, true]) {
  test(`业务办理：400 的隐藏、条件不成立和缺失字段只给通用提示${mixed ? '，可见错误仍标红定位' : ''}`, async () => {
    const { mp, state, open, input } = await customCase()
    await open()
    state.fail = 400
    state.fields = { extra: '内部错误一', secret: '内部错误二', absent: '内部错误三' }
    if (mixed) state.fields.note = '备注格式不符'
    await mp.tap('wf-submit')
    await until('通用提示', () => mp.toasts.includes('有未显示的表单项校验失败，请刷新后重试。') && !mp.has('wf-submit'))
    if (mixed) {
      await mp.see('备注格式不符')
      await until('定位到可见字段', () => mp.has('error-note') && mp.scrolls[0] === '#field-note')
    } else {
      assert.deepEqual(mp.scrolls, [])
    }
    assert.doesNotMatch(mp.text() + mp.toasts.join(''), /内部|附加|extra|secret|absent/)
    await until('重验后可修改备注', () => mp.has('input-note'))
    input('note', 'show')
    await until('条件变化显示附加字段', () => mp.has('input-extra'))
    assert.ok(!mp.has('error-extra'))
  })
}

test('换任务后旧上传才失败，新表单没有旧错误', async () => {
  const { api, mp, state, hide } = await customCase()
  state.upload = Promise.withResolvers()
  state.uploadFailure = true
  await mp.tap('file-add-proof')
  await until('上传开始', () => api.uploads.length === 1)
  await hide()
  api.workflow.task = '10'
  mp.show()
  await until('新任务显示，旧上传仍在进行', () => mp.classes('file-add-proof').includes('btn-busy'))
  state.upload.resolve()
  await until('上传结束', () => mp.has('file-add-proof') && !mp.classes('file-add-proof').includes('btn-busy'))
  assert.doesNotMatch(mp.text() + mp.toasts.join(''), /服务端拒绝503/)
})

async function inboxCase(count = 2, continuous = true, supportsAlert = true, media) {
  const api = createFakeApi()
  const storage = new Map()
  api.inbox.rows = Array.from({ length: count }, (_, i) => ({
    id: String(100 + i), task_id: String(500 + i), title: '采购申请' + (i + 1), summary: '项目' + (i + 1),
    definition_name: '采购', initiator_name: '员工甲', status: 'running', arrived_time: '2026-12-01T00:00:00Z',
  }))
  const mp = boot({ api, storage, supportsAlert, media })
  await login(mp)
  await mp.tap('wf-todo')
  await until('搜索框', () => mp.has('wf-search'))
  if (continuous) {
    await mp.tap('wf-continuous')
    await until('记住开关', () => storage.get('admin.workflow.continuous') === '1' && mp.node('wf-continuous').includes('"ariaChecked":true'))
  }
  const search = value => mp.fire('wf-search', 'input', { value })
  const submit = async () => {
    await until('表单', () => mp.has('input-note'))
    mp.fire('input-note', 'input', { value: '上张备注' })
    await mp.tap('wf-approve')
    await until('意见框', () => mp.has('wf-opinion'))
    mp.fire('wf-opinion', 'input', { value: '上张意见' })
    await mp.tap('wf-submit')
    mp.fire('wf-submit', 'tap')
  }
  return { api, mp, storage, search, submit }
}

test('四栏搜索第 21 条标题与摘要，旧响应不覆盖，清空恢复，返回保留关键词，翻页插单去重', async () => {
  const { api, mp, search } = await inboxCase(21, false)
  assert.ok(!mp.has('wf-120'))
  const slow = Promise.withResolvers()
  api.inbox.delays.set('项目1', slow.promise)
  search('项目1')
  await until('慢搜索已发出', () => api.inbox.requests.some(r => r.keyword === '项目1'))
  search('采购申请2')
  search('  采购申请21  ')
  await mp.see('采购申请21')
  slow.resolve()
  await until('新词唯一', () => !mp.has('wf-100') && mp.has('wf-120'))
  assert.ok(!api.inbox.requests.some(r => r.keyword === '采购申请2'))
  await mp.tap('wf-120')
  await mp.tap('nav-back')
  await mp.at('workflow')
  assert.match(mp.node('wf-search'), /采购申请21/)
  search('项目21')
  for (const tab of ['todo', 'done', 'initiated', 'cc']) {
    await mp.tap('tab-' + tab)
    await until(tab, () => api.inbox.requests.some(r => r.tab === tab && r.keyword === '项目21' && r.number === 1))
    await mp.see('采购申请21')
    assert.equal(mp.has('wf-continuous'), tab === 'todo')
  }
  await mp.tap('tab-todo')
  search('')
  await mp.see('采购申请1')
  api.inbox.rows.unshift({ ...api.inbox.rows[0], id: '800', task_id: '800' })
  mp.bottom()
  await mp.see('采购申请21')
  assert.equal(mp.text().split('采购申请20').length, 2)
  assert.equal(mp.scrolls.length, 0)
})

test('审批搜索区分空数据、未命中和断网，可重试', async () => {
  const { api, mp, search } = await inboxCase(0, false)
  await mp.see('没有待你审批的单子')
  search('无匹配')
  await mp.see('没有搜到匹配的审批单')
  api.inbox.offline = true
  search('网络')
  await mp.see('审批单拉取失败')
  assert.doesNotMatch(mp.text(), /没有搜到/)
  api.inbox.offline = false
  mp.retry()
  await mp.see('没有搜到匹配的审批单')
})

test('连续办理只提交一次，下一张无旧意见和表单，替换详情后返回列表', async () => {
  const { api, mp, search, submit } = await inboxCase(3)
  api.inbox.rows[1].title = '其他流程'
  search('采购')
  await until('关键词生效', () => mp.has('wf-100') && !mp.has('wf-101'))
  await mp.tap('wf-100')
  await submit()
  await mp.see('采购申请3')
  assert.equal(api.acts.length, 1)
  assert.ok(mp.alerts.includes('还有内容没提交'))
  assert.equal(mp.alerts.at(-1), null)
  assert.equal(api.acts[0].opinion, '上张意见')
  assert.equal(api.acts[0].form.note, '上张备注')
  assert.doesNotMatch(mp.node('input-note'), /上张备注/)
  await mp.tap('wf-approve')
  await until('意见框', () => mp.has('wf-opinion'))
  assert.doesNotMatch(mp.node('wf-opinion'), /上张意见/)
  await mp.tap('sheet-mask')
  await mp.tap('nav-back')
  await mp.at('workflow')
  assert.match(mp.node('wf-search'), /采购/)
})

test('提交已成功但面板还没卸载时的第二次点击不能再次提交', async () => {
  const { api, mp } = await inboxCase()
  await mp.tap('wf-100')
  await until('表单', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '确认一次' })
  await mp.tap('wf-approve')
  api.inbox.immediate = true
  let repeated = false
  mp.onToast(title => {
    if (title !== '已同意' || repeated) return
    repeated = true
    queueMicrotask(() => mp.fire('wf-submit', 'tap'))
  })
  await mp.tap('wf-submit')
  await mp.see('采购申请2')
  assert.ok(repeated)
  assert.equal(api.acts.length, 1)
})

test('连续办理同一单号的新任务时清空修改，返回时不再询问', async () => {
  const { api, mp, submit } = await inboxCase(1)
  const first = api.inbox.rows[0]
  api.inbox.after = () => api.inbox.rows.push({ ...first, task_id: '900', title: '第二个任务' })
  await mp.tap('wf-100')
  await mp.at('workflow-detail')
  const original = mp.page()
  await submit()
  await until('进入新任务', () => mp.page() !== original && mp.text().includes('第二个任务') && mp.has('input-note') && mp.alerts.at(-1) === null)
  assert.doesNotMatch(mp.node('input-note'), /上张备注/)
  await mp.tap('wf-approve')
  await until('新任务意见框', () => mp.has('wf-opinion'))
  assert.doesNotMatch(mp.node('wf-opinion'), /上张意见/)
  await mp.tap('wf-return')
  await until('收起面板', () => !mp.has('sheet'))
  await mp.tap('nav-back')
  await mp.at('workflow')
  assert.equal(api.acts.length, 1)
})

test('连办等待复核时手动返回并打开其他单，迟到的结果不能替换新详情', async () => {
  const { api, mp, submit } = await inboxCase(3)
  const gate = Promise.withResolvers()
  const handle = api.handle
  api.handle = req => {
    const result = handle(req)
    return req.path.endsWith('/instances/101') ? { ...result, gate: gate.promise } : result
  }
  await mp.tap('wf-100')
  await submit()
  await until('复核第二张', () => api.calls.some(c => c.route.endsWith('/instances/101')))
  await mp.tap('nav-back')
  await mp.at('workflow')
  await mp.tap('wf-102')
  await mp.see('采购申请3')
  gate.resolve()
  await mp.tap('wf-approve')
  await until('第三张意见框', () => mp.has('wf-opinion'))
  assert.match(mp.text(), /采购申请3/)
  assert.equal(api.calls.filter(c => c.route.endsWith('/instances/101')).length, 1)
  assert.equal(api.acts.length, 1)
})

for (const mode of ['关闭', '末张', '改派', '列表失败']) {
  test('连续办理停在列表：' + mode, async () => {
    const { api, mp, submit } = await inboxCase(mode === '末张' ? 1 : 2, mode !== '关闭')
    if (mode === '改派') api.inbox.reassigned.add('101')
    if (mode === '列表失败') api.inbox.after = () => { api.inbox.offline = true }
    await mp.tap('wf-100')
    await submit()
    await mp.at('workflow')
    assert.equal(api.acts.length, 1)
    if (mode === '末张') assert.ok(mp.toasts.includes('当前待办已全部办完'))
    if (mode === '改派') assert.ok(mp.toasts.includes('任务已变化，请重新查看。'))
    if (mode === '列表失败') assert.ok(mp.toasts.includes('无法获取下一张待办，请刷新列表'))
    if (mode === '关闭') assert.ok(!api.calls.some(c => c.route.endsWith('/instances/101')))
  })
}

async function keepEditing(mp) {
  await mp.tap('nav-back')
  await mp.see('还有内容没提交')
  await mp.see('放弃并离开')
  await mp.see('继续填写')
  await mp.tap('wf-return')
  await until('继续填写留在原页', () => !mp.has('sheet') && mp.route() === 'pages/workflow-detail/index')
}

test('离开确认：未改动不问；改表单后继续填写，再改回原值直接返回', async () => {
  const { mp } = await inboxCase()
  await mp.tap('wf-100')
  await mp.tap('nav-back')
  await mp.at('workflow')
  assert.deepEqual(mp.alerts, [])
  await mp.tap('wf-100')
  await until('表单', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '保留备注' })
  await until('启用系统返回提醒', () => mp.alerts.at(-1) === '还有内容没提交')
  await keepEditing(mp)
  assert.match(mp.node('input-note'), /保留备注/)
  mp.fire('input-note', 'input', { value: '' })
  await until('取消系统返回提醒', () => mp.alerts.at(-1) === null)
  await mp.tap('nav-back')
  await mp.at('workflow')
})

for (const supported of [true, false]) test('离开确认：面板保留意见，放弃只退一层，再进为空，原生支持=' + supported, async () => {
  const { mp } = await inboxCase(2, true, supported)
  await mp.tap('wf-100')
  await mp.tap('wf-approve')
  await until('意见框', () => mp.has('wf-opinion'))
  mp.fire('wf-opinion', 'input', { value: '保留意见' })
  await mp.tap('wf-return')
  await until('关面板', () => !mp.has('sheet'))
  await keepEditing(mp)
  await mp.tap('wf-approve')
  await until('保留意见', () => mp.has('wf-opinion') && mp.node('wf-opinion').includes('保留意见'))
  await mp.tap('wf-return')
  await until('收起面板', () => !mp.has('sheet'))
  await mp.tap('nav-back')
  await mp.see('放弃并离开')
  await mp.tap('wf-submit')
  await mp.at('workflow')
  if (supported) assert.equal(mp.alerts.at(-1), null)
  else assert.deepEqual(mp.alerts, [])
  await mp.tap('wf-100')
  await mp.tap('wf-approve')
  await until('重新打开意见框', () => mp.has('wf-opinion'))
  assert.doesNotMatch(mp.node('wf-opinion'), /保留意见/)
})

test('离开确认：正在传和已传的附件都算修改，移除后直接返回', async () => {
  const { api, mp, state } = await customCase()
  state.upload = Promise.withResolvers()
  await mp.tap('file-add-proof')
  await until('上传中', () => api.uploads.length === 1)
  await keepEditing(mp)
  state.upload.resolve()
  await mp.see('病假条.pdf')
  await keepEditing(mp)
  await mp.tap('file-del-' + api.ids.upload)
  await until('已清除附件', () => mp.alerts.at(-1) === null)
  await mp.tap('nav-back')
  await mp.at('workflow')
})

test('离开确认：转交选人按动作保留，重新打开仍可提交', async () => {
  const { api, mp } = await inboxCase()
  api.workflow.capabilities = ['approve', 'transfer'].map(action => ({ action, enabled: true }))
  await mp.tap('wf-100')
  const open = async () => { await mp.tap('wf-more'); await mp.tap('more-transfer') }
  await open()
  await mp.tap('wf-users')
  await mp.tap('pick-' + api.ids.user)
  await mp.see('李四')
  await mp.tap('wf-return')
  await until('关面板', () => !mp.has('sheet'))
  await keepEditing(mp)
  await open()
  await mp.see('李四')
  await mp.tap('wf-submit')
  await mp.see('采购申请2')
  assert.deepEqual(api.acts[0].target_user_ids, [api.ids.user])
  assert.doesNotMatch(mp.text(), /李四/)
})

test('离开确认：提交结果不明不跳转，关闭面板后仍确认并保留编辑', async () => {
  const { mp, state, open } = await customCase()
  await open()
  mp.fire('wf-opinion', 'input', { value: '尚未确认' })
  state.fail = 503
  await mp.tap('wf-submit')
  await mp.see('未收到办理结果')
  await mp.tap('wf-return')
  await until('关面板', () => !mp.has('sheet'))
  await keepEditing(mp)
  assert.equal(state.attempts.length, 1)
  assert.match(mp.node('input-note'), /本次编辑/)
  await mp.tap('wf-custom-finish')
  await until('保留未确认意见', () => mp.has('wf-opinion') && mp.node('wf-opinion').includes('尚未确认'))
})

test('离开确认：改派清除在途上传和旧编辑，显示任务变化，不再拦截返回', async () => {
  const { api, mp, input, state, hide } = await customCase()
  input('note', '旧编辑')
  state.upload = Promise.withResolvers()
  await mp.tap('file-add-proof')
  await until('在途附件', () => api.uploads.length === 1)
  await hide()
  api.workflow.task = '10'
  mp.show()
  await mp.see('任务已变化，请重新查看。')
  assert.doesNotMatch(mp.node('input-note'), /旧编辑/)
  assert.equal(mp.alerts.at(-1), null)
  await mp.tap('nav-back')
  await mp.at('workflow')
  state.upload.resolve()
})

test('连续办理与离开确认：免校验成功自动进下一张，上一张在途附件不能落入新任务', async () => {
  const { api, mp } = await inboxCase()
  api.inbox.upload = Promise.withResolvers()
  api.workflow.buttons = [cancel, finish]
  await mp.tap('wf-100')
  await mp.tap('file-add-proof')
  await until('上传中', () => api.uploads.length === 1 && mp.alerts.at(-1) === '还有内容没提交')
  await mp.tap('wf-more')
  await mp.tap('wf-custom-stop')
  await until('意见框', () => mp.has('wf-opinion'))
  mp.fire('wf-opinion', 'input', { value: '停止办理' })
  await mp.tap('wf-submit')
  await mp.see('采购申请2')
  api.inbox.upload.resolve()
  await until('下一张附件可选', () => mp.has('file-add-proof') && !mp.classes('file-add-proof').includes('btn-busy'))
  assert.equal(mp.alerts.at(-1), null)
  assert.doesNotMatch(mp.text(), /病假条|停止办理|还有内容没提交/)
  await mp.tap('nav-back')
  await mp.at('workflow')
})

test('离开确认：换账号回同一单清空编辑，不拦登出，不在本机保存意见', async () => {
  const { api, mp, storage } = await inboxCase()
  await mp.tap('wf-100')
  await until('表单', () => mp.has('input-note'))
  mp.fire('input-note', 'input', { value: '账号一编辑' })
  await until('离开提醒', () => mp.alerts.at(-1) === '还有内容没提交')
  mp.go('/pages/me/index')
  await mp.tap('logout')
  await mp.at('login')
  await enterCredentials(mp, 'second')
  await until('新账号已登录并返回原页面', () => api.user().username === 'second' && mp.route() !== 'pages/login/index')
  mp.go('/pages/workflow/index')
  await mp.tap('wf-100')
  await until('新账号表单', () => mp.has('input-note'))
  assert.doesNotMatch(mp.node('input-note') + JSON.stringify([...storage]), /账号一编辑/)
  assert.equal(mp.alerts.at(-1), null)
  await mp.tap('nav-back')
  await mp.at('workflow')
})

test('离开确认：同一任务的字段权限收回，丢弃编辑并解除拦截', async () => {
  const { mp, state, input, hide } = await customCase()
  input('note', '只属于本次编辑')
  await until('启用提醒', () => mp.alerts.at(-1) === '还有内容没提交')
  await hide()
  state.readonly = true
  mp.show()
  await mp.see('任务已变化，请重新查看。')
  assert.ok(!mp.has('input-note'))
  assert.doesNotMatch(mp.text(), /只属于本次编辑/)
  assert.equal(mp.alerts.at(-1), null)
  await mp.tap('nav-back')
  await mp.at('workflow')
})

for (const code of [403, 409, 503]) test('连续办理：失败 ' + code + ' 留在原详情且连点只有一个请求', async () => {
  const { api, mp, submit } = await inboxCase()
  api.inbox.failure = code
  await mp.tap('wf-100')
  await submit()
  await mp.see('办理失败')
  if (code === 403) assert.ok(!mp.has('input-note'))
  else assert.equal(api.calls.filter(c => c.route.endsWith('/instances/100')).length, 2)
  await until('请求已结束', () => !mp.has('wf-submit') || !mp.classes('wf-submit').includes('btn-busy'))
  assert.equal(mp.route(), 'pages/workflow-detail/index')
  assert.equal(api.acts.length, 1)
  assert.ok(!api.calls.some(c => c.route.endsWith('/instances/101')))
})

for (const explicit of [false, true]) test('管理员改派：' + (explicit ? '选中的待办消失' : '唯一待办被替换') + '后清除旧选人，重新选择才能提交', async () => {
  const { api, mp } = await inboxCase()
  let tasks = explicit ? ['700', '701'] : ['700']
  const handle = api.handle
  api.handle = req => {
    const result = handle(req)
    if (req.method !== 'GET' || !req.path.endsWith('/instances/100')) return result
    const body = JSON.parse(result.text)
    const d = body.data
    d.my_task_id = null
    d.capabilities = [{ action: 'reassign', enabled: true }]
    d.instance.title = '当前待办' + tasks.join('-')
    d.tasks = tasks.map(id => ({ ...d.tasks[0], id, assignee_name: '办理人' + id }))
    return { ...result, text: JSON.stringify(body) }
  }
  await mp.tap('wf-100')
  const open = async () => { await mp.tap('wf-more'); await mp.tap('more-reassign'); await until('改给', () => mp.has('wf-users')) }
  const pick = async () => { await mp.tap('wf-users'); await mp.tap('pick-' + api.ids.user); await mp.see('李四') }
  await open()
  assert.ok(!mp.alerts.at(-1), '默认任务不是用户修改')
  if (explicit) mp.tapChoice('办理人700')
  await pick()
  await until('已选人', () => mp.alerts.at(-1) === '还有内容没提交')
  if (!explicit) {
    await mp.tap('wf-return')
    await until('关闭改派面板', () => !mp.has('sheet'))
  }
  mp.hide()
  await until('后台暂停办理', () => JSON.stringify(mp.page().tree.root).includes('skeleton'))
  tasks = ['701']
  mp.show()
  await mp.see('当前待办701')
  assert.match(mp.text(), /任务已变化，请重新查看。/)
  await until('旧选人已清除', () => mp.alerts.at(-1) === null)
  assert.doesNotMatch(mp.text(), /李四/)
  if (mp.has('sheet')) await mp.tap('sheet-mask')
  await open()
  assert.match(mp.classes('wf-submit'), /btn-disabled/)
  assert.equal(api.acts.length, 0)
  await pick()
  await mp.tap('wf-submit')
  await until('只改派新任务', () => api.acts.length === 1)
  assert.equal(api.acts[0].task_id, '701')
  assert.deepEqual(api.acts[0].target_user_ids, [api.ids.user])
})

test('同一任务仅天数改只读，保留备注和离开提醒，恢复后不带旧天数', async () => {
  const { mp, state, input, hide } = await customCase()
  input('days', '27')
  input('note', '保留备注')
  await until('编辑两个字段', () => mp.node('input-days').includes('27') && mp.node('input-note').includes('保留备注'))
  await hide()
  state.daysReadonly = true
  mp.show()
  await until('天数只读', () => mp.has('input-note') && !mp.has('input-days'))
  assert.match(mp.node('input-note'), /保留备注/)
  assert.equal(mp.alerts.at(-1), '还有内容没提交')
  await hide()
  state.daysReadonly = false
  mp.show()
  await until('天数恢复', () => mp.has('input-days'))
  assert.doesNotMatch(mp.node('input-days'), /27/)
  assert.match(mp.node('input-note'), /保留备注/)
})

const jpeg = [255, 216, 255, 224]
const photo = (name, size, bytes = jpeg) => ({ tempFilePath: 'wxfile://tmp/' + name, size, bytes })
const mb = 1024 * 1024

test('图片字段：放弃 A 单后清理错名 JPEG，不影响 B 单同名照片在 401 续期后重传', async () => {
  const media = { chat: { path: 'wxfile://tmp/a', name: 'same.heic', size: 222, bytes: jpeg }, reads: [] }
  const { api, mp } = await inboxCase(2, false, true, media)
  const first = Promise.withResolvers()
  api.inbox.upload = { widget: 'image', promise: first.promise }
  await mp.tap('wf-100')
  await mp.tap('file-add-proof')
  await until('A 开始上传', () => api.uploads.length === 1)
  await mp.tap('nav-back')
  await mp.see('放弃并离开')
  await mp.tap('wf-submit')
  await mp.at('workflow')

  const second = Promise.withResolvers()
  api.inbox.upload = { widget: 'image', promise: second.promise }
  media.chat = { path: 'wxfile://tmp/b', name: 'same.jpg', size: 534, bytes: jpeg }
  await mp.tap('wf-101')
  await until('B 表单可用', () => mp.has('file-add-proof'))
  const refresh = api.refreshValue()
  api.expireToken()
  await mp.tap('file-add-proof')
  await until('B 首次上传，暂不返回 401', () => media.reads.length === 2)
  const [a, b] = media.reads
  first.resolve()
  await until('A 的副本已清理', () => !mp.files.has(a))
  const pending = mp.files.get(b)
  second.resolve()
  await until('B 上传结束', () => !mp.classes('file-add-proof').includes('btn-busy'))
  assert.ok(mp.has('file-del-' + api.ids.upload), mp.text())
  assert.notEqual(api.refreshValue(), refresh)
  assert.equal(pending, media.chat.path)
  assert.notEqual(a, b)
  assert.deepEqual(media.reads, [a, b, b])
  assert.deepEqual(api.uploads, ['same.jpg', 'same.jpg'])
  assert.equal(mp.files.size, 0)
})

test('图片字段：取消无错误，选图和拍照仅压缩大 JPEG，跳过不支持的图片并保留其它结果', async () => {
  const media = {
    cancel: true, calls: [], results: [{ size: 2 * mb, bytes: jpeg }],
    picked: [photo('camera.jpg', 8 * mb), photo('bad.bmp', 500, [66, 77]), photo('small.jpeg', 2 * mb)],
  }
  const { api, mp } = await customCase({ media })
  await mp.tap('file-add-proof')
  await until('已取消', () => !mp.classes('file-add-proof').includes('btn-busy'))
  assert.deepEqual(api.uploads, [])
  assert.doesNotMatch(mp.text(), /cancel|取消选图|未知错误/)
  media.cancel = false
  await mp.tap('file-add-proof')
  await mp.see('bad.bmp：仅支持 PNG、JPEG、WebP 和 GIF 图片')
  await mp.see('照片已转换或压缩后上传，需要原图请用附件字段')
  await until('两张都上传', () => api.uploads.length === 2 && !mp.classes('file-add-proof').includes('btn-busy'))
  assert.deepEqual(api.uploads, ['camera.jpg', 'small.jpeg'])
  assert.deepEqual(media.calls, [['wxfile://tmp/camera.jpg', 80, 4096]])
  assert.equal(mp.files.size, 0)
  await mp.tap('file-del-' + api.ids.upload + '1')
  await until('移除后提示消失', () => !mp.text().includes('照片已转换或压缩'))
})

test('图片字段：GIF 超限不转换，JPEG 两档超限或压缩结果格式错误时不上传', async () => {
  const media = {
    calls: [], results: [{ size: 7 * mb, bytes: jpeg }, { size: 6 * mb, bytes: jpeg }, { size: 100, bytes: [66, 77] }],
    picked: [photo('a.gif', 6 * mb, [71, 73, 70, 56, 57, 97]), photo('b.jpg', 8 * mb), photo('c.jpg', 8 * mb)],
  }
  const { api, mp } = await customCase({ media })
  await mp.tap('file-add-proof')
  await mp.see('a.gif：GIF 超过 5 MB，无法保留动画')
  await mp.see('b.jpg：压缩后仍超过 5 MB')
  await mp.see('c.jpg：图片处理失败，请换一张图片')
  assert.deepEqual(media.calls.map(c => c[2]), [4096, 2560, 4096])
  assert.deepEqual(api.uploads, [])
  assert.equal(mp.files.size, 0)
})

test('图片字段：压缩中锁住提交，改派后不发送文件并清理临时结果', async () => {
  const media = { picked: [photo('large.jpg', 8 * mb)], gate: Promise.withResolvers(), calls: [], results: [{ size: mb, bytes: jpeg }] }
  const { api, mp, hide } = await customCase({ media })
  await mp.tap('file-add-proof')
  await until('压缩中', () => media.calls.length && mp.classes('wf-custom-finish').includes('btn-disabled'))
  await hide()
  api.workflow.task = '10'
  mp.show()
  await until('新任务', () => mp.has('file-add-proof'))
  media.gate.resolve()
  await until('释放锁', () => !mp.classes('file-add-proof').includes('btn-busy'))
  assert.deepEqual(api.uploads, [])
  assert.equal(mp.files.size, 0)
  assert.doesNotMatch(mp.text(), /large.jpg|照片已转换或压缩/)
})

test('附件上传失败后只清除失权字段的文件名和错误，权限恢复后不回显', async () => {
  const { api, mp, state, hide, open } = await customCase()
  state.uploadFailure = true
  await mp.tap('file-add-proof')
  await mp.see('病假条.pdf：服务端拒绝503')
  await hide()
  state.daysReadonly = true
  mp.show()
  await mp.see('病假条.pdf：服务端拒绝503')
  await hide()
  state.proofReadonly = true
  mp.show()
  await until('凭证只读', () => mp.has('input-note') && !mp.has('file-add-proof'))
  await hide()
  state.proofReadonly = false
  mp.show()
  await until('恢复凭证编辑', () => mp.has('file-add-proof'))
  assert.doesNotMatch(mp.text(), /病假条|服务端拒绝503/)
  await open()
  await mp.tap('wf-submit')
  await mp.at('workflow')
  assert.deepEqual(api.acts[0].form, { note: '本次编辑' })
})

test('只收回附件权限，恢复后不接收旧上传，其他字段改只读不打断上传', async () => {
  for (const revokeProof of [true, false]) {
    const { mp, api, state, hide, open } = await customCase()
    state.upload = Promise.withResolvers()
    await mp.tap('file-add-proof')
    await until('附件上传中', () => api.uploads.length === 1 && mp.alerts.at(-1))
    await hide()
    state.proofReadonly = revokeProof
    state.daysReadonly = !revokeProof
    mp.show()
    await mp.see('任务已变化，请重新查看。')
    assert.equal(mp.alerts.at(-1), revokeProof ? null : '还有内容没提交')
    await hide()
    state.proofReadonly = state.daysReadonly = false
    mp.show()
    await until('恢复附件权限', () => mp.has('file-add-proof'))
    state.upload.resolve()
    await until('上传结束', () => !mp.classes('wf-custom-finish').includes('btn-disabled'))
    assert.equal(mp.has('file-del-' + api.ids.upload), !revokeProof)
    await open()
    await mp.tap('wf-submit')
    await mp.at('workflow')
    assert.deepEqual(api.acts[0].form, revokeProof ? { note: '本次编辑' } : { note: '本次编辑', proof: [api.ids.upload] })
  }
})
