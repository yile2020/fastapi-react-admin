type Page = { page: number; total_pages: number }

/** 终点看 `total_pages`；看 `items.length < size` 的话，最后一页刚好装满会多请求一次 */
export const nextPageParam = (last: Page) => (last.page < last.total_pages ? last.page + 1 : undefined)

/** 翻页期间来了新数据，下一页会和上一页重叠，按 key 去重 */
export function uniqueItems<T>(pages: readonly { items: readonly T[] }[], keyOf: (x: T) => string): T[] {
  return [...new Map(pages.flatMap((p) => p.items).map((x) => [keyOf(x), x])).values()]
}
