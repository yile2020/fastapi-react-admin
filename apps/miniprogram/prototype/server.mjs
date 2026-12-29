/**
 * 界面原型的本地演示服务：一个端口同时给 H5 产物和假接口，不连数据库、不连后端。
 *
 *   node prototype/server.mjs 8891=dist/h5 8892=<改前那份 dist/h5 的拷贝>
 *
 * 密码都是 123456，验证码填图上的数字（不核对）。换账号就是换状态：
 *   demo 正常 · empty 全空 · error 接口报错 · slow 一直在加载 · long 长文字 · staff 普通员工（没有管理权限） · mfa 二次验证
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
// 进程内固定样例时间，反复登录对照时单据时间相同。
const sampleTime = Date.now()
const ago = (ms) => new Date(sampleTime - ms).toISOString()
const day = (n) => new Date(sampleTime + n * DAY).toISOString().slice(0, 10)
const id = (n) => `20496291082452${String(n).padStart(5, '0')}`

const NAMES = ['员工甲', '员工乙', '员工丙', '员工丁', '员工戊', '员工己', '员工庚', '员工辛']
const DEPTS = [
  { id: id(101), name: '研发中心', parent_id: null },
  { id: id(102), name: '平台组', parent_id: id(101) },
  { id: id(103), name: '采购部', parent_id: null },
  { id: id(104), name: '行政部', parent_id: null },
]
const people = Array.from({ length: 26 }, (_, i) => ({
  id: id(200 + i),
  nickname: NAMES[i] ?? `测试用户 ${i + 1}`,
  username: `user${String(i + 1).padStart(2, '0')}`,
  dept_name: DEPTS[i % 4].name,
}))
const LONG = '华东区域第三季度办公场地搬迁及配套网络、门禁、会议室音视频设备统一采购与安装调试项目'
const LONG_WORD = 'PO-2026-EASTCHINA-OFFICE-RELOCATION-0000000001283746-REV-B'

const FILES = {
  [id(301)]: { id: id(301), original_name: '供应商报价单.pdf', size: 482_133 },
  [id(302)]: { id: id(302), original_name: '停机影响范围说明（含各系统负责人与回退步骤）.xlsx', size: 1_482_133 },
}

/* ── 表单 ── */

const section = (fid, label) => ({ id: fid, type: 'description', widget: 'section', label })
const purchase = [
  section('s1', '基本信息'),
  { id: 'who', type: 'text', label: '申请人', required: true },
  { id: 'dept', type: 'dept', label: '申请部门', required: true },
  { id: 'name', type: 'text', label: '采购事项', required: true, placeholder: '例如：会议室投影仪' },
  { id: 'why', type: 'textarea', label: '采购理由', required: true, helpText: '写清楚用在哪里、现在缺什么' },
  section('s2', '采购信息'),
  { id: 'kind', type: 'select', label: '类别', required: true, options: [{ label: '办公设备', value: 'office' }, { label: '服务器', value: 'server' }, { label: '软件授权', value: 'soft' }] },
  { id: 'way', type: 'select', widget: 'radio', label: '采购方式', options: [{ label: '询价', value: 'ask' }, { label: '指定供应商', value: 'fixed' }] },
  { id: 'due', type: 'date', label: '期望到货', required: true },
  { id: 'items', type: 'table', label: '明细', columns: [{ id: 'what', type: 'text', label: '名称', required: true }, { id: 'n', type: 'number', label: '数量' }, { id: 'price', type: 'amount', label: '单价' }] },
  { id: 'total', type: 'amount', label: '合计' },
  { id: 'quote', type: 'attachment', label: '报价单' },
]
const purchaseData = {
  who: '员工乙', dept: id(101), name: '会议室投影仪', why: '三楼会议室的投影仪亮度不够，白天开会看不清，维修报价接近新机价格。',
  kind: 'office', way: 'ask', due: day(12), total: '8600.00', quote: [id(301)],
  items: [{ what: '激光投影仪', n: 1, price: '7800.00' }, { what: '吊装支架', n: 1, price: '800.00' }],
}
const handle = [
  section('s3', '办理信息'),
  { id: 'po', type: 'text', label: '采购单号', required: true, placeholder: '下单后填写' },
  { id: 'vendor', type: 'text', label: '供应商' },
  { id: 'arrive', type: 'date', label: '预计到货' },
]
const leave = [
  { id: 'kind', type: 'select', label: '请假类型', required: true, options: [{ label: '年假', value: 'y' }, { label: '事假', value: 'a' }, { label: '病假', value: 's' }] },
  { id: 'range', type: 'daterange', label: '起止日期', required: true },
  { id: 'days', type: 'number', label: '天数', calc: { kind: 'days', field: 'range' } },
  { id: 'to', type: 'user', label: '工作交接人' },
  { id: 'why', type: 'textarea', label: '请假事由' },
]
const leaveData = { kind: 'y', range: [day(3), day(5)], days: 3, to: id(202), why: '回老家办事。' }
const english = [
  section('s1', 'Basic information'),
  { id: 'who', type: 'text', label: 'Requester' },
  { id: 'name', type: 'text', label: 'Item' },
  { id: 'due', type: 'date', label: 'Expected delivery date' },
  { id: 'total', type: 'amount', label: 'Total' },
  { id: 'why', type: 'textarea', label: 'Business justification' },
]
const perms = (fields, editable = []) => Object.fromEntries(fields.map((f) => [f.id, editable.includes(f.id) ? 'editable' : 'readonly']))

const CAPS = (...on) => on.map((x) => (Array.isArray(x) ? { action: x[0], enabled: false, reason: x[1] } : { action: x, enabled: true, reason: null }))
const APPROVER = CAPS('approve', 'reject', 'transfer', 'add_sign', 'send_back', 'cc', ['remind', '只有发起人可以催办'])

const task = (n, o) => ({
  id: id(400 + n), node_id: 'n1', node_name: '部门经理审批', assignee_id: id(1), assignee_name: '演示员', batch: 1, due_time: null, read_time: null,
  status: 'pending', decision: null, opinion: null, created_time: ago(20 * HOUR), finished_time: null, ...o,
})
const MODEL = { version: 1, root: { id: 'start', type: 'start', name: '发起', children: [{ id: 'n0', mode: 'or' }, { id: 'n1', mode: 'or' }, { id: 'n2', mode: 'and' }] } }

/** 一张单。`who` = 发起人在 people 里的下标，-1 是当前账号 */
function doc(n, o) {
  const mine = o.who === -1
  const user = mine ? { id: id(1), nickname: '演示员' } : people[o.who ?? 1]
  const status = o.status ?? 'running'
  const base = {
    id: id(n), seq: 120 + n, title: o.title ?? `${user.nickname}的${o.def}`, summary: o.summary ?? null, definition_name: o.def, definition_code: o.code,
    status, initiator_id: user.id, initiator_name: user.nickname, created_time: ago(o.at + HOUR), finished_time: status === 'running' ? null : ago(o.at / 2),
    urgent: !!o.urgent, business_status: o.business ?? null,
  }
  const first = task(n * 10, { id: id(4000 + n * 10), node_id: 'n0', node_name: '直属主管审批', assignee_id: people[2].id, assignee_name: people[2].nickname, status: 'done', decision: 'approve', opinion: '同意，请尽快处理。', created_time: ago(o.at + HOUR), finished_time: ago(o.at) })
  const own = task(n * 10 + 1, { id: id(4000 + n * 10 + 1), node_id: o.node ?? 'n1', node_name: o.nodeName ?? '部门经理审批', created_time: ago(o.at) })
  const tasks = o.tasks ?? (o.my ? [first, own] : status === 'running' ? [first, { ...own, assignee_id: people[4].id, assignee_name: people[4].nickname, read_time: ago(HOUR) }] : status === 'withdrawn' ? [first] : [first, { ...own, assignee_id: people[4].id, assignee_name: people[4].nickname, status: 'done', decision: status === 'approved' ? 'approve' : status === 'terminated' ? 'cancel' : 'reject', opinion: status === 'rejected' ? '预算这个月已经用完，下个月再提。' : null, finished_time: ago(o.at / 2) }])
  const fields = o.fields
  return {
    row: { ...base, task_id: own.id, node_name: own.node_name, arrived_time: ago(o.at), handled_time: ago(o.at / 2), cc_id: id(5000 + n), read_time: o.read ? ago(HOUR) : null, cc_time: ago(o.at) },
    detail: {
      instance: base, form_schema: { schemaVersion: 1, fields }, form_data: o.data, field_perms: perms(fields, o.editable), model: MODEL,
      tasks, records: o.records ?? [], ccs: [], files: { [id(301)]: { name: '供应商报价单.pdf' } }, waiting: [],
      forecast: status === 'running' ? [{ node_id: 'n2', name: '财务审批', type: 'approval', mode: 'or', users: [{ name: people[6].nickname }], outcome: 'ok' }, { node_id: 'n3', name: '抄送行政', type: 'cc', mode: 'or', users: [{ name: people[7].nickname }], outcome: 'ok' }] : [],
      send_back_targets: [{ node_id: 'start', name: '发起人' }, { node_id: 'n0', name: '直属主管审批' }],
      capabilities: o.caps ?? [], my_task_id: o.my ? own.id : null, business_status: o.business ?? null, business_actions: o.actions, select_nodes: o.select,
    },
  }
}

const PURCHASE_SUM = `申请人：员工乙；采购事项：会议室投影仪；采购理由：三楼会议室的投影仪亮度不够，白天开会看不清，维修报价接近新机价格。`
const LEAVE_SUM = `请假类型：年假；起止日期：${day(3)} ~ ${day(5)}；天数：3`

function seed(who) {
  const long = who === 'long'
  const docs = [
    doc(1, { my: true, who: 1, def: '采购申请', code: 'purchase', at: 35 * MIN, urgent: true, fields: purchase, data: purchaseData, summary: PURCHASE_SUM, caps: APPROVER }),
    doc(2, { my: true, who: 3, def: '采购申请', code: 'purchase', at: 5 * HOUR, nodeName: '采购员办理', fields: [...purchase, ...handle], data: { ...purchaseData, who: '员工丁', name: '开发用笔记本 2 台', why: '两位新同事下周入职。' }, editable: ['po', 'vendor', 'arrive'], summary: '申请人：员工丁；采购事项：开发用笔记本 2 台；采购理由：两位新同事下周入职。', caps: APPROVER }),
    doc(3, { my: true, who: 4, def: '采购申请', code: 'purchase', at: 2 * DAY, nodeName: '采购员办理', business: '待采购', actions: [
      { id: 'finish', name: long ? '完成全部办公设备采购并提交至验收小组逐项核对到货明细及供应商交付记录' : '完成采购', style: 'primary', target: 'next', opinion: 'optional', validate: true, businessStatus: '待验收' },
      { id: 'back', name: '退回补充', style: 'default', target: 'return', targetNodeId: 'start', opinion: 'required', validate: false, businessStatus: '待补充' },
      { id: 'cancel', name: '取消采购', style: 'danger', target: 'cancel', opinion: 'required', validate: false, businessStatus: '已取消' },
    ], fields: [...purchase, ...handle], editable: ['po', 'vendor', 'arrive'], data: { ...purchaseData, who: '员工戊', name: '机房空调滤网', why: '每半年更换一次。', po: 'PO-0123' }, summary: '申请人：员工戊；采购事项：机房空调滤网；采购理由：每半年更换一次。', caps: CAPS('transfer', 'cc') }),
    doc(4, {
      my: true, who: -1, def: '请假', code: 'leave', at: 3 * DAY, node: 'start', nodeName: '发起申请', fields: leave, data: leaveData, editable: leave.map((f) => f.id), summary: LEAVE_SUM, caps: CAPS('approve', 'withdraw'),
      records: [{ id: '1', task_id: null, action: 'send_back', actor_type: 'user', actor_name: '员工乙', node_id: 'n1', node_name: '部门经理审批', target_user_name: null, opinion: '这几天有上线安排，请往后挪一周。', detail: { to: 'start' }, created_time: ago(3 * DAY) }],
      select: [{ id: 'n2', name: '主管审批', selected: [people[2].id] }],
    }),
    doc(5, { who: -1, def: '请假', code: 'leave', at: 6 * DAY, status: 'approved', fields: leave, data: leaveData, summary: LEAVE_SUM, caps: [], read: true }),
    doc(6, { who: -1, def: '采购申请', code: 'purchase', at: 9 * DAY, status: 'rejected', fields: purchase, data: { ...purchaseData, who: '演示员', name: '升降桌' }, summary: '申请人：演示员；采购事项：升降桌；采购理由：腰不好。', caps: [] }),
    doc(7, { who: -1, def: '用章申请', code: 'seal', at: 12 * DAY, status: 'withdrawn', fields: leave, data: leaveData, summary: null, caps: [], read: true }),
    doc(8, { who: -1, def: '采购申请', code: 'purchase', at: 26 * HOUR, fields: purchase, data: { ...purchaseData, who: '演示员', name: '白板' }, summary: '申请人：演示员；采购事项：白板；采购理由：小会议室没有白板。', caps: CAPS('remind', 'withdraw', 'cc') }),
    doc(9, { who: 5, def: '采购申请', code: 'purchase', at: 20 * DAY, status: 'terminated', fields: purchase, data: purchaseData, summary: PURCHASE_SUM, caps: [] }),
    doc(10, { my: true, who: 5, title: 'Office projector request', def: 'Purchase request', code: 'purchase', at: 8 * HOUR, nodeName: 'Department manager', fields: english, data: { who: 'Demo', name: 'Meeting room projector', due: day(12), total: '8600.00', why: 'The current one is too dim to read in daylight.' }, summary: 'Requester：Demo；Item：Meeting room projector；Total：8600.00', caps: APPROVER }),
  ]
  if (long)
    docs.unshift(doc(20, {
      my: true, who: 1, title: `员工乙提交的${LONG}（第二次修改后重新提交）`, def: '固定资产与工程服务类联合采购申请', code: 'purchase', at: 40 * DAY, urgent: true, nodeName: '集团采购委员会复核与会签', business: '已提交供应商确认，等待回签合同扫描件',
      fields: [...purchase, { id: 'code', type: 'text', label: '历史合同编号及对应的补充协议编号' }], data: { ...purchaseData, name: LONG, why: `${LONG}。`.repeat(4), code: LONG_WORD, items: [{ what: LONG, n: 1200, price: '1234567890.00' }] },
      summary: `申请人：员工乙；采购事项：${LONG}；采购理由：${`${LONG}。`.repeat(4)}`, caps: APPROVER,
    }))
  const notices = [
    { id: id(601), title: long ? `关于${LONG}期间各系统停机安排的紧急通知` : '本周六 22:00 起系统停机维护', level: 2, pinned: true, require_ack: true, read: false, attachment_count: 1, notification_id: id(701), created_time: ago(2 * HOUR), content: '<p>本周六 22:00 到周日 02:00 停机维护，期间<strong>无法登录、无法审批</strong>。</p><p>请提前办完手上的单子：</p><ul><li>采购申请请在周五下班前提交</li><li>请假申请不受影响，周日恢复后照常审批</li></ul><h3>影响范围</h3><p>网页端、手机端和小程序都会停。恢复后不用重新登录。</p>' },
    { id: id(602), title: '新版报销流程下周一启用', level: 1, pinned: false, require_ack: false, read: false, attachment_count: 0, notification_id: id(702), created_time: ago(2 * DAY), content: '<p>下周一起，报销单要先选项目再填明细。</p>' },
    { id: id(603), title: '春节放假安排', level: 0, pinned: false, require_ack: false, read: true, attachment_count: 2, notification_id: id(703), created_time: ago(33 * DAY), updated_time: ago(30 * DAY), content: '<p>放假时间以人事通知为准。</p>' },
  ]
  const note = (n, o) => ({ id: id(710 + n), title: '', content: '', category: 3, link: null, read_time: null, source: null, attachment_count: 0, requires_ack: false, deletable: true, ...o })
  const messages = [
    note(1, { title: '员工乙的采购申请等你审批', content: PURCHASE_SUM, link: `/workflow/inbox?id=${id(1)}`, created_time: ago(35 * MIN) }),
    note(2, { title: notices[0].title, content: '本周六 22:00 到周日 02:00 停机维护，期间无法登录、无法审批。请提前办完手上的单子。', category: 1, source: `notice:${id(601)}`, requires_ack: true, deletable: false, attachment_count: 1, created_time: ago(2 * HOUR) }),
    note(3, { title: '你的采购申请被驳回', content: '预算这个月已经用完，下个月再提。', link: `/workflow/inbox?id=${id(6)}`, read_time: ago(DAY), created_time: ago(4 * DAY) }),
    note(4, { title: '导出任务完成', content: '用户列表.xlsx 已生成，请在网页端下载。', category: 2, read_time: ago(DAY), created_time: ago(5 * DAY) }),
    note(5, { title: '密码 30 天内到期', content: '请及时修改密码，到期后需要先改密码才能登录。', category: 0, read_time: ago(DAY), created_time: ago(8 * DAY) }),
  ]
  const user = {
    id: id(1), uuid: 'u', username: who, nickname: long ? '演示员（华东区域采购与资产管理负责人）' : '演示员', avatar: null, email: long ? 'a-very-long-mailbox-name.for-layout-check@example.com' : 'demo@example.com', phone: '13800000000',
    status: 1, is_superuser: who !== 'staff', is_staff: who !== 'staff', join_time: ago(400 * DAY), last_login_time: ago(DAY), timezone: 'Asia/Shanghai',
    dept: long ? '华东区域运营中心 / 采购与资产管理部 / 固定资产组' : '采购部', roles: long ? ['超级管理员', '采购负责人', '资产盘点员', '公告发布人', '流程设计员'] : ['采购负责人'],
  }
  return { docs, notices, messages, user, drafts: {}, empty: who === 'empty' }
}

const DEFS = [
  { id: '1', code: 'purchase', name: '采购申请', category: '行政', description: '设备、软件、服务的采购，金额不限', sort: 1 },
  { id: '2', code: 'seal', name: '用章申请', category: '行政', description: null, sort: 2 },
  { id: '3', code: 'leave', name: '请假', category: '人事', description: '年假、事假、病假', sort: 3 },
  { id: '4', code: 'trip', name: '出差申请', category: null, description: null, sort: 4 },
]
const formOf = (code) => (code === 'purchase' ? purchase : leave)

const page = (items, query, size = Number(query.get('size') ?? 20)) => {
  const n = Number(query.get('page') ?? 1)
  return { items: items.slice((n - 1) * size, n * size), total: items.length, page: n, size, total_pages: Math.max(1, Math.ceil(items.length / size)) }
}

/* ── 接口 ── */

const fail = (status, msg) => ({ status, msg })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const tokenOf = (who) => `e30.${Buffer.from(JSON.stringify({ sub: id(1), who })).toString('base64url')}.sig`

const captcha = readFile(new URL('./captcha.jpg', import.meta.url)).then((b) => b.toString('base64'))

async function route({ method, path: p, query, body, who, store }) {
  const key = `${method} ${p}`
  if (key === 'GET /api/v1/auth/login-hints') return { data: { demo_username: 'demo', demo_password: '123456', contact_url: '', contact_url_en: '' } }
  if (key === 'GET /api/v1/oauth2/oidc/enabled' || key === 'GET /api/v1/auth/passkey/enabled') return { data: { enabled: false } }
  if (key === 'GET /api/v1/sys/notices/public') return { data: [] }
  if (key === 'GET /api/v1/auth/captcha') return { data: { is_enabled: true, expire_seconds: 300, uuid: 'u', image: await captcha } }
  if (key === 'POST /api/v1/auth/login') {
    await wait(1000) // 留出可见的提交中状态
    if (!['demo', 'empty', 'error', 'slow', 'long', 'staff', 'mfa'].includes(body.username) || body.password !== '123456') return fail(403, '用户名或密码有误')
    if (body.username === 'mfa') return { data: { mfa_required: true, mfa_setup: false, mfa_token: 'demo' } }
    return { login: body.username }
  }
  if (key === 'POST /api/v1/auth/mfa/verify') return body.otp === '123456' ? { login: 'demo' } : fail(403, '动态码不对')
  if (key === 'POST /api/v1/auth/logout') return { logout: true }
  if (!who) return fail(401, 'expired')
  if (key === 'POST /api/v1/auth/refresh') return { login: who }

  const s = store
  if (key === 'GET /api/v1/sys/users/me') return { data: s.user }
  if (key === 'GET /api/v1/sys/configs/dev-sandbox-gate') return { data: [
    { key: 'MOBILE_DEMO', value: 'true' },
    { key: 'DEV_CONFIG_STATUS', value: '1' },
    { key: 'DEV_SANDBOX_ENABLED', value: who === 'staff' ? 'false' : 'true' },
  ] }
  if (key === 'GET /api/v1/sys/menus/sidebar') return { data: [] }
  if (key === 'GET /api/v1/sys/notices/feed/popups') return { data: [] }
  if (key === 'GET /api/v1/sys/users/me/preferences/dashboard.layout') return { data: { value: null } }
  if (p === '/api/v1/auth/heartbeat') return {}
  if (key === 'GET /api/v1/auth/codes') return { data: [] }
  if (who === 'slow') await wait(600_000)
  if (who === 'error') return fail(500, '服务器内部错误，请稍后再试')

  const rowsOf = (tab) => {
    if (s.empty) return []
    const own = s.docs.filter((d) => d.detail.instance.initiator_id === id(1))
    const rest = s.docs.filter((d) => !d.detail.my_task_id && d.detail.instance.initiator_id !== id(1))
    return (tab === 'todo' ? s.docs.filter((d) => d.detail.my_task_id) : tab === 'initiated' ? own : tab === 'done' ? [...rest, ...own.filter((d) => d.detail.instance.status !== 'running')] : [...own.filter((d) => d.detail.instance.status !== 'running'), ...rest]).map((d) => d.row)
  }
  const m = (re) => re.exec(p)
  let x
  const notices = s.empty ? [] : s.notices
  const messages = s.empty ? [] : s.messages
  const readNotice = (nid) => {
    for (const n of s.notices) if (n.notification_id === nid || `notice:${n.id}` === s.messages.find((q) => q.id === nid)?.source) n.read = true
    for (const q of s.messages) if (q.id === nid || s.notices.some((n) => n.read && q.source === `notice:${n.id}`)) q.read_time ??= ago(0)
  }

  if (key === 'GET /api/v1/sys/notifications/unread-count') {
    const un = messages.filter((n) => !n.read_time)
    return { data: { total: un.length, requires_ack_count: un.filter((n) => n.requires_ack).length } }
  }
  if (key === 'PUT /api/v1/sys/notifications/read-all') { for (const n of s.messages) if (!n.requires_ack) n.read_time ??= ago(0); return {} }
  if (key === 'GET /api/v1/sys/notifications') return { data: page(messages.filter((n) => query.get('unread') !== 'true' || !n.read_time), query) }
  if ((x = m(/^\/api\/v1\/sys\/notifications\/(\d+)\/read$/))) { readNotice(x[1]); return {} }
  if (method === 'DELETE' && (x = m(/^\/api\/v1\/sys\/notifications\/(\d+)$/))) { s.messages = s.messages.filter((n) => n.id !== x[1]); return {} }
  if (key === 'GET /api/v1/sys/notices/feed/banner') return { data: notices.filter((n) => n.level === 2 && n.pinned && !n.read) }
  if (key === 'GET /api/v1/sys/notices/feed') return { data: page(notices, query) }
  if ((x = m(/^\/api\/v1\/sys\/notices\/feed\/(\d+)$/))) { const n = s.notices.find((q) => q.id === x[1]); return n ? { data: n } : fail(404, '公告不存在') }
  if (m(/^\/api\/v1\/sys\/files\/targets\//)) return { data: [FILES[id(302)]] }
  if ((x = m(/^\/api\/v1\/sys\/files\/(\d+)$/))) return FILES[x[1]] ? { data: FILES[x[1]] } : fail(404, '文件不存在')
  if (m(/\/download$/)) return { bytes: Buffer.from('demo') }
  if (key === 'POST /api/v1/sys/files/upload') return fail(400, '演示环境不能换头像')

  if (key === 'GET /api/v1/sys/users') {
    const kw = query.get('username') ?? ''
    const st = query.get('status')
    const all = (s.empty ? [] : people).map((u, i) => ({ ...u, avatar: null, status: i % 7 === 5 ? 0 : 1, dept: { name: u.dept_name }, roles: [{ name: i % 3 ? '员工' : '审批人' }] }))
    return { data: page(all.filter((u) => u.username.includes(kw) && (!st || String(u.status) === st)), query) }
  }
  if ((x = m(/^\/api\/v1\/sys\/users\/(\d+)$/))) {
    const u = people.find((q) => q.id === x[1])
    return u ? { data: { ...u, avatar: null, status: 1, email: `${u.username}@example.com`, phone: '13800000001', is_superuser: false, is_staff: true, join_time: ago(300 * DAY), last_login_time: ago(3 * HOUR), dept: { name: u.dept_name }, roles: [{ name: '员工' }, { name: '审批人' }] } } : fail(404, '用户不存在')
  }
  if (key === 'PUT /api/v1/sys/users/me/nickname') { s.user = { ...s.user, nickname: body.nickname }; return {} }
  if (key === 'PUT /api/v1/sys/users/me/timezone') { s.user = { ...s.user, timezone: body.timezone }; return {} }
  if (key === 'PUT /api/v1/sys/users/me/password') return body.old_password === '123456' ? {} : fail(400, '当前密码不对')

  const W = '/api/v1/sys/workflow'
  if (key === `GET ${W}/inbox/counts`) return { data: { todo: rowsOf('todo').length, cc_unread: rowsOf('cc').filter((r) => !r.read_time).length } }
  if ((x = m(/\/workflow\/inbox\/(todo|done|initiated|cc)$/))) return { data: page(rowsOf(x[1]), query) }
  if ((x = m(/\/workflow\/instances\/(\d+)(\/[a-z-]+)?$/))) {
    const d = s.docs.find((q) => q.detail.instance.id === x[1])
    if (!d) return fail(404, '审批单不存在')
    if (!x[2]) return { data: d.detail }
    if (x[2] === '/cc-read') d.row.read_time = ago(0)
    if (x[2] === '/actions') {
      const action = body.action === 'custom' && d.detail.business_actions?.find((b) => b.id === body.action_id)
      if (action) {
        d.detail.business_status = d.detail.instance.business_status = d.row.business_status = action.businessStatus
        d.detail.business_actions = []
      }
      if (!action && !['approve', 'reject', 'transfer', 'send_back', 'add_sign', 'withdraw'].includes(body.action)) return {}
      const own = d.detail.tasks.find((q) => q.id === d.detail.my_task_id)
      if (own) Object.assign(own, { status: 'done', decision: body.action === 'reject' ? 'reject' : 'approve', opinion: body.opinion ?? null, finished_time: ago(0) })
      const status = action?.target === 'cancel' ? 'terminated' : body.action === 'reject' ? 'rejected' : body.action === 'withdraw' ? 'withdrawn' : 'running'
      Object.assign(d.detail, { my_task_id: null, capabilities: [], field_perms: perms(d.detail.form_schema.fields), form_data: { ...d.detail.form_data, ...body.form } })
      for (const t of [d.detail.instance, d.row]) Object.assign(t, { status, finished_time: status === 'running' ? null : ago(0) })
    }
    return {}
  }
  if (key === `GET ${W}/startable`) return { data: s.empty ? [] : DEFS }
  if (key === `GET ${W}/drafts`) return { data: Object.keys(s.drafts).map((code) => ({ code })) }
  if ((x = m(/\/workflow\/drafts\/(\w+)$/))) {
    if (method === 'PUT') s.drafts[x[1]] = { ...body, updated_time: ago(0) }
    if (method === 'DELETE') delete s.drafts[x[1]]
    return { data: method === 'GET' ? (s.drafts[x[1]] ?? null) : null }
  }
  if ((x = m(/\/workflow\/startable\/(\w+)\/preview$/)))
    return { data: { steps: [
      { node_id: 'n0', name: '直属主管审批', type: 'approval', mode: 'or', users: (body.selected?.n0 ?? []).map((u) => ({ name: people.find((q) => q.id === u)?.nickname })), outcome: body.selected?.n0?.length ? 'ok' : 'pick' },
      { node_id: 'n2', name: '财务审批', type: 'approval', mode: 'or', users: [{ name: people[6].nickname }, { name: people[7].nickname }], outcome: 'ok' },
    ] } }
  if ((x = m(/\/workflow\/startable\/(\w+)$/))) return { data: { definition: DEFS.find((d) => d.code === x[1]), form: { schemaVersion: 1, fields: formOf(x[1]) }, model: { root: {} }, select_nodes: [{ id: 'n0', name: '直属主管审批' }] } }
  if (key === `POST ${W}/instances`) {
    const def = DEFS.find((d) => d.code === body.code)
    const fields = formOf(body.code)
    const n = 30 + s.docs.length
    const summary = fields.filter((f) => ['text', 'textarea', 'date', 'number'].includes(f.type) && body.form[f.id]).slice(0, 3).map((f) => `${f.label}：${body.form[f.id]}`).join('；')
    s.docs.unshift(doc(n, { who: -1, def: def.name, code: def.code, at: 0, urgent: body.urgent, fields, data: body.form, summary, caps: CAPS('remind', 'withdraw', 'cc') }))
    delete s.drafts[body.code]
    return { data: { instance_id: id(n), replayed: false } }
  }
  if (key === `GET ${W}/directory/depts`) return { data: DEPTS }
  if (key === `GET ${W}/directory/users`) {
    const ids = query.get('ids')?.split(',')
    const kw = query.get('keyword') ?? ''
    return { data: ids ? people.filter((u) => ids.includes(u.id)) : people.filter((u) => u.nickname.includes(kw) || u.username.includes(kw)) }
  }
  if (key === `GET ${W}/directory/records`) return { data: [] }
  if (key === `POST ${W}/files`) return { data: { id: id(301), name: '供应商报价单.pdf', size: 482_133 } }
  return fail(404, `没有这个演示接口：${key}`)
}

/* ── HTTP ── */

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' }

function serve(port, dir) {
  const root = path.resolve(dir)
  const webStores = new Map()
  const catalog = fileURLToPath(new URL('../dist/catalog', import.meta.url))
  const appPreview = fileURLToPath(new URL('../../mobile/preview/dist', import.meta.url))
  const demo = fileURLToPath(new URL('../dist/demo', import.meta.url))
  const mobileStores = new Map()
  createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const mobileApi = url.pathname.startsWith('/mobile-demo/api/')
    const stores = mobileApi ? mobileStores : webStores
    const cookieName = (mobileApi ? 'mp_demo_' : 'demo_who_') + port
    const authPath = (mobileApi ? '/mobile-demo' : '') + '/api/v1/auth'
    if (mobileApi) url.pathname = url.pathname.slice('/mobile-demo'.length)
    if (!url.pathname.startsWith('/api/')) {
      const mount = ['/mobile-sandbox', '/app-sandbox', '/mobile-demo'].find(prefix => url.pathname.startsWith(prefix + '/'))
      const base = mount === '/mobile-sandbox' ? catalog : mount === '/mobile-demo' ? demo : mount ? appPreview : root
      const pathname = mount ? url.pathname.slice(mount.length) : url.pathname
      const file = path.join(base, path.extname(pathname) ? pathname : 'index.html')
      const buf = file.startsWith(base + path.sep) ? await readFile(file).catch(() => null) : null
      res.writeHead(buf ? 200 : 404, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
      return res.end(buf ?? 'not found')
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString()
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    const cookie = req.headers.cookie?.split('; ').find((item) => item.startsWith(cookieName + '='))?.split('=')[1]
    let who = url.pathname.startsWith('/api/v1/auth/') ? cookie : undefined
    if (bearer) {
      try { who = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString()).who } catch { who = undefined }
    }
    if (who && !stores.has(who)) stores.set(who, seed(who))
    let body = {}
    try { body = JSON.parse(raw) } catch { /* 上传文件不是 JSON */ }
    const out = await route({ method: req.method, path: url.pathname, query: url.searchParams, body, who, store: stores.get(who) })
    const headers = { 'content-type': 'application/json; charset=utf-8' }
    if (out.bytes) return res.end(out.bytes)
    if (out.login) {
      // 每次从登录页进来都是一份新数据，点乱了重新登录就好
      if (url.pathname !== '/api/v1/auth/refresh') stores.set(out.login, seed(out.login))
      headers['set-cookie'] = `${cookieName}=${out.login}; HttpOnly; Path=${authPath}; SameSite=Lax`
      out.data = { access_token: tokenOf(out.login) }
    }
    if (out.logout) headers['set-cookie'] = `${cookieName}=; Max-Age=0; Path=${authPath}`
    const { status = 200, msg = 'ok', data = null } = out
    res.writeHead(status, headers)
    res.end(JSON.stringify({ code: status, msg, data }))
  }).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}  ←  ${root}`))
}

for (const arg of process.argv.slice(2)) serve(Number(arg.split('=')[0]), arg.split('=')[1])
