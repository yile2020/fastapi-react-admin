import { describe, expect, it } from 'vitest'

import { outcomeOf } from './outcome'

/** 确认结果怎么落（#523 审查：HTTP 失败原来显示成「没有执行」、按钮也收了，令牌其实还能用） */
describe('outcomeOf', () => {
  const result = { type: 'tool_result', call_id: 'c', name: 'dept_create', perm: null, duration_ms: 3 } as const

  it('成功收起按钮', () => {
    expect(outcomeOf({ ...result, ok: true, summary: '已建' })).toEqual({ kind: 'done', text: '已建' })
  })

  it('失败把后端带的原因一起显示', () => {
    expect(outcomeOf({ ...result, ok: false, summary: '执行失败', detail: '编码格式不对' })).toEqual({
      kind: 'failed',
      text: '执行失败：编码格式不对',
    })
  })

  it.each(['401', '429', '502', 'no_stream'])('没送到（%s）：按钮留着', (code) => {
    expect(outcomeOf({ type: 'error', message: 'x', code })?.kind).toBe('retry')
  })

  it('令牌用过或过期：单独一种，不说「没有执行」', () => {
    expect(outcomeOf({ type: 'error', message: '确认已过期', code: 'confirm_expired' })?.kind).toBe('gone')
  })

  it('不属于当前用户：终态失败', () => {
    expect(outcomeOf({ type: 'error', message: '不属于你', code: 'confirm_mismatch' })?.kind).toBe('failed')
  })

  it('done 帧本身不是结论', () => {
    expect(outcomeOf({ type: 'done', message_id: null })).toBeNull()
  })
})
