// 构建 H5 后运行 node --test tests/workflow.browser.mjs，使用仓库 web 端安装的 Chromium。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'

import { createFakeApi } from './fake-api.mjs'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test')

test('H5 连办替换详情，放弃只退一层，重新编辑仍拦截，末张和普通提交回列表', async () => {
  const api = createFakeApi()
  api.inbox.rows = [99, 100, 101, 102].map(id => ({
    id: String(id), task_id: String(id + 400), title: '申请' + id, summary: '测试',
    definition_name: '采购', initiator_name: '员工甲', status: 'running', arrived_time: '2026-12-01T00:00:00Z',
  }))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(5000)
    await page.route('**/*', async route => {
      const req = route.request()
      const { pathname, search } = new URL(req.url())
      if (!pathname.startsWith('/api/')) {
        return route.fulfill({ path: path.join(import.meta.dirname, '../dist/h5', pathname === '/' ? 'index.html' : pathname) })
      }
      const res = api.handle({ method: req.method(), path: pathname + search, headers: req.headers(), body: req.postData() })
      await route.fulfill({ status: res.status, contentType: 'application/json', body: res.text })
    })
    await page.goto('http://localhost/')
    const tap = id => page.locator('#' + id + ':visible').click()
    const input = id => page.locator('#' + id + ' input:visible, input#' + id + ':visible')
    const fill = (id, value) => input(id).fill(value)
    const submit = async () => {
      await tap('wf-approve')
      await tap('wf-submit')
    }
    await fill('username', 'admin')
    await fill('password', 'right')
    await tap('login')
    await tap('wf-todo')
    await tap('wf-99')
    await fill('input-note', '普通')
    await submit()
    await tap('wf-continuous')
    await tap('wf-100')
    await fill('input-note', '第一张')
    await submit()
    await page.waitForURL(/workflow-detail.*id=101/)
    for (const back of [() => page.goBack(), () => tap('nav-back')]) {
      assert.equal(await input('input-note').inputValue(), '')
      await fill('input-note', '再次填写')
      await back()
      await page.getByText('继续填写', { exact: true }).click()
      await back()
      await page.getByText('放弃并离开', { exact: true }).click()
      await tap('wf-101')
      assert.equal(await input('input-note').inputValue(), '')
    }
    await fill('input-note', '第二张')
    await submit()
    await page.waitForURL(/workflow-detail.*id=102/)
    await fill('input-note', '末张')
    await submit()
    await page.locator('#wf-continuous:visible').waitFor()
    assert.deepEqual(api.acts.map(body => body.form.note), ['普通', '第一张', '第二张', '末张'])
  } finally {
    await browser.close()
  }
})
