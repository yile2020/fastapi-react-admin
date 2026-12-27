import type { ApprovalNode, BusinessAction, FlowModel, FormField, FormSchema, TaskKind } from '../workflow/api'

export type Sample = 'blank' | 'purchase' | 'safety' | 'visitor'
export type StudioDraft = { name: string; form: FormSchema; model: FlowModel; description: string | null }

function step(id: string, name: string, taskKind: TaskKind, ...buttons: BusinessAction[]): ApprovalNode {
  return {
    id,
    name,
    type: 'approval',
    taskKind,
    mode: 'any',
    onEmpty: 'reject',
    assignee: { kind: 'select_on_start' },
    next: null,
    ...(buttons.length ? { actions: [], businessActions: buttons } : {}),
  }
}

function next(id: string, name: string, businessStatus: string): BusinessAction {
  return { id, name, businessStatus, style: 'primary', opinion: 'optional', target: 'next', validate: true }
}

function back(id: string, name: string, targetNodeId: string): BusinessAction {
  return {
    id,
    name,
    businessStatus: name,
    style: 'default',
    opinion: 'required',
    target: 'return',
    targetNodeId,
    validate: false,
  }
}

/** 只创建可编辑的定义。选人用目录或发起时自选，不携带任何试填值。 */
export function sample(kind: Sample, t: (key: string) => string, blankName: string): StudioDraft {
  const fields: FormField[] = []
  const form: FormSchema = { schemaVersion: 1, fields }
  const model: FlowModel = { schemaVersion: 1, trigger: 'manual', root: { type: 'start', id: 'start', next: null } }
  const root = model.root
  if (kind === 'blank') return { name: blankName, form, model, description: null }
  if (kind === 'visitor') {
    fields.push(
      { id: 'visitor', type: 'text', label: t('访客姓名'), required: true, width: 1 },
      { id: 'date', type: 'date', label: t('来访日期'), required: true, width: 1 },
      { id: 'purpose', type: 'textarea', label: t('来访事由'), required: true }
    )
    return { name: t('访客登记'), form, model, description: t('登记后直接结束，无需人工审批。') }
  }
  if (kind === 'safety') {
    fields.push(
      { id: 'place', type: 'text', label: t('隐患地点'), required: true },
      { id: 'risk', type: 'textarea', label: t('隐患说明'), required: true },
      { id: 'result', type: 'textarea', label: t('整改措施') },
      { id: 'proof', type: 'attachment', label: t('整改照片'), widget: 'image' }
    )
    root.fieldPerms = { result: 'hidden', proof: 'hidden' }
    const fix = step('fix', t('落实整改'), 'fill', next('submit', t('提交复查'), t('待复查')))
    fix.fieldPerms = { result: 'editable', proof: 'editable' }
    fix.requiredFields = ['result']
    fix.next = step(
      'review',
      t('整改复查'),
      'confirm',
      next('pass', t('复查通过'), t('已整改')),
      back('redo', t('退回整改'), fix.id)
    )
    root.next = fix
    return { name: t('隐患整改'), form, model, description: t('上报隐患，整改后送复查，可退回重办。') }
  }

  const threshold = { var: 'amount', op: 'gte' as const, value: '5000' }
  fields.push(
    { id: 'overview', type: 'description', widget: 'section', label: t('基本信息') },
    { id: 'applicant', type: 'user', label: t('申请人'), width: 1, required: true },
    { id: 'dept', type: 'dept', label: t('申请部门'), width: 1, required: true },
    { id: 'purchase', type: 'description', widget: 'section', label: t('采购信息') },
    { id: 'item', type: 'text', label: t('采购内容'), required: true, width: 1 },
    { id: 'amount', type: 'amount', label: t('采购金额'), required: true, width: 1, min: 0, precision: 2 },
    { id: 'reason', type: 'textarea', label: t('采购事由') },
    { id: 'quote', type: 'attachment', label: t('供应商报价单'), visibleWhen: threshold },
    { id: 'fulfilment', type: 'description', widget: 'section', label: t('办理与验收') },
    { id: 'order', type: 'text', label: t('采购单号'), width: 1 },
    { id: 'feedback', type: 'textarea', label: t('验收意见'), width: 1 }
  )
  root.fieldPerms = { order: 'hidden', feedback: 'hidden' }
  const buy = step(
    'buy',
    t('采购办理'),
    'handle',
    next('complete', t('完成采购'), t('待验收')),
    back('supplement', t('退回补充'), root.id),
    {
      id: 'cancel',
      name: t('取消采购'),
      opinion: 'required',
      style: 'danger',
      validate: false,
      target: 'cancel',
      businessStatus: t('已取消'),
    }
  )
  buy.fieldPerms = { order: 'editable' }
  buy.requiredFields = ['order']
  const accept = step(
    'accept',
    t('到货验收'),
    'confirm',
    next('accept', t('验收通过'), t('已验收')),
    back('redo', t('要求重办'), buy.id)
  )
  accept.assignee = { kind: 'initiator' }
  accept.fieldPerms = { order: 'readonly', feedback: 'editable' }
  buy.next = accept
  root.next = {
    type: 'condition',
    id: 'budget',
    name: t('金额分级'),
    branches: [
      { id: 'high', name: t('达到 5000 元'), when: threshold, child: step('director', t('总监审批'), 'approval') },
      { id: 'low', name: t('其他情况'), default: true, child: step('manager', t('主管审批'), 'approval') },
    ],
    next: buy,
  }
  return { name: t('采购申请'), form, model, description: t('按金额选择审批人，采购专员办理后由申请人验收。') }
}
