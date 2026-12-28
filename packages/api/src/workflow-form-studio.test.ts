import { describe, expect, it } from 'vitest'

import {
  activeFormData,
  changeFormValue,
  isBlankDraft,
  formRules,
  formValueProblem,
  initialFormData,
  missingRequired,
  visibleFormFields,
  type FormField,
} from './index'

const amount: FormField = { id: 'amount', type: 'amount', label: '金额', min: 0, max: 9000, defaultValue: '3200' }
const schema = {
  fields: [
    amount,
    { type: 'attachment', id: 'quote', label: '报价单', required: true, visibleWhen: { var: 'amount', op: 'gte', value: '5000' } },
    { type: 'text', id: 'order', label: '采购单号', defaultValue: 'X' },
    { type: 'relation', id: 'link', label: '关联记录', source: 'my_approved' },
    { type: 'description', id: 'section', label: '分组', widget: 'section' },
  ] satisfies FormField[],
}
const editable = new Set(['amount', 'quote', 'link'])
const t = (s: string) => s

describe('发起初始化和联动', () => {
  it('只初始化允许填写的缺省值，清空后不会补回，零值保留', () => {
    expect(initialFormData(schema, {}, editable)).toEqual({ amount: '3200' })
    for (const value of [null, '', [], 0]) {
      const data = initialFormData(schema, { amount: value }, editable)
      expect(data).toEqual({ amount: value })
      expect(activeFormData(schema, data, editable)).toEqual(value === 0 ? { amount: 0 } : {})
    }
  })

  it.each(['3200', '4999.99', '5000', '6800'])('报价单显隐与载荷 %s', (amount) => {
    const active = ['5000', '6800'].includes(amount)
    const link = '4000000000000000005'
    const data = { amount, link, quote: ['7'], extra: 1, section: 'x', order: 'X' }
    expect(activeFormData(schema, data, editable)).toEqual({ amount, link, ...(active ? { quote: ['7'] } : {}) })
    expect(missingRequired(schema, { amount }, editable)).toEqual(active ? { quote: '报价单' } : {})
    expect(activeFormData(schema, data, new Set(['quote']))).toEqual({})
    expect(data.quote).toEqual(['7'])
  })

  it('隐藏和联动不会留下空分组或越过隐藏的分组边界', () => {
    const section: FormField = { id: 's', type: 'description', widget: 'section', label: '标题' }
    const fields = [section, amount, { ...section, id: 's2' }, { ...amount, id: 'b' }]
    expect(visibleFormFields({ fields }, new Set(['amount']), { s2: 'hidden' }).map((f) => f.id)).toEqual(['b'])
    expect(visibleFormFields({ fields }, new Set(), { b: 'hidden' }).map((f) => f.id)).toEqual(['s', 'amount'])
  })

  it('节点必填与全局必填取并，跳过不可编辑项', () => {
    expect(missingRequired(schema, { amount: '5000' }, undefined, ['order'])).toEqual({ quote: '报价单', order: '采购单号' })
    expect(missingRequired(schema, {}, editable, ['order', 'amount'])).toEqual({ amount: '金额' })
  })

  it('按明细计算控制显隐，不提交伪造合计', () => {
    const fields: FormField[] = [
      { type: 'table', id: 'lines', label: '清单', columns: [amount] },
      { ...amount, id: 'total', calc: { kind: 'sum', field: 'lines', column: 'amount' } },
      { type: 'text', id: 'note', label: '备注', visibleWhen: { var: 'total', op: 'eq', value: '0.30' } },
    ]
    const lines = [{ amount: '0.1' }, { amount: '0.2' }]
    const data = { lines, total: 3, note: 'OK' }
    expect(formRules({ fields }, data).data.total).toBe('0.30')
    expect(activeFormData({ fields }, data)).toEqual({ lines, note: 'OK' })
    expect(activeFormData({ fields }, { ...data, lines: [] })).toEqual({})
  })

  it('范围、精度和默认值按字段类型校验', () => {
    for (const bad of ['-0.01', '0.001', '9000.01', 'Infinity']) expect(formValueProblem(amount, bad, t)).toBeTruthy()
    for (const good of ['0.00', '9000.00']) expect(formValueProblem(amount, good, t)).toBeUndefined()
    expect(formValueProblem({ ...amount, type: 'phone' }, '+1234567', t)).toBeUndefined()
    expect(formValueProblem({ ...amount, type: 'time' }, '24:00', t)).toBeTruthy()
    expect(formValueProblem({ ...amount, type: 'date' }, '2026-02-29', t)).toBeTruthy()
    expect(formValueProblem({ ...amount, type: 'select' }, 'deleted', t)).toBeTruthy()
  })
})

describe('conditional defaults and explicit clears across clients', () => {
  const fields: FormField[] = [
    { id: 'show', label: 'Show', type: 'text' },
    { id: 'note', label: 'Note', type: 'text' },
    { ...amount, visibleWhen: { var: 'show', op: 'eq', value: 'yes' } },
  ]
  const schema = { fields }
  it('has the same first reveal regardless of edit order and never submits hidden inputs', () => {
    const initial = initialFormData(schema)
    const edited = changeFormValue(schema, initial, 'note', 'x')
    expect(activeFormData(schema, edited)).toEqual({ note: 'x' })
    for (const before of [initial, edited]) {
      const shown = changeFormValue(schema, before, 'show', 'yes')
      expect(shown.amount).toBe('3200')
      const cleared = changeFormValue(schema, shown, 'amount', '')
      expect(changeFormValue(schema, cleared, 'note', 'y').amount).toBe('')
      const hidden = changeFormValue(schema, { ...shown, amount: '8' }, 'show', '')
      expect(activeFormData(schema, hidden)).not.toHaveProperty('amount')
      const restored = initialFormData(schema, JSON.parse(JSON.stringify(hidden)))
      expect(changeFormValue(schema, restored, 'show', 'yes').amount).toBeNull()
    }
  })
  it('keeps cleared defaults but removes untouched or ordinary blank drafts', () => {
    expect(isBlankDraft(schema, {})).toBe(true)
    expect(isBlankDraft(schema, { note: '' })).toBe(true)
    for (const value of [null, '', [], undefined]) {
      const cleared = changeFormValue(schema, initialFormData(schema), 'amount', value)
      expect(isBlankDraft(schema, cleared)).toBe(false)
      expect(initialFormData(schema, JSON.parse(JSON.stringify(cleared))).amount).not.toBe('3200')
    }
    expect(isBlankDraft(schema, { amount: 0 })).toBe(false)
  })
})
