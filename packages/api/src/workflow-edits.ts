import { formRules, missingRequired, type FormData, type FormSchema } from './workflow-form'

type EditRights = { editable: ReadonlySet<string>; editableHere: boolean }

/** 只比较服务端确认过的详情。正在重查或请求失败时不更新权限基线。 */
export function lostWorkflowEditRights(previous: EditRights, current: EditRights | null) {
  if (!current) return false
  return (previous.editableHere && !current.editableHere) ||
    [...previous.editable].some(id => !current.editable.has(id))
}

/** 同意和后加签共用。提交时只带当前仍可编辑且可见的修改。 */
export function approvalChanges(
  schema: Pick<FormSchema, 'fields'>,
  merged: FormData,
  patch: FormData,
  editable: ReadonlySet<string>,
) {
  const missing = Object.values(missingRequired(schema, merged, editable))
  const { inactive } = formRules(schema, merged)
  const changes = Object.fromEntries(Object.entries(patch).filter(([id]) => editable.has(id) && !inactive.has(id)))
  return { missing, changes }
}

/** 每个普通操作各自保留一份，仅存与默认值不同的选项。 */
export type ActionDraft = {
  opinion?: string
  users?: { id: string; name: string }[]
  node?: string
  task?: string
  resume?: boolean
  sign?: 'before' | 'after'
}

export function hasWorkflowChanges(
  patch: FormData,
  uploading: number,
  opinions: Record<string, string>,
  actions: Partial<Record<string, ActionDraft>>,
  picks: Record<string, string[]>,
  initial: Record<string, string[]>,
): boolean {
  // editPatch 已处理空值、数组和数字改回原值。
  if (uploading || Object.keys(patch).length || Object.values(opinions).some(Boolean)) return true
  if (Object.values(actions).some(d => d && (
    d.opinion || d.users?.length || d.node || d.task || d.resume || d.sign === 'after'
  ))) return true
  return Object.keys(initial).some(id => JSON.stringify(picks[id] ?? []) !== JSON.stringify(initial[id] ?? []))
}
