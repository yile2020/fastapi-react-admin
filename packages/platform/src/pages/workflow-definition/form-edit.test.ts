import { describe, expect, it } from 'vitest'

import type { FlowModel, FormField } from '../workflow/api'
import {
  brokenReference,
  copyField,
  copyPermissions,
  flowReferences,
  moveField,
  participants,
  permission,
  previewPermissions,
  setPermission,
} from './form-edit'

const table: FormField = { id: 't', label: '明细', type: 'table', columns: [{ id: 'a', label: '金额', type: 'amount' }] }
const total: FormField = { id: 'sum', label: '合计', type: 'amount', calc: { kind: 'sum', field: 't', column: 'a' } }
const quote: FormField = {
  id: 'q',
  label: '报价单',
  type: 'attachment',
  visibleWhen: { any: [{ all: [{ var: 'sum', op: 'gte', value: 5000 }] }] },
}
const fields = [table, total, quote]
const model: FlowModel = {
  schemaVersion: 1,
  root: {
    type: 'start',
    id: 's',
    fieldPerms: { t: 'hidden' },
    next: {
      type: 'condition',
      id: 'c',
      name: '金额',
      next: null,
      branches: [
        {
          id: 'b',
          name: '处理',
          when: quote.visibleWhen,
          child: {
            type: 'approval',
            mode: 'any',
            onEmpty: 'reject',
            id: 'n',
            name: '审批',
            next: null,
            assignee: { kind: 'var_user', field: 'owner' },
          },
        },
      ],
    },
  },
}

describe('字段目录与节点权限', () => {
  it('复制生成新 ID，不共享列和权限状态', () => {
    const copy = copyField(table, '副本')
    expect(copy.id).not.toBe(table.id)
    expect(copy.columns?.[0].id).not.toBe('a')
    expect(table.columns?.[0].id).toBe('a')
    const next = copyPermissions(setPermission(model, 'n', 't', 'required'), 't', copy.id)
    expect(permission(next.root, copy.id)).toBe('hidden')
    expect(permission(participants(next)[1], copy.id)).toBe('required')
    expect(model.root.fieldPerms).toEqual({ t: 'hidden' })
  })

  it('上移、拖动不破坏依赖，发现已删除的列和循环', () => {
    expect(moveField(fields, 0, 1)).toBeNull()
    expect(moveField(fields, 2, 0)).toBeNull()
    expect(moveField([...fields, { ...quote, id: 'x', visibleWhen: null }], 3, 0)?.[0].id).toBe('x')
    expect(brokenReference([{ ...table, columns: [] }, total], total)).toBe('a')
    const cycle = { ...table, visibleWhen: quote.visibleWhen }
    expect(brokenReference([cycle, total], cycle)).toBe('sum')
    expect(brokenReference(fields, quote)).toBeUndefined()
  })

  it('查出嵌套分支、审批人、权限引用，恢复默认可解除权限引用', () => {
    expect([...flowReferences(model, 'sum')]).toEqual(['c'])
    expect([...flowReferences(model, 'owner')]).toEqual(['n'])
    expect([...flowReferences(model, 't')]).toEqual(['s'])
    expect(flowReferences(setPermission(model, 's', 't', 'reset'), 't').size).toBe(0)
  })

  it('切换必填时同步原三态权限，退到只读清掉节点必填', () => {
    const next = setPermission(model, 'n', 'q', 'required')
    expect(participants(next)[1]).toMatchObject({ fieldPerms: { q: 'editable' }, requiredFields: ['q'] })
    const schema = { schemaVersion: 1 as const, fields }
    expect([...previewPermissions(schema, participants(next)[1]).editable]).toEqual(['q'])
    expect([...previewPermissions(schema, next.root).editable]).toEqual(['q'])
    expect(participants(setPermission(next, 'n', 'q', 'readonly'))[1].requiredFields).toEqual([])
    expect(permission(participants(model)[1], 'q')).toBe('readonly')
  })
})
