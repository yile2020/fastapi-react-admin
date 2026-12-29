import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query'
import ts from 'typescript'

/**
 * #496 第 5 条：通知列表原来 `page: 1, size: 50` 一次拉完，超过 50 条的永远看不到。
 * 改成 `useInfiniteQuery` 之后，翻页判据和乐观更新的纯逻辑在 `src/lib/paging.ts`。
 * 用真的 query-core（`InfiniteQueryObserver`）按通知屏的配置翻到底，确认第 51 条之后的都拿得到。
 */
function load(relative) {
  const filename = path.resolve(import.meta.dirname, relative)
  const js = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(js, { exports, require: () => ({}) })
  return exports
}

const { nextPageParam, mapPagedItems, uniqueItems } = load('../src/lib/paging.ts')

test('下一页按 total_pages 判，最后一页刚好装满时不多要一页空的', () => {
  assert.equal(nextPageParam({ page: 1, total_pages: 3 }), 2)
  assert.equal(nextPageParam({ page: 3, total_pages: 3 }), undefined)
  assert.equal(nextPageParam({ page: 1, total_pages: 0 }), undefined)
})

/** 假的 `/sys/notifications`：共 `total` 条，按 FBA `PageData` 的形状分页 */
function fakeServer(total) {
  const requested = []
  return {
    requested,
    fetchPage: async (page, size) => {
      requested.push(page)
      const all = Array.from({ length: total }, (_, i) => ({ id: String(1000 + i), read_time: null }))
      return {
        items: all.slice((page - 1) * size, page * size),
        page,
        size,
        total,
        total_pages: Math.ceil(total / size),
      }
    },
  }
}

test('翻到底：120 条通知全拿得到（原来只有前 50 条），到底之后不再请求', async () => {
  const server = fakeServer(120)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const observer = new InfiniteQueryObserver(qc, {
    queryKey: ['notifications', 'list', 'all'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => server.fetchPage(pageParam, 20),
    getNextPageParam: nextPageParam,
  })
  const unsubscribe = observer.subscribe(() => {})
  await observer.refetch()
  while (observer.getCurrentResult().hasNextPage) await observer.fetchNextPage()
  const r = observer.getCurrentResult()
  const ids = r.data.pages.flatMap((p) => p.items).map((n) => n.id)
  assert.equal(ids.length, 120)
  assert.equal(new Set(ids).size, 120)
  assert.equal(ids.at(-1), '1119')
  assert.deepEqual(server.requested, [1, 2, 3, 4, 5, 6])
  unsubscribe()
})

test('乐观标已读：只改那一条所在的页，其余页引用不变；没命中就原样返回', () => {
  const data = {
    pageParams: [1, 2],
    pages: [
      { page: 1, total_pages: 2, items: [{ id: 'a', read_time: null }] },
      { page: 2, total_pages: 2, items: [{ id: 'b', read_time: null }] },
    ],
  }
  const mark = (id) => (x) => (x.id === id ? { ...x, read_time: 'now' } : x)
  const next = mapPagedItems(data, mark('b'))
  assert.notEqual(next, data)
  assert.equal(next.pages[0], data.pages[0])
  assert.equal(next.pages[1].items[0].read_time, 'now')
  assert.deepEqual(next.pageParams, [1, 2])
  assert.equal(data.pages[1].items[0].read_time, null)
  assert.equal(mapPagedItems(data, mark('zzz')), data)
  assert.equal(mapPagedItems(undefined, mark('a')), undefined)
})

// #500 评审第 3 条：翻页期间来了新通知，整张表往后推一格，第 2 页的第一条就是第 1 页的最后一条
test('摊平各页按 id 去重，保留第一次出现的', () => {
  const pages = [
    { items: [{ id: '3', v: 'p1' }, { id: '2', v: 'p1' }] },
    { items: [{ id: '2', v: 'p2' }, { id: '1', v: 'p2' }] },
  ]
  const out = uniqueItems(pages)
  // vm 里造的数组原型和本 realm 不同，展开成本 realm 的数组再比
  assert.deepEqual([...out].map((x) => `${x.id}:${x.v}`), ['3:p1', '2:p1', '1:p2'])
  // 数字和字符串形式的同一个 id 也算重复（雪花 ID 一律字符串，旧接口偶尔给数字）
  assert.equal(uniqueItems([{ items: [{ id: 7 }] }, { items: [{ id: '7' }] }]).length, 1)
  assert.equal(uniqueItems([]).length, 0)
})

test('审批翻页按单据与任务或抄送 ID 去重，保留新插入造成的重叠行的第一份', () => {
  const { inboxRowKey } = load('../../../packages/api/src/workflow-inbox.ts')
  const a = { id: '1', task_id: '9' }
  const b = { id: '1', task_id: '10' }
  const c = { id: '2', cc_id: '7' }
  const d = { id: '2', cc_id: '8' }
  const rows = uniqueItems([{ items: [a, b] }, { items: [{ ...b }, c, c, d] }], inboxRowKey)
  assert.deepEqual([...rows], [a, b, c, d])
  assert.equal(rows[1], b)
})
