import { isEmpty, evaluate, formRules, missingRequired, formValueProblem } from '@admin/api'
import type {
  ApprovalNode,
  Cond,
  BusinessAction,
  FlowModel,
  FlowNode,
  FormData,
  FormSchema,
  StartNode,
} from '../workflow/api'
import { walk } from '../workflow/flow-edit'

type Human = StartNode | ApprovalNode
type T = (key: string) => string

/** 只列出结构上的前驱。分支内的节点不是汇合后必经的前驱。 */
export function predecessors(model: FlowModel, id: string): Human[] {
  function search(head: FlowNode | null, before: Human[]): Human[] | null {
    const path = [...before]
    for (let n = head; n; n = n.next) {
      if (n.id === id) return path
      if (n.type === 'approval') path.push(n)
      if (n.type === 'condition') {
        for (const b of n.branches) {
          const hit = search(b.child, path)
          if (hit) return hit
        }
      }
    }
    return null
  }
  return search(model.root.next, [model.root]) ?? []
}

export function nodeList(model: FlowModel) {
  const nodes: (StartNode | FlowNode)[] = [model.root]
  walk(model, (n) => nodes.push(n))
  return nodes
}

function needsDirectory(c: Cond): boolean {
  if ('all' in c) return c.all.some(needsDirectory)
  if ('any' in c) return c.any.some(needsDirectory)
  return c.var === '$initiator_dept'
}

function onPath(head: FlowNode | null, id: string, data: FormData): boolean {
  for (let n = head; n; n = n.next) {
    if (n.id === id) return true
    if (n.type === 'condition') {
      const chosen = n.branches.find((b) => !b.default && evaluate(b.when, data)) ?? n.branches.find((b) => b.default)
      if (chosen && onPath(chosen.child, id, data)) return true
    }
  }
  return false
}

export function destinations(model: FlowModel, id: string, t: T) {
  return predecessors(model, id).map((n) => ({ id: n.id, name: n.type === 'start' ? t('发起人') : n.name }))
}

function successors(model: FlowModel) {
  const joins = new Map<string, FlowNode | null>()
  function collect(head: FlowNode | null, join: FlowNode | null) {
    for (let n = head; n; n = n.next) {
      const next = n.next ?? join
      joins.set(n.id, next)
      if (n.type === 'condition') n.branches.forEach((b) => collect(b.child, next))
    }
  }
  collect(model.root.next, null)
  joins.set(model.root.id, model.root.next)
  return joins
}

export function destinationId(action: BusinessAction, model: FlowModel, source: string) {
  if (action.target === 'return') return action.targetNodeId ?? null
  if (action.target === 'next') return successors(model).get(source)?.id ?? '$end'
  return '$end'
}

export function targetLabel(action: BusinessAction, model: FlowModel, t: T, source: string): string {
  if (action.target === 'return') {
    const n = nodeList(model).find((x) => x.id === action.targetNodeId)
    return n ? (n.type === 'start' ? t('发起人') : n.name) : t('目标已删除')
  }
  if (action.target === 'cancel') return t('终止流程')
  if (action.target === 'reject') return t('驳回并结束')
  const next = successors(model).get(source)
  return next ? next.name || t('流转至下一步') : t('流程结束')
}

export type Trial = {
  current: Human | null
  data: FormData
  status?: string
  result?: 'approved' | 'rejected' | 'terminated'
  trace: { id: string; name: string; action?: string; opinion?: string; status?: string }[]
}

export function trialForm(form: FormSchema, node: Human, data: FormData) {
  const perms = Object.fromEntries(
    form.fields.map((f) => [f.id, node.fieldPerms?.[f.id] ?? (node.type === 'start' ? 'editable' : 'readonly')])
  )
  const editable = new Set(
    form.fields.filter((f) => perms[f.id] === 'editable' && !f.calc && f.type !== 'description').map((f) => f.id)
  )
  const fields = form.fields
    .filter((f) => perms[f.id] !== 'hidden')
    .map((f) => ({
      ...f,
      required: !!f.required || !!node.requiredFields?.includes(f.id),
    }))
  const value = Object.fromEntries(fields.filter((f) => Object.hasOwn(data, f.id)).map((f) => [f.id, data[f.id]]))
  return { schema: { ...form, fields }, value, perms, editable }
}

export function trialButtons(node: Human, t: T): BusinessAction[] {
  const forward: BusinessAction = {
    id: 'submit',
    name: t('提交'),
    target: 'next',
    style: 'primary',
    opinion: 'none',
    validate: true,
  }
  if (node.type === 'start') return [forward]
  if (node.businessActions?.length) return node.businessActions
  if (node.taskKind && node.taskKind !== 'approval') return []
  return [
    { ...forward, name: t('同意'), opinion: 'optional' },
    { id: 'reject', name: t('驳回'), target: 'reject', style: 'danger', opinion: 'required', validate: false },
  ]
}

/** 只预览设计中的顺序和条件。每次手动操作只走到下一个人工节点，不模拟目录、调度、投票或通知。 */
export function advance(
  model: FlowModel,
  form: FormSchema,
  trial: Trial,
  input: FormData,
  actionId: string,
  opinion: string,
  t: T
): Trial | string {
  const node = trial.current
  const action = node && trialButtons(node, t).find((a) => a.id === actionId)
  if (!node || !action) return t('操作不可用')
  if (action.opinion === 'required' && !opinion.trim()) return t('请填写意见')
  const { editable, schema } = trialForm(form, node, trial.data)
  let data = trial.data
  if (action.validate) {
    const values = Object.fromEntries(Object.entries(input).filter(([id]) => editable.has(id)))
    data = formRules(form, { ...data, ...values }).data
    for (const field of schema.fields) {
      if (!editable.has(field.id)) continue
      const invalid = formValueProblem(field, data[field.id], t)
      if (invalid) return field.label + ' · ' + invalid
      const rows = data[field.id]
      if (field.type !== 'table' || !Array.isArray(rows)) continue
      for (const [i, row] of rows.entries()) {
        for (const column of field.columns ?? []) {
          const cell = row?.[column.id]
          const empty = isEmpty(cell) || (typeof cell === 'string' && !cell.trim())
          if (empty && !column.required) continue
          const problem = empty ? t('必填') : formValueProblem(column, cell, t)
          if (problem) return [field.label, t('第 {{n}} 行').replace('{{n}}', String(i + 1)), column.label, problem].join(' · ')
        }
      }
    }
    const missing = Object.values(missingRequired(schema, data, editable))
    if (missing.length) return [t('请填写必填项'), ...missing].join(' · ')
  }
  let status = action.businessStatus || trial.status
  const trace: Trial['trace'] = [
    ...trial.trace,
    {
      id: node.id,
      name: node.type === 'start' ? t('发起人') : node.name,
      action: action.name,
      opinion: action.opinion === 'none' ? undefined : opinion.trim(),
      status,
    },
  ]
  const done = { current: null, trace, data, status }
  if (action.target === 'reject') return { ...done, result: 'rejected' }
  if (action.target === 'cancel') return { ...done, result: 'terminated' }
  if (action.target === 'return') {
    const to = predecessors(model, node.id).find((n) => n.id === action.targetNodeId)
    if (
      !to ||
      !trial.trace.some((x) => x.id === to.id) ||
      (to.type !== 'start' && !onPath(model.root.next, to.id, data))
    )
      return t('退回目标无效')
    return { ...done, current: to }
  }
  if (action.target !== 'next' || !action.validate) return t('操作不可用')

  // 从当前节点接着走，子链为空时汇合到条件后的节点。先前的分支不会因后续改值而改道。
  const joins = successors(model)
  let cur = node.type === 'start' ? node.next : joins.get(node.id)
  while (cur) {
    if (cur.type === 'approval') return { ...done, current: cur, status }
    const after = joins.get(cur.id)
    if (cur.type === 'condition') {
      if (cur.branches.some((b) => !b.default && (!b.when || needsDirectory(b.when)))) {
        return t('请补全条件，涉及发起人部门的分支需在正式环境核对。')
      }
      const branch =
        cur.branches.find((b) => !b.default && evaluate(b.when, data)) ?? cur.branches.find((b) => b.default)
      if (!branch) return t('缺少默认分支')
      trace.push({ id: cur.id, name: branch.name, action: t('命中分支'), status })
      cur = branch.child ?? after
    } else {
      if (cur.type === 'data') status = cur.businessStatus
      trace.push({ id: cur.id, name: cur.name, action: cur.type === 'cc' ? t('抄送') : t('更新业务状态'), status })
      cur = after
    }
  }
  return { ...done, result: 'approved', status }
}
