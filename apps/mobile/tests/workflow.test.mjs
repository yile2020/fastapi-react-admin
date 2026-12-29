import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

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

const { workflowIdOf } = load('../../../packages/api/src/workflow-business.ts', { './workflow-form': {} })
const { uploadGate } = load('../src/lib/workflow-upload.ts')

test('审批链接原样保留长 ID，不跳外链和其它 Web 路由', () => {
  const id = '9007199254740993999'
  assert.equal(workflowIdOf('/workflow/inbox?id=' + id), id)
  for (const link of [null, '/profile', 'https://example.org/workflow/inbox?id=1', '/workflow/inbox?id=-1']) {
    assert.equal(workflowIdOf(link), null)
  }
})

test('选择文件占用页面上传入口，重挂不能再选，取消或失败释放后可重选', () => {
  const counts = []
  const change = uploadGate(n => counts.push(n))
  assert.equal(change(1), true)
  assert.equal(change(1), false)
  change(-1)
  assert.equal(change(1), true)
  change(-1)
  assert.deepEqual(counts, [1, 0, 1, 0])
})
