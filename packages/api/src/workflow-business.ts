import { formRules, missingRequired, type FormData, type FormSchema } from './workflow-form'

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
  form_schema: FormSchema
  form_data: FormData
}

export function activePatch(d: Access, patch: FormData): FormData {
  const allowed = Object.fromEntries(Object.entries(patch).filter(([id]) => d.field_perms[id] === 'editable'))
  const { inactive } = formRules(d.form_schema, { ...d.form_data, ...allowed })
  for (const id of inactive) delete allowed[id]
  return allowed
}

export type CustomRequest = { action: 'custom'; action_id: string; task_id: string; opinion?: string; form?: FormData }

/** 不展开按钮配置，不从 model 推导权限。提交时用最新能力和原任务 ID 再核对一次。 */
export function businessRequest(
  d: Access,
  task: string,
  id: string,
  opinion: string,
  patch: FormData,
  t: (key: string) => string
): CustomRequest | string {
  const button = d.business_actions?.find((a) => a.id === id)
  if (!task || task !== d.my_task_id || !button) return t('操作不可用')
  const body: CustomRequest = { action: 'custom', task_id: task, action_id: button.id }
  if (button.opinion === 'required' && !opinion.trim()) return t('请填写意见')
  if (button.opinion !== 'none' && opinion.trim()) body.opinion = opinion.trim()
  if (button.validate) {
    const form = activePatch(d, patch)
    const editable = new Set(Object.keys(d.field_perms).filter((k) => d.field_perms[k] === 'editable'))
    const missing = Object.values(missingRequired(d.form_schema, { ...d.form_data, ...form }, editable))
    if (missing.length) return [t('请填写必填项'), ...missing].join(' · ')
    if (Object.keys(form).length) body.form = form
  }
  return body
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
