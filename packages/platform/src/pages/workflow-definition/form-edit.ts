import type { ApprovalNode, Cond, FieldPerm, FlowModel, FormField, FormSchema, StartNode } from '../workflow/api'
import { newId, walk } from '../workflow/flow-edit'

type Participant = (StartNode | ApprovalNode) & { requiredFields?: string[] }
export type Permission = FieldPerm | 'required'

export function participants(model: FlowModel): Participant[] {
  const nodes: Participant[] = [model.root]
  walk(model, (node) => {
    if (node.type === 'approval') nodes.push(node)
  })
  return nodes
}

export function permission(node: Participant, id: string): Permission {
  const p = node.fieldPerms?.[id] ?? (node.type === 'start' ? 'editable' : 'readonly')
  return p === 'editable' && node.requiredFields?.includes(id) ? 'required' : p
}

export function setPermission(model: FlowModel, nodeId: string, id: string, value: Permission | 'reset'): FlowModel {
  const next = structuredClone(model)
  const node = participants(next).find((n) => n.id === nodeId)
  if (!node) return model
  const perms = { ...node.fieldPerms }
  const required = new Set(node.requiredFields)
  if (value === 'reset') delete perms[id]
  else perms[id] = value === 'required' ? 'editable' : value
  if (value === 'required') required.add(id)
  else required.delete(id)
  node.fieldPerms = perms
  node.requiredFields = [...required]
  return next
}

export function copyField(field: FormField, label: string): FormField {
  const copy = structuredClone(field)
  copy.id = newId('f')
  copy.label = label.slice(0, 64)
  for (const column of copy.columns ?? []) column.id = newId('c')
  return copy
}

/** 副本继承节点权限，避免复制隐藏字段后默认对发起人开放。 */
export function copyPermissions(model: FlowModel, source: string, target: string) {
  const next = structuredClone(model)
  let changed = false
  for (const node of participants(next)) {
    if (node.fieldPerms?.[source]) {
      node.fieldPerms[target] = node.fieldPerms[source]
      changed = true
    }
    if (node.requiredFields?.includes(source)) {
      node.requiredFields.push(target)
      changed = true
    }
  }
  return changed ? next : model
}

function variables(c?: Cond | null): string[] {
  if (!c) return []
  if ('var' in c) return [c.var]
  return ('all' in c ? c.all : c.any).flatMap(variables)
}

export function dependencies(f: FormField): string[] {
  return [...variables(f.visibleWhen), ...(f.calc ? [f.calc.field] : [])]
}

export function flowReferences(model: FlowModel, id: string) {
  const refs = new Set<string>()
  for (const node of participants(model)) {
    if (node.fieldPerms?.[id] || node.requiredFields?.includes(id)) refs.add(node.id)
    if (node.type === 'approval' && node.assignee?.field === id) refs.add(node.id)
  }
  walk(model, (node) => {
    if (node.type === 'condition' && node.branches.some((b) => variables(b.when).includes(id))) refs.add(node.id)
    if (node.type === 'cc' && node.targets.some((r) => r.field === id)) refs.add(node.id)
  })
  return refs
}

/** 返回首个失效的引用，包括循环、前向引用、已删除或改为非数字的合计列。 */
export function brokenReference(fields: FormField[], f: FormField) {
  const before = fields.slice(0, fields.indexOf(f))
  const missing = dependencies(f).find((id) => !before.some((field) => field.id === id))
  if (missing !== undefined) return missing
  const calc = f.calc
  if (!calc) return
  const source = before.find((field) => field.id === calc.field)
  if (calc.kind === 'days') return source?.type === 'daterange' ? undefined : calc.field
  if (!source?.columns?.some((c) => c.id === calc.column && ['number', 'amount'].includes(c.type))) return calc.column
}

export function moveField(fields: FormField[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= fields.length || to >= fields.length) return fields
  const next = fields.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  // 已有无效草稿允许逐处修复
  if (
    next.some((f) =>
      dependencies(f).some((id) => {
        const source = fields.find((x) => x.id === id)
        return source && fields.indexOf(source) < fields.indexOf(f) && next.indexOf(source) >= next.indexOf(f)
      })
    )
  )
    return null
  return next
}

export function previewPermissions(form: FormSchema, node: Participant) {
  const perms: Record<string, FieldPerm> = {}
  const editable = new Set<string>()
  for (const f of form.fields) {
    const p = permission(node, f.id)
    perms[f.id] = p === 'required' ? 'editable' : p
    if (perms[f.id] === 'editable' && !f.calc && f.type !== 'description') editable.add(f.id)
  }
  return { perms, editable }
}
