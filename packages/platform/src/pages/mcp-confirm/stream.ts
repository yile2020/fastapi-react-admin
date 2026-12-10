import { t } from '@admin/i18n'

import { API_BASE } from '../../api-client/client'
import { tokenStore } from '../../api-client/token-store'

/**
 * 确认接口（`POST /api/v1/mcp/confirm`）回的 SSE 事件。
 *
 * **和后端 `plugin/mcp/core/events.py` 对应**；确认这条路上只会出现下面三种
 * （`confirm_service.confirm_stream`）。原来借的是内置对话（`pages/ai-chat`）的
 * `AgentEvent`，#523 删对话页时搬到这里，只留确认页用得到的那几种。
 */
export type ConfirmEvent =
  | {
      type: 'tool_result'
      call_id: string
      name: string
      ok: boolean
      summary: string
      perm: string | null
      duration_ms: number | null
      /** 失败原因：确认这条路上没有模型来转述结果，所以后端直接带上 */
      detail?: string | null
    }
  | { type: 'error'; message: string; code: string | null }
  | { type: 'done'; message_id: string | null }

/**
 * 把累计的缓冲切成完整帧，返回解析出的事件和没切完的尾巴。
 *
 * ⚠️ 必须按 `\n\n` 切而不是按行切：一次 `read()` 拿到的可能是半帧，
 * 按行切会把半个 JSON 交给 parse。坏帧跳过 —— 丢一帧远好过整条流崩掉。
 */
export function splitFrames(buffer: string): { events: ConfirmEvent[]; rest: string } {
  const frames = buffer.split('\n\n')
  const rest = frames.pop() ?? ''
  const events: ConfirmEvent[] = []
  for (const frame of frames) {
    const line = frame.split('\n').find((l) => l.startsWith('data:'))
    if (!line) continue
    try {
      events.push(JSON.parse(line.slice(5).trim()) as ConfirmEvent)
    } catch {
      // 坏帧跳过
    }
  }
  return { events, rest }
}

/**
 * 发一个 POST，按 SSE 逐帧读回事件。
 *
 * 🔴 **不能用 `EventSource`**：它只发 GET、且带不了 `Authorization` 头。
 * 🔴 **也不能走 `api.POST`**：那条路把响应体当 JSON 整体解析。所以这里绕开了
 * `api-client`，代价是 401 自动刷新在这条路上不生效 —— 下面显式把 HTTP 失败报成
 * `error` 事件，`code` 是纯数字的状态码（调用方靠它区分「没送到」和「服务端给了结论」）。
 */
export async function streamSse(
  path: string,
  body: Record<string, unknown>,
  onEvent: (event: ConfirmEvent) => void,
): Promise<void> {
  const token = tokenStore.get()
  const response = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    credentials: 'include',
  })

  if (!response.ok) {
    onEvent({
      type: 'error',
      message:
        response.status === 401
          ? t('登录已过期，请刷新页面重新登录')
          : t('请求失败（HTTP {{status}}）', { status: response.status }),
      code: String(response.status),
    })
    return
  }
  if (!response.body) {
    onEvent({ type: 'error', message: t('当前浏览器不支持流式响应'), code: 'no_stream' })
    return
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const { events, rest } = splitFrames(buffer)
    buffer = rest
    events.forEach(onEvent)
  }
}
