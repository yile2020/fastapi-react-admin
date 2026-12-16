import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  IconArrowLeft,
  IconChecks,
  IconCircleDot,
  IconExternalLink,
  IconInbox,
  IconMailOpened,
  IconTrash,
  IconTrashX,
  IconX,
  type Icon,
} from '@tabler/icons-react'

import { dateKey, formatDateTime } from '@admin/i18n'
import { Badge } from '@admin/ui/components/badge'
import { Button, buttonVariants } from '@admin/ui/components/button'
import { QueryError } from '@admin/ui/components/query-error'
import { Skeleton } from '@admin/ui/components/skeleton'
import { toast } from '@admin/ui/components/toast'
import { cn } from '@admin/ui/lib/utils'

import { ConfirmDialog } from '../../shell/confirm-dialog'
import { PageHeader } from '../../shell/page-header'
import { NoticeReaderPane } from '../notice/reader-sheet'
import { RefreshButton, TextFilter } from '../_shared/filters'
import { listState } from '../_shared/list-query'
import { PageShell } from '../_shared/page-shell'
import {
  CATEGORY,
  markableUnread,
  noticeIdOf,
  notificationFeedQuery,
  notificationsQuery,
  unreadCountQuery,
  useDeleteNotification,
  useDeleteReadNotifications,
  useMarkAllNotificationsRead,
  type Notification,
} from './api'
import { InboxItemBody } from './inbox-item'
import { categoryMeta, type TFn } from './shared'
import { useNotificationOpen } from './use-open'

/** 一次取几条。卡片流滚到底自动取下一页，不用分页条 */
const FEED_PAGE_SIZE = 20

/** 左栏的分类，顺序即显示顺序（和铃铛的页签同一套名字） */
const RAIL_CATEGORIES = [CATEGORY.ANNOUNCEMENT, CATEGORY.WORKFLOW, CATEGORY.TASK, CATEGORY.SYSTEM] as const

export type NotificationPageSearch = {
  /** 标题模糊匹配（后端只支持标题，搜不了正文） */
  title?: string
  /** 见 `api.ts` 的 `CATEGORY`；和 `unread` 互斥（左栏一次只选一项） */
  category?: number
  /** 1 = 只看未读。别的值不认（左栏没有「只看已读」这一项） */
  unread?: number
  /**
   * 正在读的公告（雪花 ID，字符串）。开在 URL 上：刷新还在，
   * 群机器人卡片 / 收件箱的 `link`（`/notification?notice=…`）也靠它直接打开那一条
   */
  notice?: string
  /** 正在读的那条普通消息（收件箱行的雪花 ID）。公告走 `notice`，两者只会有一个 */
  msg?: string
}

/**
 * 消息中心 —— 收件箱（#507）：左栏分类 · 中间卡片流 · 右边阅读区；窄屏单栏（列表 → 详情 → 返回）。
 *
 * 顶栏那枚铃铛（`./bell.tsx`）是同一份数据的「最近几条」预览，两者共用 `api.ts` 的 query key ——
 * 在任一处标记已读，另一处立刻跟着变，不用互相通知。卡片本身也是同一份（`inbox-item.tsx`）。
 *
 * 🔴 **不默认选中第一条。** 打开普通消息 = 标已读，默认选中会让人一进页面就静默把第一条标掉。
 * 只有 URL 里带了 `msg` / `notice` 才打开阅读区，否则是空态。
 *
 * 硬纪律：组件 router-独立（search 走 props，跳源单据用 `<Link>`），分类 / 搜索 / 选中项全进 URL。
 */
export function NotificationPage({
  search = {},
  onSearchChange,
}: {
  search?: NotificationPageSearch
  onSearchChange?: (next: NotificationPageSearch) => void
}) {
  const { t } = useTranslation()

  const onlyUnread = search.unread === 1
  const category = onlyUnread ? undefined : search.category
  const railKey: RailKey = onlyUnread ? 'unread' : category === undefined ? 'all' : category
  const title = search.title || undefined

  const feedQuery = useInfiniteQuery(
    notificationFeedQuery({ size: FEED_PAGE_SIZE, title, category, unread: onlyUnread ? true : undefined })
  )
  const list = listState(feedQuery)
  // 页是按偏移取的：取下一页之前来了新消息，整体后移一位，上一页的最后一条会在下一页再出现一次 —— 按 id 去重
  const items = React.useMemo(() => {
    const seen = new Set<string>()
    const out: Notification[] = []
    for (const p of feedQuery.data?.pages ?? []) {
      for (const n of p.items) {
        if (seen.has(n.id)) continue
        seen.add(n.id)
        out.push(n)
      }
    }
    return out
  }, [feedQuery.data])
  const total = feedQuery.data?.pages[0]?.total
  // 稳定引用：FeedList 的 IntersectionObserver 挂在它上面，每次渲染换一个就每次重建观察者
  const { fetchNextPage } = feedQuery
  const loadMore = React.useCallback(() => void fetchNextPage(), [fetchNextPage])

  const unread = useQuery(unreadCountQuery)
  const markAll = useMarkAllNotificationsRead()
  const delOne = useDeleteNotification()
  const delRead = useDeleteReadNotifications()

  const [markAllOpen, setMarkAllOpen] = React.useState(false)
  const [pendingDelete, setPendingDelete] = React.useState<Notification | null>(null)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)
  const [clearReadOpen, setClearReadOpen] = React.useState(false)
  // 清空失败时的原因：确认框留着、原因写在问题下面（硬纪律 9，#451 评审）
  const [clearError, setClearError] = React.useState<string | null>(null)

  // 「全部已读」标得掉的条数：必须确认的公告后端会跳过（#190），按总数判的话只剩它们时按钮还亮着、点了什么都不变
  const markable = markableUnread(unread.data)
  const mustAck = unread.data?.requires_ack_count ?? 0
  // 「清空已读」能删几条 = 发给我本人的已读条数。
  // 🔴 单独查一页 size=1 只拿 total，**不塞进 `/unread-count`**：铃铛每次收件箱变动都重拉那个接口，后端只许它一条统计查询
  // （`test_unread_count_is_one_scan`）。key 在 `notificationKeys.all` 下，删除 / 标已读后跟着失效。
  // 🔴 只在**确实知道是 0** 时禁用：这条查询挂了 `clearable` 是 undefined，按钮照旧能点（硬纪律 9）
  const clearable = useQuery(notificationsQuery({ page: 1, size: 1, unread: false, mine: true })).data?.total

  /** 换分类 / 换搜索：选中项一起清掉 —— 留着的话阅读区里那条多半已经不在新列表里了 */
  const setFilter = (next: Pick<NotificationPageSearch, 'category' | 'unread' | 'title'>) =>
    onSearchChange?.({ title: search.title, ...next, notice: undefined, msg: undefined })
  // 只改选中那一个键，分类 / 搜索原样留着 —— 关掉阅读区回到的还是刚才那个列表
  const select = (n: Notification | null) => {
    const noticeId = n ? noticeIdOf(n) : null
    onSearchChange?.({ ...search, notice: noticeId ?? undefined, msg: n && !noticeId ? n.id : undefined })
  }

  const selectedMsg = search.msg ? items.find((n) => n.id === search.msg) : undefined
  const hasSelection = Boolean(search.notice || search.msg)

  return (
    <PageShell fill="always">
      <PageHeader
        title={t('消息中心')}
        description={t('系统消息与公告的收件箱。已读和删除只影响你自己；公告和全员通知不能删除。')}
      />

      <div
        data-testid="notification-inbox"
        className={cn(
          'flex flex-col overflow-hidden rounded-lg border bg-background',
          'lg:grid lg:grid-cols-[10rem_minmax(0,22rem)_minmax(0,1fr)]',
          // 内容区滚动：撑满剩下的高度，三栏各自滚；整页滚动：给一个视口内的定高，不然卡片流会把页面拉得无限长
          'content-scroll:min-h-0 content-scroll:flex-1 page-scroll:h-[calc(100svh-8rem)] page-scroll:min-h-[28rem]'
        )}
      >
        {/* ── 左栏：分类导航 ── 窄屏变成顶部一排横向滚动的页签 */}
        <nav
          aria-label={t('消息分类')}
          className={cn(
            'flex shrink-0 gap-1 overflow-x-auto border-b bg-muted/30 p-2',
            'lg:flex-col lg:overflow-x-visible lg:overflow-y-auto lg:border-e lg:border-b-0',
            // 窄屏读详情时让给阅读区
            hasSelection && 'max-lg:hidden'
          )}
        >
          <RailItem
            k="all"
            current={railKey}
            Icon={IconInbox}
            label={t('全部')}
            onSelect={() => setFilter({ category: undefined, unread: undefined })}
          />
          <RailItem
            k="unread"
            current={railKey}
            Icon={IconCircleDot}
            label={t('未读')}
            count={unread.data?.total}
            error={Boolean(unread.error)}
            onSelect={() => setFilter({ category: undefined, unread: 1 })}
          />
          <div className="my-1 hidden h-px bg-border lg:block" />
          {RAIL_CATEGORIES.map((c) => {
            const meta = categoryMeta(c)
            return (
              <RailItem
                key={c}
                k={c}
                current={railKey}
                Icon={meta.Icon}
                label={t(meta.label)}
                count={unread.data?.by_category[String(c)]}
                onSelect={() => setFilter({ category: c, unread: undefined })}
              />
            )
          })}
          <div className="flex shrink-0 gap-1 max-lg:ms-auto lg:mt-auto lg:flex-col lg:border-t lg:pt-2">
            <Button
              variant="ghost"
              size="sm"
              className="justify-start text-muted-foreground"
              disabled={markable === 0 || markAll.isPending}
              onClick={() => setMarkAllOpen(true)}
              data-testid="notification-mark-all-page"
            >
              <IconChecks className="size-4" />
              {t('全部已读')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="justify-start text-muted-foreground"
              disabled={delRead.isPending || clearable === 0}
              onClick={() => setClearReadOpen(true)}
              data-testid="notification-clear-read"
            >
              <IconTrashX className="size-4" />
              {t('清空已读')}
            </Button>
          </div>
        </nav>

        {/* ── 中间：卡片流 ── */}
        <section
          className={cn(
            'flex min-h-0 flex-1 flex-col lg:border-e',
            hasSelection && 'max-lg:hidden'
          )}
        >
          <div className="flex shrink-0 items-center gap-2 border-b p-2">
            <div className="min-w-0 flex-1">
              <TextFilter
                value={search.title ?? ''}
                placeholder="搜索标题"
                width="w-full"
                testId="notification-search"
                onCommit={(v) => setFilter({ category: search.category, unread: search.unread, title: v || undefined })}
              />
            </div>
            <RefreshButton busy={list.busy} onClick={list.onRetry} />
          </div>

          <FeedList
            t={t}
            items={items}
            list={list}
            hasFilter={Boolean(title) || railKey !== 'all'}
            selectedMsg={search.msg}
            selectedNotice={search.notice}
            onSelect={select}
            hasNextPage={feedQuery.hasNextPage}
            fetchingNext={feedQuery.isFetchingNextPage}
            nextPageError={feedQuery.isFetchNextPageError}
            onLoadMore={loadMore}
          />

          <p className="shrink-0 border-t px-3 py-1.5 text-xs text-muted-foreground tabular-nums" data-testid="notification-total">
            {total === undefined ? ' ' : t('共 {{n}} 条', { n: total })}
          </p>
        </section>

        {/* ── 右边：阅读区 ── */}
        <section className={cn('relative flex min-h-0 flex-1 flex-col', !hasSelection && 'max-lg:hidden')}>
          {hasSelection && (
            <>
              {/* 窄屏单栏：顶上一条「返回列表」，在左边 —— 返回该在的地方 */}
              <div className="flex shrink-0 items-center border-b p-1.5 lg:hidden">
                <Button variant="ghost" size="sm" onClick={() => select(null)} data-testid="notification-detail-back">
                  <IconArrowLeft className="size-4" />
                  {t('返回列表')}
                </Button>
              </div>
              {/* 宽屏：右上角关掉阅读区（正文标题那一行留了 pe-12 给它） */}
              <Button
                variant="ghost"
                size="icon"
                className="absolute end-3 top-3 z-10 size-7 max-lg:hidden"
                aria-label={t('关闭')}
                title={t('关闭')}
                onClick={() => select(null)}
                data-testid="notification-detail-close"
              >
                <IconX className="size-4" />
              </Button>
            </>
          )}
          {search.notice ? (
            // 公告：同一份读者正文（附件 · 必须确认的「我已阅读」），标已读的规矩跟抽屉一样（#190）
            <NoticeReaderPane noticeId={search.notice} />
          ) : search.msg ? (
            selectedMsg ? (
              <MessageDetail n={selectedMsg} onDelete={setPendingDelete} />
            ) : list.loading ? (
              <div className="flex flex-col gap-3 p-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : (
              <DetailEmpty testId="notification-detail-missing" text={t('这条消息不在当前列表里，可能已被删除，或不属于当前分类。')} />
            )
          ) : (
            <DetailEmpty testId="notification-detail-empty" text={t('选择一条消息查看')} />
          )}
        </section>
      </div>

      <ConfirmDialog
        open={markAllOpen}
        onOpenChange={setMarkAllOpen}
        title={t('标记全部已读')}
        description={
          mustAck > 0
            ? t(
                '会把 {{n}} 条未读通知标记为已读，此操作不可撤销。另有 {{m}} 条必须确认的公告不会被标记，要打开读完后点「我已阅读」。',
                { n: markable, m: mustAck }
              )
            : t('会把你当前全部 {{n}} 条未读通知标记为已读，此操作不可撤销。', { n: markable })
        }
        confirmText={t('全部已读')}
        pending={markAll.isPending}
        onConfirm={async () => {
          await markAll.mutateAsync()
          setMarkAllOpen(false)
        }}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => {
          if (o) return
          setPendingDelete(null)
          setDeleteError(null)
        }}
        title={t('删除通知')}
        description={pendingDelete ? t('确定删除「{{title}}」吗？此操作不可撤销。', { title: pendingDelete.title }) : ''}
        error={deleteError}
        confirmText={t('删除')}
        destructive
        pending={delOne.isPending}
        onConfirm={async () => {
          if (!pendingDelete) return
          setDeleteError(null)
          try {
            await delOne.mutateAsync(pendingDelete.id)
            // 删的就是正在读的那条：阅读区回到空态，不要留着一个「不在当前列表里」
            if (search.msg === pendingDelete.id) select(null)
            setPendingDelete(null)
          } catch (e) {
            setDeleteError(e instanceof Error ? e.message : t('删除失败'))
          }
        }}
      />

      {/* 条数来自 `clearable`：已读的可能还没滚到，前端自己数不出来 */}
      <ConfirmDialog
        open={clearReadOpen}
        onOpenChange={(o) => {
          setClearReadOpen(o)
          if (!o) setClearError(null)
        }}
        title={t('清空已读')}
        description={
          clearable === undefined
            ? t('会删除发给你个人的全部已读通知，公告和全员通知不受影响。此操作不可撤销。')
            : t('会删除发给你个人的 {{n}} 条已读通知，公告和全员通知不受影响。此操作不可撤销。', { n: clearable })
        }
        error={clearError}
        confirmText={t('清空')}
        destructive
        pending={delRead.isPending}
        onConfirm={async () => {
          setClearError(null)
          try {
            const n = await delRead.mutateAsync()
            // 正在读的那条是「我的、已读」的话刚被清掉了
            if (search.msg && selectedMsg?.deletable && selectedMsg.read_time) select(null)
            setClearReadOpen(false)
            toast.success(n > 0 ? t('已删除 {{n}} 条通知', { n }) : t('没有可清空的已读通知'))
          } catch (e) {
            setClearError(e instanceof Error ? e.message : t('删除失败'))
          }
        }}
      />
    </PageShell>
  )
}

type RailKey = 'all' | 'unread' | number

function RailItem({
  k,
  current,
  Icon,
  label,
  count,
  error,
  onSelect,
}: {
  k: RailKey
  current: RailKey
  Icon: Icon
  label: string
  /** 未读数；0 / undefined 不显示 */
  count?: number
  /** 未读数取不到：显示 `!`，不能和「没有未读」长得一样（硬纪律 9） */
  error?: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const on = k === current
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={on ? 'page' : undefined}
      data-testid={`notification-cat-${k}`}
      className={cn(
        'flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors',
        on ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span>{label}</span>
      {error ? (
        <span className="ms-auto text-xs font-bold text-destructive" title={t('未读数获取失败')}>
          !
        </span>
      ) : count ? (
        <span className="ms-auto text-xs font-medium text-destructive tabular-nums">{count > 99 ? '99+' : count}</span>
      ) : null}
    </button>
  )
}

/** 卡片流：按天分组 · 选中高亮 · 滚到底自动取下一页 */
function FeedList({
  t,
  items,
  list,
  hasFilter,
  selectedMsg,
  selectedNotice,
  onSelect,
  hasNextPage,
  fetchingNext,
  nextPageError,
  onLoadMore,
}: {
  t: TFn
  items: Notification[]
  list: ReturnType<typeof listState>
  hasFilter: boolean
  selectedMsg?: string
  selectedNotice?: string
  onSelect: (n: Notification) => void
  hasNextPage: boolean
  fetchingNext: boolean
  nextPageError: boolean
  onLoadMore: () => void
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const sentinelRef = React.useRef<HTMLDivElement>(null)

  // 滚到底自动取下一页。root 是这一栏自己的滚动容器，不是视口：三栏布局里滚的是它
  // （隐藏 tab 是 display:none，观察不到相交，不会在后台偷偷翻页）。
  // 取下一页失败时不自动重试 —— 不然底部一直在视野里就是一个死循环，让人点「重试」
  const canAutoLoad = hasNextPage && !fetchingNext && !nextPageError
  React.useEffect(() => {
    const el = sentinelRef.current
    if (!el || !canAutoLoad) return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onLoadMore(), {
      root: scrollRef.current,
      rootMargin: '120px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [canAutoLoad, onLoadMore])

  const groups = React.useMemo(() => groupByDay(items, t), [items, t])

  let body: React.ReactNode
  if (list.error && items.length === 0) {
    // 硬纪律 9：失败不能退化成「暂无通知」
    body = <QueryError error={list.error} onRetry={list.onRetry} className="m-3" testId="notification-list-error" />
  } else if (list.loading) {
    body = (
      <div className="flex flex-col gap-4 p-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex gap-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-full" />
            </div>
          </div>
        ))}
      </div>
    )
  } else if (items.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-xs text-muted-foreground" data-testid="notification-empty">
        {hasFilter ? t('没有匹配的通知') : t('暂无通知')}
      </p>
    )
  } else {
    body = (
      <>
        {/* 已经有行了又刷新失败：错误挂成横幅、行留着，别把正在看的东西抽走 */}
        {list.error && (
          <QueryError error={list.error} onRetry={list.onRetry} className="m-2" testId="notification-list-error" />
        )}
        {groups.map((g) => (
          <div key={g.key} role="group" aria-label={g.label}>
            <div className="sticky top-0 z-[1] bg-background/95 px-3 py-1 text-xs text-muted-foreground backdrop-blur">
              {g.label}
            </div>
            <ul>
              {g.items.map((n) => {
                const noticeId = noticeIdOf(n)
                const selected = noticeId ? noticeId === selectedNotice : n.id === selectedMsg
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(n)}
                      aria-current={selected ? 'true' : undefined}
                      data-testid={`open-notification-${n.id}`}
                      data-unread={!n.read_time}
                      data-selected={selected}
                      data-notice-id={noticeId ?? undefined}
                      className={cn(
                        'flex w-full items-start gap-3 border-s-2 px-3 py-2.5 text-start transition-colors',
                        selected ? 'border-primary bg-accent' : 'border-transparent hover:bg-muted/60'
                      )}
                    >
                      <InboxItemBody n={n} needsAckTestId={`notification-needs-ack-${n.id}`} />
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        <div ref={sentinelRef} className="flex justify-center p-3">
          {nextPageError ? (
            <Button variant="outline" size="sm" onClick={onLoadMore} data-testid="notification-load-more-retry">
              {t('加载失败，重试')}
            </Button>
          ) : hasNextPage ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={fetchingNext}
              onClick={onLoadMore}
              data-testid="notification-load-more"
            >
              {fetchingNext ? t('加载中…') : t('加载更多')}
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground/70">{t('没有更多了')}</span>
          )}
        </div>
      </>
    )
  }

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto"
      data-testid="notification-list"
      data-fetching={list.busy || list.loading}
      aria-busy={list.busy || undefined}
    >
      {body}
    </div>
  )
}

/**
 * 按天分组。🔴 用 `dateKey()`，不切字符串：`.slice(0, 10)` 拿到的是 UTC 的年月日，
 * 东八区早上 8 点前的消息会算进前一天（pages 分册「按天分组不许切字符串」）
 */
function groupByDay(items: Notification[], t: TFn) {
  const today = dateKey(Date.now())
  const yesterday = dateKey(Date.now() - 24 * 60 * 60_000)
  const out: { key: string; label: string; items: Notification[] }[] = []
  for (const n of items) {
    const key = dateKey(n.created_time) ?? '—'
    let g = out[out.length - 1]
    if (!g || g.key !== key) {
      const label = key === today ? t('今天') : key === yesterday ? t('昨天') : key
      g = { key, label, items: [] }
      out.push(g)
    }
    g.items.push(n)
  }
  return out
}

function DetailEmpty({ text, testId }: { text: string; testId: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center" data-testid={testId}>
      <IconMailOpened className="size-8 text-muted-foreground/60" aria-hidden />
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  )
}

/**
 * 普通消息的阅读区：完整正文 · 范围 · 打开源单据 · 删除。
 *
 * 打开 = 读过了：未读才发 PUT（接口幂等，但每次都发是噪音）。🔴 `requires_ack` 的不在这里标 ——
 * 那个 PUT 就是「我已阅读」（#190）；它们目前都是公告、走 `NoticeReaderPane`，这里是兜底
 */
function MessageDetail({ n, onDelete }: { n: Notification; onDelete: (n: Notification) => void }) {
  const { t } = useTranslation()
  const { linkOf, readIfUnread } = useNotificationOpen()
  const meta = categoryMeta(n.category)
  const to = linkOf(n)

  const unread = !n.read_time
  React.useEffect(() => {
    if (unread) readIfUnread(n)
    // 只在「换了一条 / 这条变回未读」时触发；`n` 本身每次重取都是新对象
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n.id, unread])

  return (
    <article className="flex min-h-0 flex-1 flex-col" data-testid="notification-detail" data-id={n.id}>
      <header className="flex flex-col gap-2 border-b p-4 pe-12">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={cn('gap-1 border-transparent font-normal', meta.tone)}>
            <meta.Icon className="size-3" />
            {t(meta.label)}
          </Badge>
          <Badge variant="outline" className="font-normal text-muted-foreground">
            {n.recipient_id ? t('仅我可见') : t('全员')}
          </Badge>
          <span className="ms-auto text-xs text-muted-foreground tabular-nums">{formatDateTime(n.created_time)}</span>
        </div>
        <h2 className="text-lg leading-snug font-medium" data-testid="notification-detail-title">
          {n.title}
        </h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap" data-testid="notification-detail-content">
          {n.content}
        </p>
      </div>
      {(to || n.deletable) && (
        <footer className="flex shrink-0 items-center gap-2 border-t p-3">
          {/* 🔴 用 `<Link>` 不用 `useNavigate()`：页面组件要 router-独立（硬纪律 1）。
              `to` 已经过 `isValidPath` 校验，而 TanStack 的 `to` 类型是已知路由的字面量联合 —— 动态值只能断言过去 */}
          {to && (
            <Link
              to={to.to as never}
              search={to.search as never}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              data-testid="notification-open-source"
            >
              <IconExternalLink className="size-4" />
              {t('打开源单据')}
            </Link>
          )}
          {/* 只有点名发给我本人的能删（#449）；公告 / 全员广播不摆这个按钮，不靠 category 猜 */}
          {n.deletable && (
            <Button
              variant="ghost"
              size="sm"
              className="ms-auto text-muted-foreground hover:text-destructive"
              onClick={() => onDelete(n)}
              data-testid={`notification-delete-${n.id}`}
            >
              <IconTrash className="size-4" />
              {t('删除')}
            </Button>
          )}
        </footer>
      )}
    </article>
  )
}
