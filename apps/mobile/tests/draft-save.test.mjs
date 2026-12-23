import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

/**
 * #500 复审：发起审批草稿的自动保存（`packages/api/src/draft-save.ts`）。
 * - GET 失败时照样带本地标记存，不丢这次的表单改动
 * - 保存排成一条链：慢的旧一次不会后到盖掉新的，`idle()` 等得到全部
 * 写法同 `ai-marks.test.mjs`：TS 现场转成 CommonJS 在 vm 里跑，`./ai-marks` 用真的那份。
 */
function load(relative, imports = {}) {
  const filename = path.resolve(import.meta.dirname, relative)
  const js = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(js, {
    exports,
    require: (name) => {
      assert.ok(name in imports, `没给桩：${name}`)
      return imports[name]
    },
  })
  return exports
}

const aiMarks = load('../../../packages/api/src/ai-marks.ts')
const { persistDraft, createSerialQueue } = load('../../../packages/api/src/draft-save.ts', { './ai-marks': aiMarks })
const plain = (v) => JSON.parse(JSON.stringify(v))
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function fakeIO({ server = null, fetchFails = false } = {}) {
  const log = []
  return {
    log,
    io: {
      fetchMarks: async () => {
        log.push('GET')
        if (fetchFails) throw new Error('network')
        return server
      },
      save: async (form, marks) => {
        log.push(['PUT', plain(form), plain(marks)])
      },
      remove: async () => {
        log.push('DELETE')
      },
    },
  }
}

test('带标记存：先和服务端对过（只删不加）再存，交回对过的服务端标记', async () => {
  const { io, log } = fakeIO({ server: ['f_reason'] })
  const r = await persistDraft({ f_reason: 'x', f_amount: '1' }, ['f_reason', 'f_amount'], false, io)
  assert.deepEqual(plain(log), ['GET', ['PUT', { f_reason: 'x', f_amount: '1' }, ['f_reason']]])
  assert.deepEqual(plain(r), { marks: ['f_reason'], server: ['f_reason'] })
})

test('对标记的 GET 失败：照样存，带本地标记（最多多核对一次，不丢表单改动）', async () => {
  const { io, log } = fakeIO({ fetchFails: true })
  const r = await persistDraft({ f_reason: 'x' }, ['f_reason'], false, io)
  assert.deepEqual(plain(log), ['GET', ['PUT', { f_reason: 'x' }, ['f_reason']]])
  assert.deepEqual(plain(r.marks), ['f_reason'])
  assert.equal(r.server, undefined)
})

test('没有标记不发 GET；全清空了删草稿、不存空表', async () => {
  const a = fakeIO({ server: ['f_reason'] })
  await persistDraft({ f_reason: 'x' }, [], false, a.io)
  assert.deepEqual(plain(a.log), [['PUT', { f_reason: 'x' }, []]])
  const b = fakeIO({ server: ['f_reason'] })
  const r = await persistDraft({ f_reason: '' }, ['f_reason'], true, b.io)
  assert.deepEqual(plain(b.log), ['DELETE'])
  assert.equal(r.server, undefined)
})

test('保存排队：慢的前一次没落地，后一次不发；落地顺序和触发顺序一致', async () => {
  const q = createSerialQueue()
  const events = []
  // 第一次慢（GET + PUT 超过防抖间隔），第二次快：不排队的话第二次先落地、第一次后到把它盖掉
  void q.run(async () => {
    events.push('start old')
    await delay(40)
    events.push('end old')
  })
  void q.run(async () => {
    events.push('start new')
    await delay(1)
    events.push('end new')
  })
  await q.idle()
  assert.deepEqual(events, ['start old', 'end old', 'start new', 'end new'])
})

test('idle() 等得到排着的全部，前一次失败不打断后面的、也不 reject', async () => {
  const q = createSerialQueue()
  const done = []
  void q.run(async () => {
    await delay(20)
    throw new Error('PUT 500')
  })
  void q.run(async () => {
    await delay(5)
    done.push('second')
  })
  await assert.doesNotReject(q.idle())
  assert.deepEqual(done, ['second'])
})
