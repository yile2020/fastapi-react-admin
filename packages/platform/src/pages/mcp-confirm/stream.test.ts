import { describe, expect, it } from 'vitest'

import { splitFrames } from './stream'

/** 确认流的收帧（从 `pages/ai-chat/api.ts` 搬来，#523）。渲染走 E2E，这里只钉切帧。 */
describe('splitFrames', () => {
  const frame = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`
  const result = { type: 'tool_result', call_id: 'c', name: 'dept_create', ok: true, summary: '已建', perm: null, duration_ms: 3 }

  it('半帧留在尾巴里，等下一次 read 拼完整再解析', () => {
    const whole = frame(result) + frame({ type: 'done', message_id: null })
    const cut = whole.length - 10
    const first = splitFrames(whole.slice(0, cut))
    expect(first.events).toEqual([result])
    const second = splitFrames(first.rest + whole.slice(cut))
    expect(second.events).toEqual([{ type: 'done', message_id: null }])
    expect(second.rest).toBe('')
  })

  it('坏帧和没有 data 行的帧跳过，不影响后面的帧', () => {
    const { events } = splitFrames('data: {oops\n\n: keep-alive\n\n' + frame(result))
    expect(events).toEqual([result])
  })
})
