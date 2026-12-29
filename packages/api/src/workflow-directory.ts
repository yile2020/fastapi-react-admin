type UserId = { id: string }

/** 游标取自原始页，不受不可选项、重复项影响。兼容忽略 after_id 的旧服务，不能反复请求同一页。 */
export function nextDirectoryId(page: UserId[], pages: UserId[][]): string | undefined {
  if (page.length !== 20) return undefined
  const id = page[page.length - 1].id
  return pages.slice(0, -1).some((p) => p[p.length - 1]?.id === id) ? undefined : id
}

/** 末页一项也没增加时，即使前面有可选项也要继续取，避免触底后停住。 */
export function directoryOptions<T extends UserId>(pages: T[][] = [], exclude: string[] = []) {
  const seen = new Set(exclude)
  const users: T[] = []
  let added = false
  for (const page of pages) {
    added = false
    for (const user of page) {
      if (seen.has(user.id)) continue
      seen.add(user.id)
      users.push(user)
      added = true
    }
  }
  return { users, skipPage: pages.length > 0 && !added }
}
