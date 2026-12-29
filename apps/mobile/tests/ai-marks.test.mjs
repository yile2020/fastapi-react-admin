import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

/**
 * #496 第 1 条：网页端 AI 帮填的草稿在手机上恢复，「还没核对」的标记（`ai_filled`）不能被抹掉、也不能直接提交。
 * 纯逻辑在 `packages/api/src/ai-marks.ts`；`saveDraft` 那一步要真的把标记带进请求体（`src/lib/workflow.ts`，api 是桩）。
 * 写法同 `server-switch.test.mjs`：TS 现场转成 CommonJS、在 vm 里跑，`require` 换成桩。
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

const { restoreMarks, keepUntouchedMarks, pendingMarks, syncMarks, draftSnapshot } = load('../../../packages/api/src/ai-marks.ts')
// vm 里造出来的数组和本 realm 的原型不同，deepStrictEqual 会因此判不等 —— 比之前拷一份
const plain = (v) => JSON.parse(JSON.stringify(v))

test('恢复草稿：标记原样留下，只去掉草稿里已经没有的字段', () => {
  const initial = { f_reason: '见客户', f_amount: '1280.00' }
  const editable = new Set(['f_reason', 'f_amount', 'f_gone'])
  assert.deepEqual(plain(restoreMarks(['f_reason', 'f_amount', 'f_gone'], initial, editable)), ['f_reason', 'f_amount'])
  assert.deepEqual(plain(restoreMarks(undefined, initial, editable)), [])
  assert.deepEqual(plain(restoreMarks(['f_reason'], undefined, editable)), [])
})

// #500 评审第 2 条：流程改版后变成只读 / 被删掉的字段，草稿里还有值、标记也还在 —— 不能拿它拦提交
test('恢复草稿：现在不能填的字段（只读 / 已不在表单里）上的标记不留', () => {
  const initial = { f_reason: '见客户', f_readonly: 'x', f_removed: 'y' }
  const editable = new Set(['f_reason'])
  assert.deepEqual(plain(restoreMarks(['f_reason', 'f_readonly', 'f_removed'], initial, editable)), ['f_reason'])
})

test('人改了 AI 填的字段就算核对过，没动的标记留着', () => {
  const prev = { f_reason: '见客户', f_amount: '1280.00', f_dates: ['2026-12-07', '2026-12-09'] }
  // 改了事由：事由的标记去掉，金额和日期的留着
  const next = { ...prev, f_reason: '见客户并签约' }
  assert.deepEqual(plain(keepUntouchedMarks(['f_reason', 'f_amount', 'f_dates'], prev, next)), ['f_amount', 'f_dates'])
  // 改了别的字段（没有标记的），标记一个都不动
  const other = { ...prev, f_note: '备注' }
  assert.deepEqual(plain(keepUntouchedMarks(['f_reason', 'f_amount'], prev, other)), ['f_reason', 'f_amount'])
  // 数组值按内容比，不按引用：附件 / 日期区间重新生成了数组但内容一样，不算改过
  const sameDates = { ...prev, f_dates: ['2026-12-07', '2026-12-09'] }
  assert.deepEqual(plain(keepUntouchedMarks(['f_dates'], prev, sameDates)), ['f_dates'])
})

test('拦提交只看显示着的、能填的字段：按条件隐藏的、不在当前表单里的都不拦（拦着就永远交不了）', () => {
  const editable = new Set(['f_reason', 'f_hidden'])
  assert.deepEqual(plain(pendingMarks(['f_reason', 'f_hidden'], new Set(['f_hidden']), editable)), ['f_reason'])
  assert.deepEqual(plain(pendingMarks(['f_reason', 'f_gone'], new Set(), editable)), ['f_reason'])
  assert.deepEqual(plain(pendingMarks([], new Set(), editable)), [])
})

// #500 评审第 1 条：去网页端核对完回来，本地标记是进屏时的旧值
test('和服务端草稿对标记：只删不加，没有草稿 / 取不到时原样不动', () => {
  const local = ['f_reason', 'f_amount']
  // 网页端点过金额的「没问题」
  assert.deepEqual(plain(syncMarks(local, ['f_reason'])), ['f_reason'])
  // 服务端有、本地已经改过去掉了的，不加回来
  assert.deepEqual(plain(syncMarks(['f_reason'], ['f_reason', 'f_amount'])), ['f_reason'])
  // 网页端全核对完
  assert.deepEqual(plain(syncMarks(local, [])), [])
  // 草稿没了 / 取失败：确认不了的不替人当成核对过
  assert.equal(syncMarks(local, null), local)
  assert.equal(syncMarks(local, undefined), local)
  // 没变返回同一个数组（调用方据此不 setState、不白存）
  assert.equal(syncMarks(local, ['f_amount', 'f_reason', 'f_other']), local)
})

test('自动保存比的内容带着标记：只有标记变了也算变了', () => {
  const form = { f_reason: '见客户' }
  assert.notEqual(draftSnapshot(form, ['f_reason']), draftSnapshot(form, []))
  assert.equal(draftSnapshot(form, ['f_reason']), draftSnapshot({ f_reason: '见客户' }, ['f_reason']))
})

test('存草稿：读到的标记原样写回服务端，不再写死空数组', async () => {
  const calls = []
  const { saveDraft } = load('../src/lib/workflow.ts', {
    '@tanstack/react-query': {},
    react: {},
    '@admin/api': { ...load('../../../packages/api/src/workflow-inbox.ts'), ApiError: class ApiError extends Error {} },
    '@/lib/api': {
      api: {
        PUT: async (url, init) => {
          calls.push({ url, init })
          return null
        },
      },
    },
    '@/lib/query': { retry: () => false },
  })
  await saveDraft('trip', { f_reason: '见客户', f_amount: '1280.00' }, ['f_amount'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/v1/sys/workflow/drafts/{code}')
  assert.deepEqual(plain(calls[0].init), {
    params: { path: { code: 'trip' } },
    body: { form: { f_reason: '见客户', f_amount: '1280.00' }, ai_filled: ['f_amount'] },
  })
})
