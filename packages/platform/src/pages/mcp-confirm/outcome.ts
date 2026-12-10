import { t } from '@admin/i18n'

import type { ConfirmEvent } from './stream'

/**
 * 一次「确认执行」落成什么样子。
 *
 * - `done` / `failed`：服务端给了结论，按钮收起
 * - `gone`：令牌用过了或过期了。**不说「没有执行」** —— 可能是连接断在执行之后，
 *   也可能别的页签已经确认过
 * - `retry`：请求根本没送到 / 没拿到结论，**按钮留着**。再点一次是安全的：令牌一次性，
 *   执行过的只会回 `confirm_expired`
 *
 * 🔴 这些规则是内置对话的确认卡片踩出来的（#160 第一版把「没送到」一律记成「没执行成功」、按钮也没了，
 * 令牌明明还能用），#523 删对话页时搬到这里。
 */
export type ConfirmOutcome =
  | { kind: 'done' | 'failed' | 'gone'; text: string }
  | { kind: 'retry'; text: string }

/** HTTP 层被拒（`streamSse` 把状态码放进 `code`）或浏览器读不了流：都是「没送到」 */
function notDelivered(code: string | null): boolean {
  return code === 'no_stream' || (code !== null && /^\d+$/.test(code))
}

/** 连接断了 / 流结束却没有结论 */
export function lostOutcome(): ConfirmOutcome {
  return { kind: 'retry', text: t('连接断了，可以再点一次确认（执行过的不会重复执行）') }
}

/** 按收到的事件定结论；还没有结论时返回 `null`（继续读，或交给 `lostOutcome`） */
export function outcomeOf(event: ConfirmEvent): ConfirmOutcome | null {
  if (event.type === 'tool_result') {
    if (event.ok) return { kind: 'done', text: event.summary }
    return { kind: 'failed', text: event.detail ? `${event.summary}：${event.detail}` : event.summary }
  }
  if (event.type === 'error') {
    if (event.code === 'confirm_expired') {
      return { kind: 'gone', text: t('这个确认已经用过或过期了，结果以单据 / 页面上的为准') }
    }
    if (notDelivered(event.code)) return { kind: 'retry', text: event.message }
    return { kind: 'failed', text: event.message }
  }
  return null
}
