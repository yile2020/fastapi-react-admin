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

test('审批选人：排除整页自动续取，按字符串游标翻页去重，满页取空结束，换词从头查', async () => {
  const directory = load('../../../packages/api/src/workflow-directory.ts')
  const users = Array.from({ length: 25 }, (_, i) => ({ id: '20496291082452336' + String(i).padStart(2, '0'), nickname: '张伟' }))
  const calls = []
  const { useDirectoryUsers } = load('../src/lib/workflow.ts', {
    '@admin/api': { ...directory, ...inbox }, react: {}, '@/lib/query': {},
    '@/lib/api': { api: { GET: async (_, { params: { query } }) => {
      calls.push([query.keyword, query.after_id])
      if (query.keyword !== '张伟') return []
      return query.after_id ? users.slice(19) : users.slice(0, 20)
    } } },
    '@tanstack/react-query': { useInfiniteQuery: options => options },
  })
  const q = useDirectoryUsers('张伟')
  const first = await q.queryFn({ pageParam: q.initialPageParam })
  const cursor = q.getNextPageParam(first, [first])
  assert.equal(cursor, users[19].id)
  const excluded = first.map(u => u.id)
  assert.equal(directory.directoryOptions([first], excluded).skipPage, true)
  const second = await q.queryFn({ pageParam: cursor })
  const pages = [first, second]
  const visible = directory.directoryOptions(pages, excluded)
  assert.equal(visible.skipPage, false)
  assert.equal(visible.users[0].id, users[20].id)
  assert.equal(visible.users.at(-1).id, users[24].id)
  assert.equal(directory.directoryOptions(pages).users.length, 25)
  assert.equal(q.getNextPageParam(second, pages), undefined)
  assert.equal(q.getNextPageParam([], [first, []]), undefined)
  assert.equal(q.getNextPageParam(first, [first, first]), undefined)
  const changed = useDirectoryUsers('其他')
  assert.notDeepEqual(changed.queryKey, q.queryKey)
  assert.equal(changed.placeholderData, undefined)
  await changed.queryFn({ pageParam: changed.initialPageParam })
  assert.deepEqual(calls, [['张伟', undefined], ['张伟', users[19].id], ['其他', undefined]])
})

test('选人面板：整页不可选自动加载，触底失败留住列表，重试选中第 25 人再换词多选', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i + 1), nickname: '张伟' + (i + 1) }))
  const first = rows.slice(0, 20)
  let list, picked, keyword = '', result, requests = 0
  const buttons = new Map()
  const q = { data: { pages: [first] }, hasNextPage: true, fetchNextPage: () => requests++ }
  const jsx = (_, props) => {
    if (props.renderItem) list = props
    if (props.testID) buttons.set(props.testID, props.onPress)
  }
  const { UserPicker } = load('../src/components/workflow.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useEffect: fn => fn(),
      useState: init => typeof init === 'string' ? [keyword] : [picked ??= init(), fn => { picked = fn(picked) }],
    },
    'react-i18next': { useTranslation: () => ({ t: key => key }) },
    'react-native': {}, 'lucide-react-native': {}, './ui/sheet': {}, './ui/tag': {}, './ui/grouped': {},
    '@/components/attachment-list': {}, '@/components/ui/button': {}, '@/components/ui/icon': {}, '@/components/ui/text': {},
    '@/lib/debounce': { useDebounced: value => value }, '@/lib/workflow': { useDirectoryUsers: () => q },
    '@admin/api': load('../../../packages/api/src/workflow-directory.ts'), '@admin/i18n': {},
  })
  const render = (exclude = []) => {
    UserPicker({ open: true, multiple: true, exclude, onDone: users => { result = users } })
    list.data.forEach((item, index) => list.renderItem({ item, index }))
  }
  render(first.map(u => u.id))
  assert.equal(requests, 1)
  assert.equal(list.ListEmptyComponent, null)
  // 缓存的两行不够一屏，触底事件发生在后台刷新中。刷新后仍能手动续取。
  const manyExcluded = first.slice(0, 18).map(u => u.id)
  q.isFetching = true
  render(manyExcluded)
  list.onEndReached()
  assert.equal(requests, 1)
  q.isFetching = false
  buttons.clear()
  render(manyExcluded)
  buttons.get('wf-picker-more')()
  assert.equal(requests, 2)
  render()
  buttons.get('wf-picker-user-1')()
  list.onEndReached()
  assert.equal(requests, 3)
  q.isFetchNextPageError = true
  render()
  assert.equal(list.data.length, 20)
  list.onEndReached()
  assert.equal(requests, 3)
  buttons.get('wf-picker-retry')()
  assert.equal(requests, 4)
  q.isFetchNextPageError = q.hasNextPage = false
  q.data = { pages: [first, rows.slice(20)] }
  render()
  buttons.get('wf-picker-user-25')()
  keyword = '其他'
  q.data = { pages: [[{ id: '26', nickname: '其他人' }]] }
  render()
  assert.equal(list.data.length, 1)
  buttons.get('wf-picker-user-26')()
  render()
  buttons.get('wf-picker-done')()
  assert.deepEqual(Array.from(result, u => u.name), ['张伟1', '张伟25', '其他人'])
})

test('详情重验首次收到 404 就交给页面清除编辑，网络故障仍按默认规则重试', () => {
  class ApiError extends Error {}
  const { useInstance } = load('../src/lib/workflow.ts', {
    '@admin/api': { ...load('../../../packages/api/src/workflow-inbox.ts'), ApiError },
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

const mb = 1024 * 1024
const jpeg = '\xff\xd8\xff'
const png = '\x89PNG\r\n\x1a\n'
const webp = 'RIFF____WEBPVP8X____'
const photoRules = load('../../../packages/api/src/workflow-photo.ts')

function photoCase(header, size, results = []) {
  const files = new Map([['cache/a', { header, size }]])
  const actions = [], sent = []
  let releases = 0
  class File {
    constructor(uri) { this.uri = uri }
    get size() { return files.get(this.uri).size }
    get exists() { return files.has(this.uri) }
    delete() { files.delete(this.uri) }
    open() {
      const bytes = Buffer.from(files.get(this.uri).header, 'latin1')
      return { readBytes: length => bytes.subarray(0, length), close() {} }
    }
  }
  const release = () => { releases++ }
  const context = {
    release,
    resize: size => actions.push({ ...size }),
    renderAsync: async () => ({
      width: 3600, height: 5400, release,
      async saveAsync(options) {
        actions.push({ ...options })
        const result = await results.shift()
        files.set('cache/output', result)
        return { uri: 'cache/output' }
      },
    }),
  }
  const module = load('../src/lib/workflow-photo.ts', {
    'expo-file-system': { File, FileMode: {}, Paths: { cache: { uri: 'cache/' } } },
    'expo-image-manipulator': { ImageManipulator: { manipulate: () => context }, SaveFormat: { JPEG: 'jpeg', WEBP: 'webp' } },
    '@admin/api': photoRules, '@admin/i18n': { t: key => key },
  })
  const run = (current = () => true, error) => module.uploadPhoto({ uri: 'cache/a', name: 'photo.png' }, current, async file => {
    assert.ok(files.has(file.uri))
    sent.push({ ...file })
    if (error) throw error
    return { id: '10' }
  })
  return { run, actions, sent, files, releases: () => releases, ...module }
}

test('图片预检：按内容纠正后缀和 MIME，2 MB 与刚好 5 MB 原样传，3 MB 保留服务端拒绝原因', async () => {
  for (const size of [2 * mb, 5 * mb]) {
    const c = photoCase(jpeg, size)
    assert.equal((await c.run()).compressed, false)
    assert.deepEqual(c.sent, [{ uri: 'cache/a', name: 'photo.jpg', mimeType: 'image/jpeg' }])
    assert.deepEqual(c.actions, [])
  }
  const mislabeled = photoCase(jpeg, mb)
  const result = await mislabeled.uploadPhoto({ uri: 'cache/a', name: 'original.HEIC' }, () => true, async file => file)
  assert.equal(result.compressed, false)
  assert.equal(result.file.name, 'original.jpg')
  assert.deepEqual(mislabeled.actions, [])
  const error = new Error('服务器限制 2 MB')
  await assert.rejects(photoCase(jpeg, 3 * mb).run(undefined, error), e => e === error)
})

test('HEIC 即使不足 5 MB 也要编码成真正的 JPEG，不能只换扩展名或把 AVIF 当 HEIC', async () => {
  const c = photoCase('\x00\x00\x00\x10ftypheic____', mb, [{ header: jpeg, size: mb }])
  assert.equal((await c.run()).compressed, true)
  assert.deepEqual(c.sent, [{ uri: 'cache/output', name: 'photo.jpg', mimeType: 'image/jpeg' }])
  assert.deepEqual(c.actions, [{ height: 4096 }, { format: 'jpeg', compress: 0.8 }])
  await assert.rejects(photoCase('\x00\x00\x00\x14ftypavif____mif1', mb).run(), /仅支持/)
})

test('HEIF 只在 ftyp 声明的兼容品牌内识别静态 HEIC，不把版本号或后续内容当品牌', async () => {
  for (const brand of ['heic', 'heix']) {
    const header = '\x00\x00\x00\x24ftypmif1____mif1MiPrmiafMiHB' + brand
    const c = photoCase(header, mb, [{ header: jpeg, size: mb }])
    assert.equal((await c.run()).compressed, true)
    assert.equal(c.sent[0].mimeType, 'image/jpeg')
  }
  for (const header of ['\x00\x00\x00\x14ftypmif1heicmiaf', '\x00\x00\x00\x14ftypmif1____miafheic', '\x00\x00\x00\x14ftypmif1____avif']) {
    await assert.rejects(photoCase(header, mb).run(), /仅支持/)
  }
})

test('图片预检：超限 GIF 和动画 WebP 不转，不支持的内容不按名字放行', async () => {
  for (const [header, expected] of [['GIF89a', /GIF 超过/], [webp + '\x12', /动画 WebP/], ['BM', /仅支持/]]) {
    const c = photoCase(header, 6 * mb)
    await assert.rejects(c.run(), expected)
    assert.deepEqual(c.actions, [])
    assert.deepEqual(c.sent, [])
  }
})

test('8 MB 竖图逐档缩小，JPEG 存 JPEG，PNG 和静态 WebP 存 WebP，释放原生对象和临时文件', async () => {
  for (const header of [jpeg, png, webp + '\x10']) {
    const format = header === jpeg ? 'jpeg' : 'webp'
    const output = header === jpeg ? jpeg : webp
    const c = photoCase(header, 8 * mb, [{ header: output, size: 6 * mb }, { header: output, size: mb }])
    assert.equal((await c.run()).compressed, true)
    assert.deepEqual(c.actions, [{ height: 4096 }, { format, compress: 0.8 }, { height: 2560 }, { format, compress: 0.8 }])
    assert.deepEqual(c.sent, [{ uri: 'cache/output', name: header === jpeg ? 'photo.jpg' : 'photo.webp', mimeType: 'image/' + format }])
    assert.deepEqual([...c.files.keys()], ['cache/a'])
    assert.equal(c.releases(), 4)
  }
})

test('压缩仍超限、编码内容不符、上传失败都清理临时文件；处理中换任务不发请求', async () => {
  const large = { header: jpeg, size: 7 * mb }
  const small = { header: jpeg, size: mb }
  for (const [results, error] of [[[large, large], /仍超过/], [[{ ...small, header: png }], /处理失败/], [[small], /服务端拒绝/]]) {
    const c = photoCase(jpeg, 8 * mb, results)
    await assert.rejects(c.run(undefined, new Error('服务端拒绝')), error)
    assert.deepEqual([...c.files.keys()], ['cache/a'])
  }
  const gate = Promise.withResolvers()
  const c = photoCase(jpeg, 8 * mb, [gate.promise])
  let current = true
  const pending = c.run(() => current)
  await new Promise(resolve => setImmediate(resolve))
  current = false
  gate.resolve(small)
  assert.equal(await pending, undefined)
  assert.deepEqual(c.sent, [])
  assert.deepEqual([...c.files.keys()], ['cache/a'])
})

test('附件选择或上传失败只提示当前任务，改派、换单或离开后丢弃迟到的错误和文件名', async () => {
  // 用真实表单按钮启动选择，控制选择器、上传和页面布局效应的完成顺序。
  let press, cleanup, focused, choose, upload, scope, photos
  const removed = [], notices = []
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
    '@/lib/workflow-photo': {
      removePhotoCopy: uri => removed.push(uri),
      uploadPhoto: (...args) => photos.uploadPhoto(...args),
    },
    '@/lib/workflow': { useFileDetails: () => [], uploadWorkflowFile: file => photos ? Promise.resolve({ id: file.name, name: file.name, size: 20 }) : upload.promise },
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

  // 同一个真实按钮走图片分支，第二张失败后仍按顺序追加第三张，不能丢第一张。
  focused = true
  scope = { current: null }
  photos = photoCase(jpeg, mb)
  photos.files.set('cache/b', { header: 'II*\x00', size: 30 })
  photos.files.set('cache/c', { header: jpeg, size: 20 })
  choose = Promise.withResolvers()
  const current = useUploads(3)
  changes.length = 0
  WorkflowForm({ ...current, report: (_, notice) => notices.push(notice),
    schema: { fields: [{ id: 'proof', type: 'attachment', widget: 'image', label: '照片' }] },
    value: {}, onChange: v => changes.push([...v.proof]) })
  press()
  choose.resolve({ assets: ['a.jpg', 'b.dng', 'c.jpg'].map(name => ({ name, uri: 'cache/' + name[0] })) })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(changes, [['a.jpg'], ['a.jpg', 'c.jpg']])
  assert.equal(notices[1].error, 'b.dng：仅支持 PNG、JPEG、WebP 和 GIF 图片')
  assert.deepEqual(removed, ['cache/a', 'cache/b', 'cache/c'])
})

const inbox = load('../../../packages/api/src/workflow-inbox.ts')
const todo = task => ({ id: '1', task_id: task })

test('连续办理按任务跨页接续，跳过重复与刚办的任务，末尾绕回，空列表停止', async () => {
  const cursor = { task: 'b', position: 1, keyword: '采购' }
  const next = pages => inbox.nextTodo(cursor, page => ({ items: pages[page - 1].map(todo), total_pages: pages.length }))
  assert.equal((await next([['a', 'b'], ['a', 'c']])).task, 'c')
  assert.equal((await next([['a', 'c']])).position, 1)
  assert.equal((await next([['a', 'b']])).task, 'a')
  assert.equal(await next([['b']]), undefined)
})

test('只有本次列表、本人、原任务可以连办，改派停止，迟到结果和连点不再前进', async () => {
  const gate = Promise.withResolvers()
  let calls = 0
  const run = inbox.createTodoRun(async (keyword, page) => {
    assert.equal(keyword, '采购')
    assert.equal(page, 1)
    calls++
    return { items: [todo('b')], total_pages: 1 }
  }, () => gate.promise)
  run.start('r', 'me', '采购', 0, todo('a'))
  for (const args of [[undefined, 'me', '1', 'a'], ['r', 'other', '1', 'a'], ['r', 'me', '1', 'new']]) {
    assert.equal((await run.advance(...args)).kind, 'back')
  }
  const advance = () => run.advance('r', 'me', '1', 'a')
  const first = advance()
  assert.equal((await advance()).kind, 'back')
  run.stop('r')
  gate.resolve('b')
  assert.equal((await first).kind, 'stopped')
  assert.equal(calls, 1)
  const changed = inbox.createTodoRun(async () => ({ items: [todo('b')], total_pages: 1 }), async () => null)
  changed.start('r', 'me', '采购', 0, todo('a'))
  assert.equal((await changed.advance('r', 'me', '1', 'a')).kind, 'changed')
})

test('四栏查询携带关键词，空词与首页共用缓存，抄送已读按整栏刷新', async () => {
  const calls = []
  const invalidated = []
  const { useInbox, useMarkRead, workflowKeys } = load('../src/lib/workflow.ts', {
    '@admin/api': inbox,
    '@/lib/api': { api: { GET: (url, opts) => calls.push([url, opts.params.query]) } },
    '@/lib/query': {},
    '@tanstack/react-query': {
      useInfiniteQuery: opts => opts, useMutation: opts => opts,
      useQueryClient: () => ({ invalidateQueries: opts => invalidated.push([...opts.queryKey]) }),
    },
    react: {},
  })
  for (const tab of ['todo', 'done', 'cc', 'initiated']) {
    const query = useInbox(tab, '采购')
    assert.notDeepEqual(query.queryKey, useInbox(tab).queryKey)
    assert.deepEqual(useInbox(tab).queryKey, workflowKeys.inbox(tab, ''))
    await query.queryFn({ pageParam: 1 })
    assert.equal(calls.at(-1)[0], '/api/v1/sys/workflow/inbox/' + tab)
    assert.equal(calls.at(-1)[1].keyword, '采购')
  }
  useMarkRead().onSuccess(undefined, { kind: 'cc' })
  assert.ok(invalidated.some(key => key.join('/') === 'workflow/inbox/cc'))
})

const edits = load('../../../packages/api/src/workflow-edits.ts', { './workflow-form': form })

test('图片提示随字段权限过滤，同一字段再选只清旧错误，拒绝上一轮迟到的提示', () => {
  const { reportUpload, retainEditableFields } = edits
  let state = { generation: 1, fields: {} }
  state = reportUpload(state, 1, 'photo', { error: '格式不支持' })
  state = reportUpload(state, 1, 'photo', { compressed: '10' })
  state = reportUpload(state, 1, 'proof', { error: '上传失败' })
  state = reportUpload(state, 1, 'photo')
  assert.equal(state.fields.photo.failures.length, 0)
  assert.equal(state.fields.proof.failures.length, 1)
  state = { generation: 2, fields: retainEditableFields(state.fields, new Set(['photo'])) }
  assert.equal(state.fields.proof, undefined)
  assert.deepEqual([...state.fields.photo.compressed], ['10'])
  assert.equal(reportUpload(state, 1, 'proof', { error: '旧错误' }), state)
})

test('管理员改派锁定原待办，默认任务不算编辑，刷新不能把选人转给另一张待办', () => {
  const { beginReassignment, reassignmentExpired, hasWorkflowChanges } = edits
  const a = { id: '9007199254740993001', status: 'pending' }
  const b = { id: '9007199254740993002', status: 'pending' }
  const done = { ...a, status: 'approved' }
  const draft = beginReassignment(undefined, [a])
  assert.equal(draft.initialTask, a.id)
  assert.equal(hasWorkflowChanges({}, 0, {}, { reassign: draft }, {}, {}), false)
  const users = [{ id: '7', name: '员工甲' }]
  const selected = { ...draft, users }
  assert.equal(beginReassignment(selected, [b, a]), selected)
  assert.equal(reassignmentExpired(selected, [b, a]), false)
  assert.equal(reassignmentExpired(selected, [done, b]), true)
  const multi = { ...beginReassignment(undefined, [a, b]), users }
  assert.equal(reassignmentExpired(multi, [b]), true)
  assert.equal(reassignmentExpired({ ...multi, task: a.id }, [b]), true)
  assert.equal(reassignmentExpired({ ...multi, task: b.id }, [b]), false)
  const fresh = beginReassignment(undefined, [done, b])
  assert.equal(fresh.initialTask, b.id)
  assert.equal(fresh.users, undefined)
})

test('同任务重查和目录变化保留备注，明确失权再恢复后必须重填，只提交新备注', () => {
  const { lostWorkflowEditRights, approvalChanges, hasWorkflowChanges } = edits
  const schema = { fields: [{ id: 'note', type: 'text', label: '备注', required: true }, { id: 'ref', type: 'relation' }] }
  const allowed = { editableHere: true, editable: new Set(['note']) }
  const server = { ref: '9007199254740993123' }
  let patch = form.editPatch({}, 'note', '旧备注', server)
  const sent = []
  const submit = () => {
    const { missing, changes } = approvalChanges(schema, { ...server, ...patch }, patch, allowed.editable)
    if (!missing.length) sent.push({ ...changes })
    return [...missing]
  }
  // 重查中、失败或超时都没有新的确认详情。目录变化不影响备注的编辑权限。
  assert.equal(lostWorkflowEditRights(allowed, null), false)
  assert.equal(lostWorkflowEditRights(allowed, { ...allowed, editable: new Set(['note']) }), false)
  assert.equal(patch.note, '旧备注')
  const readonly = { editableHere: true, editable: new Set() }
  assert.equal(lostWorkflowEditRights(allowed, { ...allowed, editableHere: false }), 'task')
  if (lostWorkflowEditRights(allowed, readonly)) patch = edits.retainEditableFields(patch, readonly.editable)
  assert.equal(lostWorkflowEditRights(readonly, allowed), false)
  assert.equal(hasWorkflowChanges(patch, 0, {}, {}, {}, {}), false)
  assert.equal(patch.note, undefined)
  assert.deepEqual(submit(), ['备注'])
  assert.equal(sent.length, 0)
  patch = form.editPatch(patch, 'note', '新备注', server)
  assert.deepEqual(submit(), [])
  assert.deepEqual(sent, [{ note: '新备注' }])
})

test('离开确认按原值判断，表单改回、意见清空、选人还原和任务清理后可直接返回', () => {
  const { hasWorkflowChanges } = edits
  const initial = { approver: ['9007199254740993001'] }
  const dirty = ({ patch = {}, uploading = 0, opinions = {}, actions = {}, picks = initial } = {}) =>
    hasWorkflowChanges(patch, uploading, opinions, actions, picks, initial)
  assert.equal(dirty(), false)
  const patch = form.editPatch({}, 'days', 5, { days: 3 })
  assert.ok(dirty({ patch }))
  assert.ok(!dirty({ patch: form.editPatch(patch, 'days', '3', { days: 3 }) }))
  assert.ok(dirty({ uploading: 1 }))
  assert.ok(dirty({ patch: { proof: ['5'] } }))
  assert.ok(dirty({ opinions: { finish: '办理意见' } }))
  assert.ok(dirty({ picks: { approver: ['9007199254740993002'] } }))
  for (const draft of [{ opinion: '保留' }, { users: [{ id: '2' }] }, { node: 'n' }, { task: '3' }, { resume: true }, { sign: 'after' }]) {
    assert.ok(dirty({ actions: { approve: draft } }))
  }
  assert.ok(!dirty({ actions: { approve: { opinion: '', sign: 'before', users: [], resume: false } }, opinions: { finish: '' }, picks: structuredClone(initial) }))
  assert.ok(!dirty({ patch: {}, opinions: {}, actions: {}, uploading: 0 }))
})

test('部分字段只读或移除只丢弃对应修改和错误', () => {
  const editable = new Set(['note'])
  assert.equal(edits.lostWorkflowEditRights(
    { editableHere: true, editable: new Set(['note', 'days', 'ref']) }, { editableHere: true, editable },
  ), 'fields')
  assert.deepEqual({ ...edits.retainEditableFields({ note: '保留', days: 27, ref: '1' }, editable) }, { note: '保留' })
  assert.deepEqual({ ...edits.retainEditableFields({ days: '无效', note: '必填' }, editable) }, { note: '必填' })
})
