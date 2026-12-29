import { expect, it } from 'vitest'
import type { BusinessAction } from './workflow-business'
import { isKnownAction, splitActions, settledBy, workflowIdOf, businessRequest, canRunAction, customPayload } from './workflow-business'

const task = '4000000000000000001'
const back: BusinessAction = {
  id: 'back',
  target: 'return',
  targetNodeId: 's',
  businessStatus: 'returned',
  style: 'default',
  name: 'Back',
  validate: false,
  opinion: 'required',
}
const d = {
  my_task_id: task,
  business_actions: [back, { ...back, id: 'done', target: 'next', opinion: 'none', validate: true }],
  field_perms: { order: 'editable', note: 'editable', price: 'readonly', old: 'editable' },
  form_schema: {
    schemaVersion: 1,
    fields: [
      { id: 'order', type: 'text', label: 'Order', required: true },
      { id: 'note', type: 'text', label: 'Note' },
      { id: 'old', type: 'text', label: 'Old', visibleWhen: { var: 'order', op: 'eq', value: 'old' } },
    ],
  },
  form_data: { note: 'clear' },
} satisfies Parameters<typeof businessRequest>[0]
const patch = { order: 'P-1', note: null, old: 'inactive', price: 100 }

it('requires current authorization and matching task even if a model has a button', () => {
  const revoked = { ...d, business_actions: [] }
  expect(businessRequest(revoked, task, 'done', '', patch)).toEqual({ ok: false, reason: 'gone' })
  expect(businessRequest(d, '4000000000000000002', 'done', '', patch)).toEqual({ ok: false, reason: 'gone' })
  expect(businessRequest(d, task, 'other', '', patch)).toEqual({ ok: false, reason: 'gone' })
})

it('omits form for nonvalidating actions and still requires a comment', () => {
  expect(businessRequest(d, task, 'back', ' ', patch)).toEqual({ ok: false, reason: 'opinion' })
  const result = businessRequest(d, task, 'back', ' retry ', patch)
  if (!result.ok) throw Error(result.reason)
  const { body } = result
  expect(body).not.toHaveProperty('form')
  const contaminated = { ...body, resume: false, selected: null, target: 'next' }
  expect(JSON.parse(JSON.stringify(customPayload(contaminated, 'key')))).toStrictEqual({
    action: 'custom',
    task_id: task,
    action_id: 'back',
    opinion: 'retry',
    key: 'key',
  })
})

it('sends only active edits, including explicit clear, and no forbidden opinion', () => {
  expect(businessRequest(d, task, 'done', '', {})).toEqual({ ok: false, reason: 'missing', missing: { order: 'Order' } })
  expect(businessRequest(d, task, 'done', 'ignored', patch)).toStrictEqual({ ok: true, body: {
    action: 'custom',
    task_id: task,
    action_id: 'done',
    form: { order: 'P-1', note: null },
  } })
})

it('退回提交须同时有当前权限和原选目标，目标失效不能改投默认项', () => {
  const capability = { action: 'send_back' as const, enabled: true, reason: null }
  const targets = [{ node_id: 'start', name: '发起人' }, { node_id: 'check', name: '主管' }]
  const current = { capabilities: [capability], send_back_targets: targets }
  expect(canRunAction(current, 'send_back', 'start')).toBe(true)
  expect(canRunAction({ ...current, send_back_targets: targets.slice(1) }, 'send_back', 'start')).toBe(false)
  expect(canRunAction({ ...current, capabilities: [] }, 'send_back', 'start')).toBe(false)
  expect(canRunAction({ ...current, capabilities: [{ ...capability, enabled: false }] }, 'send_back', 'start')).toBe(false)
})

it('按样式选主操作，其余保持配置顺序和长名称', () => {
  const danger = { ...back, style: 'danger' as const }
  expect(splitActions([]).primary).toBeUndefined()
  expect(splitActions([danger])).toEqual({ primary: danger, more: [] })
  expect(splitActions([danger, back, { ...danger, id: '3' }]).primary).toBe(back)
  const buttons = Array.from({ length: 32 }, (_, i): BusinessAction =>
    ({ ...back, name: '长'.repeat(64), id: String(i), style: i >= 20 ? 'primary' : 'default' }))
  expect(splitActions(buttons)).toEqual({ primary: buttons[20], more: [...buttons.slice(0, 20), ...buttons.slice(21)] })
})

it('未知配置不能办理，禁用意见和免校验不产生多余键', () => {
  for (const field of ['target', 'opinion', 'style', 'validate']) {
    const b = { ...back, [field]: 'other' }
    expect(isKnownAction(b)).toBe(false)
    expect(businessRequest({ ...d, business_actions: [b] }, task, b.id, 'ok', patch)).toEqual({ ok: false, reason: 'gone' })
  }
  const result = businessRequest({ ...d, business_actions: [{ ...back, opinion: 'optional' }] }, task, back.id, ' ', patch)
  if (!result.ok) throw Error(result.reason)
  expect(customPayload(result.body, '12345678')).toStrictEqual({ action: 'custom', key: '12345678', action_id: 'back', task_id: task })
})

it('只认本人、同任务、同按钮的成功记录，通知 ID 原样传递', () => {
  const records = [{ actor_id: 'me', task_id: task, action: 'custom', detail: { action_id: 'finish' } }]
  expect(settledBy({ records }, 'me', task, 'finish')).toBe(true)
  expect(settledBy({ records }, 'other', task, 'finish')).toBe(false)
  expect(settledBy({ records }, 'me', '2', 'finish')).toBe(false)
  expect(settledBy({ records }, 'me', task, 'cancel')).toBe(false)
  expect(workflowIdOf('/workflow/inbox?id=' + task)).toBe(task)
  expect(workflowIdOf('/workflow/inbox?id=1&x=2')).toBeNull()
})
