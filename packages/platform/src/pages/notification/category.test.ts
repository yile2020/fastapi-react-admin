import { describe, expect, it } from 'vitest'

import { CATEGORY } from './api'
import { CATEGORY_FALLBACK, categoryMeta } from './shared'
import ENUMS_PY from '../../../../../apps/api/backend/plugin/notification/enums.py?raw'

/**
 * 分类数值是契约（后端 enum 落库了）。前端漏一个值不会报错 —— 那一类照样显示，
 * 只是落到兜底的「通知」标签、筛选里选不到（`WORKFLOW = 3` 就这样漏过，#507）。
 * 所以直接读后端的 enum 源码比对，后端加了分类而前端没跟上，这里当场红。
 */
function backendCategories(): Record<string, number> {
  const body = /class NotificationCategory\(IntEnum\):([\s\S]*?)(?:\nclass |\n*$)/.exec(ENUMS_PY)?.[1] ?? ''
  const out: Record<string, number> = {}
  for (const m of body.matchAll(/^\s{4}([A-Z_]+)\s*=\s*(\d+)\s*$/gm)) out[m[1]!] = Number(m[2])
  return out
}

describe('通知分类和后端一一对应', () => {
  it('读得到后端的 enum（正则失配时别让下面那条空跑通过）', () => {
    expect(Object.keys(backendCategories()).length).toBeGreaterThan(0)
  })

  it('CATEGORY 与 NotificationCategory 同名同值', () => {
    expect({ ...CATEGORY }).toEqual(backendCategories())
  })

  it('每个分类都有自己的图标和标签，不落到兜底', () => {
    for (const v of Object.values(CATEGORY)) expect(categoryMeta(v)).not.toBe(CATEGORY_FALLBACK)
  })
})
