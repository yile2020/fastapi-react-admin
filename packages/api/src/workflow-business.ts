import { formRules, missingRequired, visibleFormFields, type FormData, type FormSchema } from './workflow-form'

export type BusinessAction = {
  id: string
  name: string
  style: 'primary' | 'default' | 'danger'
  opinion: 'none' | 'optional' | 'required'
  validate: boolean
  target: 'next' | 'return' | 'reject' | 'cancel'
  targetNodeId?: string
  businessStatus?: string
}

type Access = {
  my_task_id: string | null
  business_actions?: BusinessAction[]
  field_perms: Record<string, string>
  form_schema: Pick<FormSchema, 'fields'> & { schemaVersion?: 1 }
  form_data: FormData
}

export function activePatch(d: Access, patch: FormData): FormData {
  const allowed = Object.fromEntries(Object.entries(patch).filter(([id]) => d.field_perms[id] === 'editable'))
  const { inactive } = formRules(d.form_schema, { ...d.form_data, ...allowed })
  for (const id of inactive) delete allowed[id]
  return allowed
}

/** 只保留当前表单能标红的错误，按页面顺序定位；其余错误只能给通用提示。 */
export function visibleWorkflowErrors(
  d: Pick<Access, 'form_schema' | 'field_perms'> | null,
  value: FormData,
  fields: Record<string, string>,
) {
  const shown = d ? visibleFormFields(d.form_schema, formRules(d.form_schema, value).inactive, d.field_perms) : []
  const invalid = shown.filter(f => f.type !== 'description' && Object.hasOwn(fields, f.id) && fields[f.id])
  return {
    errors: Object.fromEntries(invalid.map(f => [f.id, fields[f.id]])),
    first: invalid[0],
    hasHidden: invalid.length < Object.keys(fields).length,
  }
}

export type CustomRequest = { action: 'custom'; action_id: string; task_id: string; opinion?: string; form?: FormData }

/** 不展开按钮配置，不从 model 推导权限。提交时用最新能力和原任务 ID 再核对一次。 */
export function businessRequest(
  d: Access,
  task: string,
  id: string,
  opinion: string,
  patch: FormData,
): { ok: true; body: CustomRequest } | { ok: false; reason: 'opinion' | 'gone' } | { ok: false; reason: 'missing'; missing: Record<string, string> } {
  const button = d.business_actions?.find((a) => a.id === id)
  if (!task || task !== d.my_task_id || !button || !isKnownAction(button)) return { ok: false, reason: 'gone' }
  const body: CustomRequest = { action: 'custom', task_id: task, action_id: button.id }
  if (button.opinion === 'required' && !opinion.trim()) return { ok: false, reason: 'opinion' }
  if (button.opinion !== 'none' && opinion.trim()) body.opinion = opinion.trim()
  if (button.validate) {
    const form = activePatch(d, patch)
    const editable = new Set(Object.keys(d.field_perms).filter((k) => d.field_perms[k] === 'editable'))
    const missing = missingRequired(d.form_schema, { ...d.form_data, ...form }, editable)
    if (Object.keys(missing).length) return { ok: false, reason: 'missing', missing }
    if (Object.keys(form).length) body.form = form
  }
  return { ok: true, body }
}

/** 只序列化协议白名单，不让来自其他操作的可选键随请求发出。 */
export function customPayload(body: CustomRequest, key: string) {
  return {
    action: body.action,
    action_id: body.action_id,
    task_id: body.task_id,
    key,
    ...(body.opinion ? { opinion: body.opinion } : {}),
    ...(body.form ? { form: body.form } : {}),
  }
}

/** 弹窗打开后详情仍会刷新。渲染和提交都按最新能力及可退回范围检查。 */
export function canRunAction(
  detail: { capabilities: { action: string; enabled: boolean }[]; send_back_targets: { node_id: string }[] },
  action: string | null,
  target?: string | null
) {
  if (!detail.capabilities.some(c => c.action === action && c.enabled)) return false
  return action !== 'send_back' || detail.send_back_targets.some(x => x.node_id === target)
}

export const BUSINESS_TARGET_TEXT = {
  next: '流转至下一步',
  return: '退回重办',
  reject: '驳回并结束',
  cancel: '终止流程',
} as const

export function isKnownAction(b: BusinessAction) {
  return ['primary', 'default', 'danger'].includes(b.style) &&
    ['optional', 'required', 'none'].includes(b.opinion) &&
    Object.prototype.hasOwnProperty.call(BUSINESS_TARGET_TEXT, b.target) &&
    typeof b.validate === 'boolean'
}

export function splitActions(list: BusinessAction[]) {
  const primary = list.find(b => b.style === 'primary') ?? list.find(b => b.style !== 'danger') ?? list[0]
  return { primary, more: list.filter(b => b !== primary) }
}

export function settledBy(
  d: { records: readonly { action: string; actor_id?: string | null; task_id: string | null; detail: { action_id?: string } | null }[] },
  me: string | null,
  task: string,
  actionId: string,
) {
  return !!me && d.records.some(r => r.action === 'custom' && r.actor_id === me && r.task_id === task && r.detail?.action_id === actionId)
}

/** 审批通知没有 `source`，单号在 `link` 里（后端 `runtime_service.detail_link`）。认不出来就只标已读 */
export const workflowIdOf = (link: string | null | undefined) => /^\/workflow\/inbox\?id=(\d+)$/.exec(link ?? '')?.[1] ?? null
