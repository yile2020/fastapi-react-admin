/**
 * 假后端：只认「当前有效的那一枚 token / refresh」，和真后端的刷新一样每次轮换。
 * 两端的测试共用，差别只在怎么把请求接进来
 */
const claims = (n, sub) => Buffer.from(JSON.stringify({ sub, n })).toString('base64url')
const COOKIE_ATTRS = 'HttpOnly; Path=/api/v1/auth; SameSite=lax'
// 和后端一样，每次下发或清除都顺带删除旧版根路径上的同名 cookie。
const CLEAR_LEGACY = 'fba_refresh_token=""; Max-Age=0; Path=/; SameSite=lax'

export function createFakeApi() {
  let n = 0
  let token = null
  let refresh = null
  const calls = []

  const issue = (username = user.username) => {
    // 保留原管理员的用户 ID（审批记录按它确认操作）和令牌中的雪花 ID。
    const admin = username === 'admin'
    user = { ...user, username, id: admin ? '1' : '2' }
    n += 1
    token = `e30.${claims(n, admin ? '2048601263834267648' : '2048601263834267649')}.sig`
    refresh = `sid.secret${n}`
    const expires = new Date(Date.now() + 3_600_000).toUTCString()
    return {
      data: { access_token: token },
      cookies: [`fba_refresh_token=${refresh}; Expires=${expires}; Max-Age=3600; ${COOKIE_ATTRS}`, CLEAR_LEGACY],
    }
  }
  const denied = { status: 401, code: 401, msg: 'expired' }

  const FILE = { id: '2049629108245233664', name: '附件.pdf', original_name: '附件.pdf', size: 3 }
  /** 发起审批：流程、草稿、提交。`version` 变了就是流程改过版本 */
  let draft = null
  const starts = []
  const uploads = []
  const DEPT = '2049629108245233710'
  const startForm = {
    definition: { id: '5', code: 'leave', name: '请假', category: '人事', description: null, sort: 1 },
    form: {
      schemaVersion: 1,
      fields: [
        { id: 'kind', type: 'select', label: '类型', required: true, options: [{ label: '事假', value: 'a' }, { label: '病假', value: 's' }] },
        { id: 'range', type: 'daterange', label: '时间', required: true },
        { id: 'days', type: 'number', label: '天数', calc: { kind: 'days', field: 'range' } },
        { id: 'proof', type: 'attachment', label: '病假证明', required: true, visibleWhen: { var: 'kind', op: 'eq', value: 's' } },
        { id: 'hours', type: 'number', label: '工时' },
        { id: 'dept', type: 'dept', label: '部门' },
        { id: 'items', type: 'table', label: '交接', columns: [{ id: 'what', type: 'text', label: '事项' }] },
        { id: 'secret', type: 'text', label: '内部备注' },
      ],
    },
    model: { root: { id: 'start', fieldPerms: { secret: 'hidden' } } },
    select_nodes: [{ id: 'boss', name: '主管审批' }],
  }
  const page = (items) => ({ items, total: items.length, page: 1, size: 20, total_pages: 1 })
  const notice = {
    id: '2049629108245233700', title: '停机通知', content: '<p>今晚 <strong>停机</strong></p><script>x</script>', level: 2,
    pinned: true, require_ack: true, read: false, attachment_count: 1, notification_id: '2049629108245233701', created_time: '2026-12-01T00:00:00Z',
  }
  const WF = '2049629108245233702'
  const instance = {
    id: WF, seq: 7, title: '张三的请假', summary: '经办人：张三；事由：出差；备注：3 天', definition_name: '请假', definition_code: 'leave', status: 'running',
    initiator_id: '2', initiator_name: '张三', created_time: '2026-12-01T00:00:00Z', finished_time: null,
  }
  let user = { id: '1', username: 'admin', nickname: '管理员', avatar: null, is_superuser: true, is_staff: true, roles: [], dept: null, timezone: 'Asia/Shanghai' }
  const acts = []
  /** 办成了但答复没送到，模拟断在半路 */
  let loseReply = false
  const done = new Set()
  const pending = () => done.size === 0
  const workflow = { task: '9', buttons: undefined, records: [], notifyRead: false }
  const detail = () => ({
    instance,
    form_schema: { fields: [{ id: 'days', type: 'number', label: '天数' }, { id: 'note', type: 'text', label: '备注', required: true }] },
    form_data: { days: 3 },
    field_perms: { days: 'editable', note: 'editable' },
    model: { version: 1, root: { id: 'start', type: 'start', name: '发起' } },
    tasks: [{ id: '9', node_id: 'n1', node_name: '主管审批', assignee_id: '1', assignee_name: '管理员', status: 'pending', arrived_time: '2026-12-01T00:00:00Z' }],
    records: workflow.records, ccs: [], files: {}, waiting: [], forecast: [], send_back_targets: [],
    capabilities: workflow.capabilities ?? [{ action: 'approve', enabled: true, reason: null }, { action: 'reject', enabled: true, reason: null }],
    my_task_id: workflow.task,
    ...(workflow.buttons && { business_actions: workflow.buttons, capabilities: [] }),
  })

  // 显式启用多单模式。默认仍使用单张审批的幂等、丢回复与改派场景。
  const inbox = { rows: null, requests: [], delays: new Map(), reassigned: new Set(), offline: false }
  function list(tab, url) {
    const params = new URL(url, 'https://example.org').searchParams
    const keyword = params.get('keyword') ?? ''
    const number = Number(params.get('page') ?? 1)
    const size = Number(params.get('size') ?? 20)
    inbox.requests.push({ tab, keyword, number })
    if (inbox.offline) return { status: 503, code: 503, msg: '连接中断' }
    const all = inbox.rows ?? (pending() && tab === 'todo' ? [{ ...instance, task_id: '9', node_name: '主管审批' }] : [])
    const rows = all.filter(row => row.title.includes(keyword) || row.summary?.includes(keyword))
    return {
      gate: inbox.delays.get(keyword),
      data: { items: rows.slice((number - 1) * size, number * size), page: number, size, total: rows.length, total_pages: Math.ceil(rows.length / size) },
    }
  }
  function multiRoute(key) {
    const match = /^(GET|PUT|POST) \/api\/v1\/sys\/workflow\/instances\/(\d+)(.*)$/.exec(key)
    if (!inbox.rows || !match) return
    const [, method, id, suffix] = match
    const row = inbox.rows.find(r => r.id === id)
    if (method === 'PUT' && suffix === '/read') return () => ({})
    if (method === 'POST' && suffix === '/actions') return ({ body }) => {
      acts.push(body)
      if (inbox.failure) return { status: inbox.failure, code: inbox.failure, msg: '办理失败' }
      inbox.rows = inbox.rows.filter(r => r.task_id !== row.task_id)
      inbox.after?.()
      return {}
    }
    if (method !== 'GET') return
    return () => {
      const d = detail()
      d.instance = { ...instance, ...row, id }
      if (inbox.upload) {
        d.form_schema.fields.push({ id: 'proof', type: 'attachment', label: '凭证', widget: inbox.upload.widget })
        d.field_perms.proof = 'editable'
      }
      d.my_task_id = row && !inbox.reassigned.has(id) ? row.task_id : null
      d.tasks[0].id = d.my_task_id ?? 'old'
      if (!d.my_task_id) d.capabilities = []
      return { data: d }
    }
  }

  /** 不用登录就能调的 */
  const open = {
    'GET /api/v1/auth/captcha': () => ({ data: { is_enabled: false, expire_seconds: 300, uuid: 'u', image: '' } }),
    'POST /api/v1/auth/login': ({ body }) =>
      body.password === 'right'
        ? issue(body.username)
        : body.password === 'mfa'
          ? { data: { mfa_required: true, mfa_setup: false, mfa_token: 'challenge' } }
          : { status: 403, code: 403, msg: '用户名或密码有误' },
    'POST /api/v1/auth/mfa/verify': ({ body }) =>
      body.mfa_token === 'challenge' && body.otp === '123456' ? issue() : { status: 403, code: 403, msg: '动态码不对' },
    'POST /api/v1/auth/refresh': ({ cookie }) =>
      refresh && cookie.split('; ').includes(`fba_refresh_token=${refresh}`) ? issue() : denied,
    'POST /api/v1/auth/logout': () => {
      token = refresh = null
      return { cookies: [`fba_refresh_token=""; Max-Age=0; ${COOKIE_ATTRS}`, CLEAR_LEGACY] }
    },
  }
  /** token 不对一律 401 */
  const guarded = {
    'GET /api/v1/sys/users/me': () => ({ data: user }),
    'GET /api/v1/auth/codes': () => ({ data: [] }),
    'GET /api/v1/sys/notifications': () => ({ data: page([{
      id: '93', title: '审批催办', content: '请办理：出差；补充说明：周三前确认', category: 3, link: '/workflow/inbox?id=' + WF,
      created_time: instance.created_time, read_time: workflow.notifyRead ? instance.created_time : null,
    }]) }),
    'PUT /api/v1/sys/notifications/93/read': () => { workflow.notifyRead = true; return {} },
    'GET /api/v1/sys/notifications/unread-count': () => ({ data: { total: notice.read ? 0 : 1, requires_ack_count: notice.read ? 0 : 1 } }),
    'GET /api/v1/sys/notices/feed/banner': () => ({ data: [] }),
    'GET /api/v1/sys/notices/feed': () => ({ data: page([notice]) }),
    [`GET /api/v1/sys/notices/feed/${notice.id}`]: () => ({ data: notice }),
    [`PUT /api/v1/sys/notifications/${notice.notification_id}/read`]: () => {
      notice.read = true
      return {}
    },
    [`GET /api/v1/sys/files/targets/NOTICE/${notice.id}`]: () => ({ data: [FILE] }),
    // 路径里的雪花 ID 必须原样回来（硬纪律 6）
    [`GET /api/v1/sys/files/${FILE.id}/download`]: () => ({ bytes: new Uint8Array([1, 2, 3]) }),
    'GET /api/v1/sys/workflow/inbox/counts': () => ({ data: { todo: inbox.rows?.length ?? (pending() ? 1 : 0), cc_unread: 0 } }),
    ...Object.fromEntries(['todo', 'done', 'initiated', 'cc'].map(tab => [
      'GET /api/v1/sys/workflow/inbox/' + tab, ({ url }) => list(tab, url),
    ])),
    [`GET /api/v1/sys/workflow/instances/${WF}`]: () => ({ data: detail() }),
    [`PUT /api/v1/sys/workflow/instances/${WF}/read`]: () => ({}),
    [`POST /api/v1/sys/workflow/instances/${WF}/actions`]: ({ body }) => {
      acts.push(body)
      // 和真后端一样：办过的键重放成功，新键来办已经办完的单是冲突
      if (!done.has(body.key) && !pending()) return { status: 409, code: 409, msg: '这条待办已经处理过了' }
      if (body.action === 'custom' && !done.has(body.key)) {
        workflow.records.push({ action: 'custom', actor_id: '1', task_id: body.task_id, detail: { action_id: body.action_id } })
        workflow.task = null
        workflow.buttons = []
      }
      done.add(body.key)
      if (!loseReply) return {}
      loseReply = false
      return { status: 502, code: 502, msg: '网关没有收到答复' }
    },
    'GET /api/v1/sys/workflow/startable': () => ({ data: [startForm.definition] }),
    'GET /api/v1/sys/workflow/startable/leave': () => ({ data: startForm }),
    'POST /api/v1/sys/workflow/startable/leave/preview': () => ({
      data: { steps: [{ node_id: 'boss', name: '主管审批', type: 'approval', mode: 'any', users: [], outcome: 'pick' }] },
    }),
    'GET /api/v1/sys/workflow/drafts': () => ({ data: draft ? [{ code: 'leave' }] : [] }),
    'GET /api/v1/sys/workflow/drafts/leave': () => ({ data: draft }),
    'PUT /api/v1/sys/workflow/drafts/leave': ({ body }) => {
      draft = { ...body, updated_time: '2026-12-01T00:00:00Z' }
      return {}
    },
    'GET /api/v1/sys/workflow/directory/depts': () => ({ data: [{ id: DEPT, name: '研发部', parent_id: null }] }),
    'GET /api/v1/sys/workflow/directory/users': () => ({ data: [{ id: '2049629108245233711', nickname: '李四', username: 'lisi', dept_name: null }] }),
    'POST /api/v1/sys/workflow/files': ({ file }) => {
      uploads.push(file)
      return { data: { id: '2049629108245233712', name: file, size: 3, ext: 'pdf' } }
    },
    'POST /api/v1/sys/workflow/instances': ({ body }) => {
      starts.push(body)
      if (starts.length === 1) return { status: 422, code: 422, msg: '表单没填对', data: { hours: '工时不能超过 8' } }
      draft = null
      return { data: { instance_id: WF, replayed: false } }
    },
    'POST /api/v1/sys/files/upload': () => ({ data: { id: '3', name: 'a.png', public_url: '/uploads/a.png' } }),
    'PUT /api/v1/sys/users/me/avatar': ({ body }) => {
      user = { ...user, avatar: body.avatar }
      return {}
    },
  }

  return {
    calls, workflow, inbox,
    acts,
    starts,
    uploads,
    draft: () => draft,
    ids: { notice: notice.id, file: FILE.id, workflow: WF, dept: DEPT, user: '2049629108245233711', upload: '2049629108245233712' },
    file: FILE,
    notice,
    user: () => user,
    refreshValue: () => refresh,
    expireSession: () => { token = refresh = null },
    loseNextReply: () => void (loseReply = true),
    /** 让当前 token 失效，下一个请求会先 401，再续期 */
    expireToken: () => void (token = 'expired'),
    /** @returns {{status:number, text?:string, bytes?:Uint8Array, cookies:string[]}} */
    handle({ method, path: url, headers = {}, body, file }) {
      const path = url.split('?')[0]
      const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
      calls.push({ route: `${method} ${path}`, cookie: h.cookie ?? '', authorization: h.authorization ?? '' })
      const key = `${method} ${path}`
      const auth = token !== null && h.authorization === `Bearer ${token}`
      const handler = multiRoute(key) ?? guarded[key]
      const route = open[key] ?? (handler && (auth ? handler : () => denied))
      if (!route) return { status: 404, text: '{"code":404,"msg":"no route","data":null}', cookies: [] }
      const res = route({
        url,
        cookie: h.cookie ?? '',
        file,
        body: typeof body === 'string' && body ? JSON.parse(body) : {},
      })
      if (res.bytes) return { status: 200, bytes: res.bytes, cookies: [] }
      const { status = 200, code = 200, msg = 'ok', data = null, cookies = [] } = res
      return { status, text: JSON.stringify({ code, msg, data }), cookies, gate: file ? inbox.upload?.promise : res.gate }
    },
  }
}

export async function until(what, fn, ms = 5000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last) return last
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`等不到：${what}`)
}
