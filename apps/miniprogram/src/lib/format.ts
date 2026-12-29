import { dateKey, t, toEpochMs } from '@admin/i18n'

/** 同 `apps/mobile/src/lib/datetime.ts` */
export function relativeTime(iso: string): string {
  const ms = toEpochMs(iso)
  if (ms === null) return ''
  const min = Math.floor((Date.now() - ms) / 60_000)
  if (min < 1) return t('刚刚')
  if (min < 60) return t('{{n}} 分钟前', { n: min })
  const hour = Math.floor(min / 60)
  if (hour < 24) return t('{{n}} 小时前', { n: hour })
  const day = Math.floor(hour / 24)
  return day < 30 ? t('{{n}} 天前', { n: day }) : (dateKey(iso) ?? '')
}

/** 返回 key，由调用处 `t()` */
export const accountKind = (u: { is_superuser: boolean; is_staff: boolean }) =>
  u.is_superuser ? '超级管理员' : u.is_staff ? '后台管理员' : '普通用户'

/**
 * 审批单的摘要是服务端拼好的一行「字段：值；字段：值」（`runtime_service._summary`），拆回一项一行才好扫读。
 * 值里自己带「；」时，后半截没有「：」就并回上一项；整段拆不出来返回空数组，调用处原样显示
 */
export function summaryPairs(summary: string | null | undefined): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = []
  for (const part of (summary ?? '').split('；')) {
    const at = part.indexOf('：')
    if (at > 0) out.push({ label: part.slice(0, at), value: part.slice(at + 1) })
    else if (out.length > 0) out[out.length - 1].value += `；${part}`
    else return []
  }
  return out
}
