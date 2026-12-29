type Row = { id: string; task_id?: string; cc_id?: string }
type Page = { items: Row[]; total_pages: number }
type Cursor = {
  id: string
  task: string
  position: number
  keyword: string
  viewer: string
  run: string
}

export const inboxRowKey = (row: Row) => `${row.id}:${row.task_id ?? row.cc_id ?? ''}`

/** 从新列表的原位置继续。已办任务可能还在结果中，也可能已移除，后面的行前移了一位。 */
export async function nextTodo(cursor: Cursor, fetchPage: (page: number) => Promise<Page>) {
  const seen = new Set<string>()
  let first: Cursor | undefined
  let position = 0
  for (let page = 1; ; page++) {
    const result = await fetchPage(page)
    for (const { id, task_id: task } of result.items) {
      if (!task || task === cursor.task || seen.has(task)) continue
      seen.add(task)
      const next = { ...cursor, id, task, position }
      first ??= next
      if (position++ === cursor.position) return next
    }
    if (page >= result.total_pages) return first
  }
}

/** 每端一份，仅在待办列表挂载期间有效。链接只有单号或旧的 run，不能开启连续办理。 */
export function createTodoRun(
  fetchPage: (keyword: string, page: number) => Promise<Page>,
  readTask: (id: string) => Promise<string | null>,
) {
  let current: Cursor | undefined
  let advancing: Cursor | undefined
  return {
    start(run: string, viewer: string, keyword: string, position: number, row: Row) {
      advancing = undefined
      current = row.task_id ? { id: row.id, task: row.task_id, viewer, run, keyword, position } : undefined
    },
    stop(run: string) {
      if (current?.run === run) current = undefined
      if (advancing?.run === run) advancing = undefined
    },
    async advance(run: string | undefined, viewer: string | null, id: string, task: string | null) {
      const cursor = current
      if (!cursor || cursor.run !== run || cursor.viewer !== viewer || cursor.id !== id || cursor.task !== task) {
        return { kind: 'back' } as const
      }
      // 只有一次成功回调能取得游标。用户已退回列表、换了账号或打开别的详情就放弃。
      current = undefined
      advancing = cursor
      const next = await nextTodo(cursor, page => fetchPage(cursor.keyword, page))
      if (advancing !== cursor) return { kind: 'stopped' } as const
      if (!next) return { kind: 'done' } as const
      const taskNow = await readTask(next.id)
      if (advancing !== cursor) return { kind: 'stopped' } as const
      if (taskNow !== next.task) return { kind: 'changed' } as const
      advancing = undefined
      current = next
      return { kind: 'next', id: next.id, run: next.run, step: next.task } as const
    },
  }
}
