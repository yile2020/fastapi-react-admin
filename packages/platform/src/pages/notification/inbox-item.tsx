import { useTranslation } from 'react-i18next'

import { cn } from '@admin/ui/lib/utils'

import { AttachmentCount } from '../notice/shared'
import type { Notification } from './api'
import { categoryMeta, relativeTime } from './shared'

/**
 * 收件箱里「一条消息」的样子：分类图标 · 标题（未读加粗）· 附件数 · 需确认 · 未读圆点 · 两行摘要 · 相对时间。
 *
 * 铃铛下拉和消息中心的卡片流（#507）共用这一份 —— 外面那层（`<Link>` / `<button>`、删除按钮、选中态）
 * 由调用方包，这里只管里面画什么。两处原来各画一份的话，「需确认」这种标记迟早只加了一边。
 */
export function InboxItemBody({
  n,
  /** 给「需确认」标记的 testid（铃铛和消息中心的 E2E 各用各的） */
  needsAckTestId = 'notification-item-needs-ack',
}: {
  n: Notification
  needsAckTestId?: string
}) {
  const { t } = useTranslation()
  const meta = categoryMeta(n.category)
  const unread = !n.read_time
  return (
    <>
      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', meta.tone)}>
        <meta.Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-start gap-2">
          <span className={cn('min-w-0 flex-1 truncate text-sm', unread ? 'font-semibold' : 'font-medium')}>
            {n.title}
          </span>
          <AttachmentCount count={n.attachment_count} className="mt-0.5" />
          {/* 必须确认的（#190）：「全部已读」标不掉它，标出来，不然按钮灰了、红点还在，看不出为什么 */}
          {n.requires_ack && unread && (
            <span className="mt-0.5 shrink-0 text-xs text-amber-700 dark:text-amber-300" data-testid={needsAckTestId}>
              {t('需确认')}
            </span>
          )}
          {unread && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" />}
        </span>
        {/* 两行截断：正文长度不受控，不截会把一条消息撑满一整屏 */}
        <span className="line-clamp-2 text-xs text-muted-foreground">{n.content}</span>
        <span className="text-xs text-muted-foreground/80">{relativeTime(n.created_time, t)}</span>
      </span>
    </>
  )
}
