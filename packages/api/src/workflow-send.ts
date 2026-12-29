import { ApiError } from './errors'
import type { createIdempotentSender } from './idempotent'
import type { components } from './schema'
import { customPayload, settledBy, type CustomRequest } from './workflow-business'

type Payload = components['schemas']['ActionParam']
type Ordinary = Omit<Payload, 'key' | 'resume' | 'action'> & {
  action: Exclude<Payload['action'], 'custom'>
  resume?: boolean
}

export function deniedDetail(e: unknown): e is ApiError {
  return e instanceof ApiError && (e.httpStatus === 403 || e.httpStatus === 404)
}

export function uncertain(e: unknown) {
  return !(e instanceof ApiError) || e.httpStatus === 0 || e.httpStatus >= 500
}

export function fieldErrors(e: unknown) {
  if (!(e instanceof ApiError) || e.httpStatus !== 400 || !e.detail || typeof e.detail !== 'object') return
  const entries = Object.entries(e.detail).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  if (entries.length) return Object.fromEntries(entries)
}

/** 两端共用。任务 ID 参与普通操作的重试判等，但不额外传给服务端。 */
export async function sendWorkflowAction(
  send: ReturnType<typeof createIdempotentSender>,
  body: Ordinary | CustomRequest,
  task: string | null,
  context: {
    me: string | null
    refresh: () => Promise<Parameters<typeof settledBy>[0]>
    deny: (error: ApiError) => void
  },
  post: (payload: Payload) => Promise<unknown>,
) {
  try {
    await send({ task, body }, key => post(body.action === 'custom'
      // OpenAPI 把带默认值的 resume 标为必填，但 custom 原始 JSON 禁止包含这个键。
      ? customPayload(body, key) as Payload
      : { ...body, resume: body.resume ?? false, key }))
  } catch (e) {
    if (deniedDetail(e)) {
      context.deny(e)
      throw e
    }
    if (e instanceof ApiError && e.isUnauthorized) throw e
    const latest = await context.refresh().catch(error => {
      if (deniedDetail(error)) context.deny(error)
      return null
    })
    if (latest && uncertain(e) && body.action === 'custom' && settledBy(latest, context.me, body.task_id, body.action_id)) return
    throw e
  }
}
