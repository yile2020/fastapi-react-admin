import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

function load(relative, imports = {}) {
  const filename = path.resolve(import.meta.dirname, relative)
  const js = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(js, {
    exports, Error,
    require: (name) => {
      assert.ok(name in imports, `没给桩：${name}`)
      return imports[name]
    },
  })
  return exports
}

const form = load('../../../packages/api/src/workflow-form.ts')
const { workflowIdOf, visibleWorkflowErrors } = load('../../../packages/api/src/workflow-business.ts', { './workflow-form': form })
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

test('详情重验首次收到 404 就交给页面清除编辑，网络故障仍按默认规则重试', () => {
  class ApiError extends Error {}
  const { useInstance } = load('../src/lib/workflow.ts', {
    '@admin/api': { ApiError },
    '@/lib/api': {},
    '@/lib/query': { retry: count => count < 2 },
    '@tanstack/react-query': { useQuery: options => options, useQueryClient: () => ({}), focusManager: {} },
    react: { useId: () => 'page', useLayoutEffect: () => {}, useMemo: fn => fn(), useSyncExternalStore: () => true },
  })
  const { retry = count => count < 2 } = useInstance('123', true, 'viewer')
  assert.equal(retry(0, Object.assign(new ApiError(), { httpStatus: 404 })), false)
  assert.equal(retry(0, new Error('offline')), true)
  assert.equal(retry(2, new Error('offline')), false)
})

test('详情 400 只标红当前能看到的错误，其他错误只提示，不泄露字段名和值', () => {
  const d = {
    form_schema: { fields: [
      { id: 'secret', type: 'text' },
      { id: 'extra', type: 'text', visibleWhen: { var: 'note', op: 'eq', value: 'show' } },
      { id: 'note', type: 'text' },
      { id: 'amount', type: 'amount' },
    ] },
    field_perms: { secret: 'hidden', extra: 'editable', note: 'editable', amount: 'editable' },
  }
  const hidden = { secret: '内部一', extra: '内部二', unknown: '内部三' }
  for (const fields of [hidden, { ...hidden, amount: '金额有误', note: '备注有误' }]) {
    const result = visibleWorkflowErrors(d, { note: 'hide' }, fields)
    assert.equal(result.hasHidden, true)
    assert.equal(result.first?.id, fields.note ? 'note' : undefined)
    assert.deepEqual({ ...result.errors }, fields.note ? { note: '备注有误', amount: '金额有误' } : {})
  }
  assert.equal(visibleWorkflowErrors(d, { note: 'show' }, { extra: '格式错误' }).hasHidden, false)
  assert.equal(visibleWorkflowErrors(null, {}, { note: '格式错误' }).hasHidden, true)
})

test('附件选择或上传失败只提示当前任务，改派、换单或离开后丢弃迟到的错误和文件名', async () => {
  // 用真实表单按钮启动选择，控制选择器、上传和页面布局效应的完成顺序。
  let press, cleanup, focused, choose, upload, scope
  const messages = [], names = [], changes = []
  const jsx = (type, props) => {
    if (typeof type === 'function') return type(props)
    if (props.testID === 'wf-files-add-proof') press = props.onPress
  }
  const { WorkflowForm, useUploads } = load('../src/components/workflow-form.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useRef: value => value === null ? scope : { current: value },
      useState: value => [typeof value === 'function' ? value() : value, v => {
        if (typeof v === 'function') names.push(v({}))
      }],
      useLayoutEffect: effect => { cleanup = effect() ?? cleanup },
      useMemo: fn => fn(),
    },
    'expo-router': { useIsFocused: () => focused },
    'expo-document-picker': { getDocumentAsync: () => choose.promise },
    'expo-image-picker': {}, 'lucide-react-native': {}, 'react-native': {},
    'react-i18next': { useTranslation: () => ({ t: key => key }) },
    '@/styles/mobile-tokens': load('../src/styles/mobile-tokens.ts'),
    '@/components/ui/sheet': {}, '@/components/ui/grouped': {},
    '@/components/ui/button': {}, '@/components/ui/icon': {}, '@/components/ui/input': {}, '@/components/ui/text': {},
    '@/components/ui/toast': { toast: { error: message => messages.push(message) } },
    '@/components/workflow': {}, '@/lib/workflow-upload': { uploadGate }, '@/lib/attachments': {},
    '@/lib/workflow': { useFileDetails: () => [], uploadWorkflowFile: () => upload.promise },
    '@admin/api': form, '@admin/i18n': {}, './workflow-form-record': {},
  })
  for (const stage of ['choose', 'upload', 'success']) {
    for (const route of ['same', 'task', 'other', 'unmount']) {
      messages.length = names.length = changes.length = 0
      focused = true
      choose = Promise.withResolvers()
      upload = Promise.withResolvers()
      scope = { current: null }
      const current = useUploads(1)
      WorkflowForm({ ...current, schema: { fields: [{ id: 'proof', type: 'attachment', label: '附件' }] },
        value: {}, onChange: v => changes.push(v) })
      press()
      if (stage !== 'choose') {
        choose.resolve({ assets: [{ name: 'a.pdf', uri: 'file://a' }] })
        await new Promise(resolve => setImmediate(resolve))
      }
      if (route !== 'same') cleanup()
      if (route === 'task' || route === 'other') {
        focused = route !== 'other'
        useUploads(route === 'task' ? 2 : 1)
      }
      if (stage === 'choose') choose.reject(new Error('选择失败'))
      if (stage === 'upload') upload.reject(new Error('上传失败'))
      if (stage === 'success') upload.resolve({ id: '1', name: 'a.pdf', size: 3 })
      await new Promise(resolve => setImmediate(resolve))
      const saved = route === 'same' && stage === 'success'
      assert.equal(names.length, Number(saved))
      assert.equal(changes.length, Number(saved))
      assert.deepEqual(messages, route !== 'same' || saved ? [] : [stage === 'choose' ? '选择失败' : 'a.pdf：上传失败'])
    }
  }
})
