import { expect, it } from 'vitest'
import type { BusinessAction, InstanceDetail } from './api'
import { businessRequest, canRunAction, customPayload } from './business-action'

const task = '4000000000000000001'
const t = (key: string) => key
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
  const revoked = { ...d, business_actions: [] } as Pick<InstanceDetail, keyof typeof d>
  expect(businessRequest(revoked, task, 'done', '', patch, t)).toBe('操作不可用')
  expect(businessRequest(d, '4000000000000000002', 'done', '', patch, t)).toBe('操作不可用')
  expect(businessRequest(d, task, 'other', '', patch, t)).toBe('操作不可用')
})

it('omits form for nonvalidating actions and still requires a comment', () => {
  expect(businessRequest(d, task, 'back', ' ', patch, t)).toBe('请填写意见')
  const body = businessRequest(d, task, 'back', ' retry ', patch, t)
  if (typeof body === 'string') throw Error(body)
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
  expect(businessRequest(d, task, 'done', '', {}, t)).toContain('Order')
  expect(businessRequest(d, task, 'done', 'ignored', patch, t)).toStrictEqual({
    action: 'custom',
    task_id: task,
    action_id: 'done',
    form: { order: 'P-1', note: null },
  })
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
