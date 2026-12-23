import { ApiError } from './errors'

/** 服务端明确答复过（办成 / 拒绝）。断网、超时、5xx 都不算：那时它可能已经办成了，只是答复没送到 */
const answered = (err: unknown) => err instanceof ApiError && err.httpStatus >= 400 && err.httpStatus < 500

/**
 * 带幂等键的提交。键由这里管，调用方不用自己生成。
 *
 * - 没收到答复之后，**内容一样**的重试沿用同一个键：服务端办过就重放那次的结果，不会办两遍，也不会报「已经处理过了」
 * - 🔴 内容改过就换新键：沿用的话服务端照样回成功，而办的是改之前那一份（转交给 A 没收到答复、改成 B 再点，界面说成功、单在 A 手上）
 * - 🔴 被明确拒绝过也换新键：后端把拒绝记在键上，同一个键会一直重放那句拒绝
 *
 * 一个提交入口建一个（组件里用 `useState(() => createIdempotentSender(…))`），不要放成全局的
 */
export function createIdempotentSender(newKey: () => string) {
  let unanswered: { content: string; key: string } | null = null
  return async function send<R>(body: unknown, request: (key: string) => Promise<R>): Promise<R> {
    const content = JSON.stringify(body)
    const key = unanswered?.content === content ? unanswered.key : newKey()
    unanswered = { content, key }
    try {
      const result = await request(key)
      unanswered = null
      return result
    } catch (err) {
      if (answered(err)) unanswered = null
      throw err
    }
  }
}
