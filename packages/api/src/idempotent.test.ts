import { describe, expect, it } from 'vitest'

import { ApiError } from './errors'
import { createIdempotentSender } from './idempotent'

/** 依次按 `outcomes` 答复，返回每次用的键 */
async function keysFor(steps: { body: unknown; fail?: unknown }[]) {
  let n = 0
  const send = createIdempotentSender(() => `key-${++n}`)
  const keys: string[] = []
  for (const s of steps) {
    await send(s.body, async (key) => {
      keys.push(key)
      if (s.fail) throw s.fail
    }).catch((e: unknown) => expect(e).toBe(s.fail))
  }
  return keys
}

const A = { action: 'transfer', target_user_ids: ['1'] }
const B = { action: 'transfer', target_user_ids: ['2'] }

describe('createIdempotentSender', () => {
  it.each([
    ['断网', new ApiError(0, 0, '连不上')],
    ['网关超时', new ApiError(504, 504, '超时')],
    ['不是 ApiError 的异常', new TypeError('Failed to fetch')],
  ])('%s：同样的内容再点一次沿用同一个键', async (_name, fail) => {
    expect(await keysFor([{ body: A, fail }, { body: A, fail }, { body: A }])).toEqual(['key-1', 'key-1', 'key-1'])
  })

  it('没收到答复之后改了内容：换新键', async () => {
    expect(await keysFor([{ body: A, fail: new ApiError(0, 0, '') }, { body: B }])).toEqual(['key-1', 'key-2'])
  })

  it('被明确拒绝之后换新键', async () => {
    expect(await keysFor([{ body: A, fail: new ApiError(409, 409, '已经处理过了') }, { body: A }])).toEqual(['key-1', 'key-2'])
  })

  it('办成之后再来一次是新的一次（催办两回）', async () => {
    expect(await keysFor([{ body: A }, { body: A }])).toEqual(['key-1', 'key-2'])
  })
})
