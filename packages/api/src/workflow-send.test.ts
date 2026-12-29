import { expect, it } from 'vitest'
import { ApiError } from './errors'
import { createIdempotentSender } from './idempotent'
import { sendWorkflowAction } from './workflow-send'

const task = '2249247455772147712'
const body = { action: 'custom', action_id: 'finish', task_id: task, form: { note: null } } as const

it('提交、重取均失败时保持原键，修改意见或表单、明确拒绝后才换键', async () => {
  const attempts: unknown[] = []
  const send = createIdempotentSender(() => 'attempt-' + attempts.length)
  const context = { me: '1', refresh: async () => { throw new Error('offline') }, deny: () => {} }
  for (const [data, status] of [[body, 0], [body, 502], [{ ...body, opinion: 'a' }, 400], [{ ...body, opinion: 'a' }, 500], [body, 409]] as const) {
    await expect(sendWorkflowAction(send, data, task, context, async p => {
      attempts.push(p)
      throw new ApiError(status, status, 'failed')
    })).rejects.toThrow('failed')
  }
  expect(attempts).toStrictEqual([
    { ...body, key: 'attempt-0' }, { ...body, key: 'attempt-0' },
    { ...body, opinion: 'a', key: 'attempt-2' }, { ...body, opinion: 'a', key: 'attempt-3' },
    { ...body, key: 'attempt-4' },
  ])
})

it('只有重取后的本人办理记录能确认丢失的响应', async () => {
  const records = [{ actor_id: '1', action: 'custom', task_id: task, detail: { action_id: 'finish' } }]
  const run = (me: string) => sendWorkflowAction(createIdempotentSender(() => 'new-key-1'), body, task,
    { me, refresh: async () => ({ records }), deny: () => {} }, async () => { throw new Error('offline') })
  await expect(run('1')).resolves.toBeUndefined()
  await expect(run('2')).rejects.toThrow('offline')
})
