import { describe, expect, it } from 'vitest'
import type { ApprovalNode, BusinessAction, FlowModel, FormData, FormSchema } from '../workflow/api'
import { addBranch, blankNode, insertAfter, moveBranch, newAction, usedFields } from '../workflow/flow-edit'
import { advance, destinationId, predecessors, trialForm, type Trial } from './route-preview'
import { sample, type StudioDraft } from './samples'

const t = (s: string) => s
const initial = ({ model }: StudioDraft): Trial => ({ current: model.root, data: {}, trace: [] })

function step(d: StudioDraft, state: Trial, action: string, input: FormData = {}, opinion = '') {
  const next = advance(d.model, d.form, state, input, action, opinion, t)
  if (typeof next === 'string') throw Error(next)
  return next
}

const request = {
  applicant: '4000000000000000001',
  dept: '4000000000000000002',
  item: 'A',
  quote: ['preview:quote.txt'],
}

describe('local draft trial', () => {
  it.each([
    ['3200', 'manager'],
    ['4999.99', 'manager'],
    ['5000', 'director'],
    ['6800', 'director'],
  ])('routes %s to %s', (amount, id) => {
    const d = sample('purchase', t, '')
    const before = JSON.stringify(d)
    const review = step(d, initial(d), 'submit', { ...request, amount, order: 'forged' })
    expect(review.current?.id).toBe(id)
    expect(review.data.quote).toEqual(id === 'manager' ? undefined : request.quote)
    expect(review.data.order).toBeUndefined()
    const handle = step(d, review, 'submit')
    expect(advance(d.model, d.form, handle, {}, 'complete', '', t)).toContain('采购单号')
    const accept = step(d, handle, 'complete', { order: 'P-1' })
    expect(accept.status).toBe('待验收')
    expect(trialForm(d.form, accept.current!, accept.data).editable.has('order')).toBe(false)
    expect(advance(d.model, d.form, accept, {}, 'redo', ' ', t)).toBe('请填写意见')
    const retry = step(d, accept, 'redo', { feedback: 'discard' }, 'retry')
    expect(retry.current?.id).toBe('buy')
    expect(retry.data.feedback).toBeUndefined()
    expect(step(d, retry, 'cancel', {}, 'stop').result).toBe('terminated')
    const returned = step(d, retry, 'supplement', { order: 'not saved' }, 'update')
    expect(returned.data.order).toBe('P-1')
    expect(trialForm(d.form, returned.current!, returned.data).value).not.toHaveProperty('order')
    expect(step(d, step(d, retry, 'complete'), 'accept').result).toBe('approved')
    expect(JSON.stringify(d)).toBe(before)
    expect(usedFields(d.model)).toEqual(new Set(['order', 'feedback', 'amount']))
  })

  it('changes branch priority without moving the fallback and keeps the join destination', () => {
    const d = sample('purchase', t, '')
    const model = addBranch(d.model, 'budget')
    const moved = moveBranch(model, 'budget', 'high', 1)
    const fork = moved.root.next
    if (fork?.type !== 'condition') throw Error('missing fork')
    expect(fork.branches[1].id).toBe('high')
    expect(fork.branches.at(-1)?.default).toBe(true)
    expect(moveBranch(moved, 'budget', 'high', 1)).toBe(moved)
    expect(destinationId(newAction('Next'), model, 'manager')).toBe('buy')
  })

  it('runs correction, inspection, rework and completion', () => {
    const d = sample('safety', t, '')
    const fix = step(d, initial(d), 'submit', { place: 'A', risk: 'B' })
    const review = step(d, fix, 'submit', { result: 'C' })
    const again = step(d, review, 'redo', {}, 'D')
    expect(again.current?.id).toBe('fix')
    expect(step(d, step(d, again, 'submit', { result: 'E' }), 'pass').status).toBe('已整改')
  })

  it('supports registration and an unrelated flow built from blank', () => {
    const d = sample('visitor', t, '')
    expect(step(d, initial(d), 'submit', { visitor: 'A', date: '2026-12-01', purpose: 'B' }).result).toBe('approved')
    const custom = sample('blank', t, 'Assets')
    custom.model = insertAfter(custom.model, 'start', {
      type: 'data',
      id: 'asset',
      name: 'Log',
      businessStatus: 'recorded',
      next: null,
    })
    expect(step(custom, initial(custom), 'submit')).toMatchObject({ status: 'recorded', result: 'approved' })
  })

  it('limits returns to visited structural predecessors still on the chosen path', () => {
    const make = (id: string): ApprovalNode => ({ ...(blankNode('handle') as ApprovalNode), id })
    const [common, branch, inside, joined] = ['common', 'branch', 'inside', 'joined'].map(make)
    const model: FlowModel = { schemaVersion: 1, root: { type: 'start', id: 's', next: common } }
    common.next = {
      id: 'if',
      type: 'condition',
      name: 'if',
      next: joined,
      branches: [
        { id: 'x', name: 'x', when: { var: 'total', op: 'gt', value: 1 }, child: branch },
        { id: 'y', name: 'y', default: true, child: null },
      ],
    }
    branch.next = inside
    expect(predecessors(model, 'inside').map((n) => n.id)).toEqual(['s', 'common', 'branch'])
    expect(predecessors(model, 'joined').map((n) => n.id)).toEqual(['s', 'common'])
    const form: FormSchema = { schemaVersion: 1, fields: [{ id: 'total', type: 'number', label: 'Total' }] }
    const back: BusinessAction = { ...newAction('Return'), target: 'return', targetNodeId: 'branch', validate: false }
    joined.businessActions = inside.businessActions = [back]
    const run = (current: ApprovalNode, total: number, visited = true) =>
      advance(
        model,
        form,
        {
          data: { total },
          current,
          trace: visited
            ? [
                { id: 'branch', name: 'Branch' },
                { id: 'common', name: 'Common' },
              ]
            : [],
        },
        {},
        back.id,
        '',
        t
      )
    expect(run(inside, 2)).toMatchObject({ current: branch })
    expect(run(inside, 2, false)).toBe('退回目标无效')
    expect(run(inside, 0)).toBe('退回目标无效')
    expect(run(joined, 2)).toBe('退回目标无效')
    back.targetNodeId = 'common'
    expect(run(joined, 2)).toMatchObject({ current: common })
  })
})

describe('trial detail rows', () => {
  const d = sample('blank', t, 'Lines')
  d.form.fields = [
    { id: 'enabled', label: '开关', type: 'text' },
    { id: 'items', type: 'table', label: '数量明细', visibleWhen: { var: 'enabled', op: 'eq', value: 'yes' }, columns: [
      { id: 'title', label: '名称', type: 'text', required: true },
      { id: 'qty', label: '件数', type: 'number', min: 1, max: 5, required: true },
    ] },
  ]
  const submit = (qty: unknown, title = 'B', enabled = 'yes') => advance(d.model, d.form, initial(d),
    { enabled, items: [{ title: 'A', qty: 1 }, { title, qty }] }, 'submit', '', t)
  it.each([undefined, '', ' ', 0, 6, 'bad'])('rejects invalid row 2 quantity %s', (qty) => {
    expect(submit(qty)).toMatch(/数量明细.*2.*件数/)
  })
  it.each([1, 4, 5])('accepts %s', (qty) => expect(submit(qty)).toMatchObject({ result: 'approved' }))
  it('checks columns in order and skips inactive, readonly and non-validating edits', () => {
    expect(submit(4, '   ')).toMatch(/2.*名称/)
    expect(submit(6, '', 'no')).toMatchObject({ data: { enabled: 'no' } })
    const current = { ...d.model.root, fieldPerms: { items: 'readonly' as const } }
    expect(advance(d.model, d.form, { ...initial(d), current }, { enabled: 'yes', items: [{}] }, 'submit', '', t))
      .toMatchObject({ result: 'approved' })
    const node = { ...(blankNode('handle') as ApprovalNode), fieldPerms: { items: 'editable' as const },
      businessActions: [{ ...newAction('Stop'), id: 'stop', target: 'cancel' as const, validate: false }] }
    expect(advance(d.model, d.form, { ...initial(d), current: node, data: { enabled: 'yes' } },
      { items: [{}] }, 'stop', 'stop', t)).toEqual(expect.objectContaining({ result: 'terminated', data: { enabled: 'yes' } }))
  })
})
