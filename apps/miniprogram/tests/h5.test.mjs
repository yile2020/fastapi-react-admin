/**
 * H5 产物能不能真的渲染出来。
 *
 * 🔴 **「编译成功」不算数。** Taro 的 React 插件按 `version.startsWith('18')` 选挂载方式，没打补丁时在 React 19 下
 * 走的是已经删掉的 `ReactDOM.render`，又是可选调用：构建照样成功，打开是空白页，控制台没有任何报错。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom'

import { createFakeApi, until } from './fake-api.mjs'

const DIST = path.resolve(import.meta.dirname, '../dist/h5')

class DistLoader extends ResourceLoader {
  fetch(url) {
    return Promise.resolve(fs.readFileSync(path.join(DIST, new URL(url).pathname)))
  }
}

test('H5：打开不是白屏，没登录时停在登录表单', async () => {
  const api = createFakeApi()
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (e) => errors.push(e.message))

  const dom = new JSDOM(fs.readFileSync(path.join(DIST, 'index.html'), 'utf8'), {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    resources: new DistLoader(),
    virtualConsole,
    beforeParse(window) {
      Object.assign(window, { Request, Response, Headers, AbortController, queueMicrotask })
      window.matchMedia ??= () => ({ matches: false, addListener() {}, addEventListener() {} })
      window.fetch = async (input, init) => {
        const req = new Request(new URL(typeof input === 'string' ? input : input.url, 'http://localhost'), init ?? input)
        const res = api.handle({
          method: req.method,
          path: new URL(req.url).pathname,
          headers: Object.fromEntries(req.headers),
        })
        return new Response(res.text, { status: res.status })
      }
      // Node 的 Request 不收相对地址，浏览器收
      window.Request = class extends Request {
        constructor(input, init) {
          super(typeof input === 'string' ? new URL(input, 'http://localhost') : input, init)
        }
      }
    },
  })
  try {
    await until('登录按钮', () => dom.window.document.querySelector('#app #login'))
    assert.ok(dom.window.document.querySelector('#app #username'))
    assert.deepEqual(errors, [])
    assert.ok(api.calls.some((c) => c.route === 'POST /api/v1/auth/refresh'), '冷启动要先试一次静默恢复')
  } finally {
    dom.window.close()
  }
})
