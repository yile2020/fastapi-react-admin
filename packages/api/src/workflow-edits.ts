import { formRules, missingRequired, type FormData, type FormSchema } from './workflow-form'

type EditRights = { editable: ReadonlySet<string>; editableHere: boolean }

/** 只比较服务端确认过的详情。正在重查或请求失败时不更新权限基线。 */
export function lostWorkflowEditRights(previous: EditRights, current: EditRights | null) {
  if (!current) return false
  if (previous.editableHere && !current.editableHere) return 'task'
  return [...previous.editable].some(id => !current.editable.has(id)) ? 'fields' : false
}

export function retainEditableFields<T>(values: Record<string, T>, editable: ReadonlySet<string>) {
  return Object.fromEntries(Object.entries(values).filter(([id]) => editable.has(id)))
}

/** 选择器可能导致整个表单重挂。提示留在页面，跟随已有的上传轮次和字段权限。 */
export type UploadFeedback = {
  generation: number
  fields: Record<string, { failures: string[]; compressed: string[] }>
}
export type UploadNotice = { error: string } | { compressed: string }

export function reportUpload(state: UploadFeedback, generation: number, id: string, notice?: UploadNotice): UploadFeedback {
  if (state.generation !== generation) return state
  const previous = state.fields[id] ?? { failures: [], compressed: [] }
  // 新的一批只重置错误。仍留在表单里的已压缩文件继续提示。
  const field = !notice ? { ...previous, failures: [] }
    : 'error' in notice ? { ...previous, failures: [...previous.failures, notice.error] }
    : { ...previous, compressed: [...previous.compressed, notice.compressed] }
  return { generation, fields: { ...state.fields, [id]: field } }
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

/** 每个普通操作各自保留一份。改派的默认任务是绑定信息，不计作修改。 */
export type ActionDraft = {
  opinion?: string
  users?: { id: string; name: string }[]
  node?: string
  initialTask?: string | null
  task?: string
  resume?: boolean
  sign?: 'before' | 'after'
}

type Task = { id: string; status: string }

/** 管理员可以没有自己的任务。首次打开改派时记住唯一待办，多条时等用户明确选择。 */
export function beginReassignment(draft: ActionDraft | undefined, tasks: Task[]): ActionDraft {
  if (draft?.initialTask !== undefined) return draft
  const pending = tasks.filter(x => x.status === 'pending')
  return { initialTask: pending.length === 1 ? pending[0].id : null }
}

export function reassignmentExpired(draft: ActionDraft, tasks: Task[]) {
  if (draft.initialTask === undefined) return false
  const target = draft.task ?? draft.initialTask
  const pending = tasks.filter(x => x.status === 'pending')
  // 还没选任务时，即使只剩一个也不能把已选的人自动交给它。
  return target === null ? pending.length <= 1 : !pending.some(x => x.id === target)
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
