import { workflowIdOf } from '@admin/api'
import { Stack, useRouter } from 'expo-router'
import { BellIcon, ChevronRightIcon, TriangleAlertIcon } from 'lucide-react-native'
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import * as React from 'react'
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Chevron, Group, HeaderAction, ListItem } from '@/components/grouped'
import { AttachmentCount } from '@/components/notice'
import { Icon } from '@/components/ui/icon'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Text } from '@/components/ui/text'
import { toast } from '@/components/ui/toast'
import { api } from '@/lib/api'
import { NOTIFICATION_CATEGORY, type Notification } from '@/lib/contract'
import { relativeTime } from '@/lib/datetime'
import { noticeIdFromSource, noticesKey } from '@/lib/notices'
import { useUnread } from '@/lib/notifications'
import { mapPagedItems, nextPageParam, uniqueItems } from '@/lib/paging'

type Filter = 'all' | 'unread'

/** 一页多少条（同用户列表）：一屏放十来条，20 条够翻两屏 */
const PAGE_SIZE = 20

/**
 * 通知列表。
 *
 * 🔴 **不用表格、不做分页器。** 这是移动端和 web 端分道的地方（issue #39 第 1 条
 * 拍 C 路线的判据就是这个）—— 这里是「一条条 + 下拉刷新 + 翻到底继续拉」。
 *
 * 🔴 **翻页照用户列表那份范式**（`useInfiniteQuery` + `FlatList`，见 `src/app/` 分册）。原来是
 * `page: 1, size: 50` 一次拉完 + `ScrollView` + `map()`：超过 50 条的账号在「全部」里永远看不到更早的通知，
 * 屏上也没有任何「还有更多」的提示（#496）。
 */
export default function NotificationsScreen() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const router = useRouter()
  const { refresh: refreshUnread, unread, known: unreadKnown } = useUnread()
  const [filter, setFilter] = React.useState<Filter>('all')
  /** 长按要删的那一条（#449）。只有发给我本人的（`deletable`）长按才有反应 */
  const [deleting, setDeleting] = React.useState<Notification | null>(null)

  /**
   * 🔴 **筛选条件进 query key，竞态就从结构上消失了。**
   *
   * 手写的版本是 `useEffect` + `useState` + 一个请求序号 ref：切页签会让两个
   * 请求同时在飞，**后到的赢**，而后到的不一定是当前页签的 ——
   * 表现是「选了未读、列表里却混着已读」，只在网络慢时出现，本机几乎复现不出来。
   * 序号 ref 能挡住，但那是每个列表屏都要自己再想一遍的东西。
   * key 里带 `filter` 之后，两个页签是**两份缓存**，没有互相覆盖这回事，
   * 而且切回去还是秒开。
   */
  const listKey = ['notifications', 'list', filter] as const
  const list = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api.GET('/api/v1/sys/notifications', {
        /*
         * ⚠️ 查询参数走 `params.query`，**不要自己拼字符串** —— 拼的话参数名
         * 不会被校验（写成 `unreadd=true` 后端会静默忽略，界面上像筛选没生效）。
         *
         * 🔴 **也不要用条件展开** `...(cond ? { unread: true } : {})`：
         * 展开进来的属性**绕过 TS 的多余属性检查**，写错名字一样不报
         * （实测：`unreadd` 经展开是 0 错误，直接写是 1 错误）。
         * 该省的参数传 `undefined` —— openapi-fetch 的 querySerializer 会跳过它。
         */
        params: { query: { page: pageParam, size: PAGE_SIZE, unread: filter === 'unread' ? true : undefined } },
      }),
    getNextPageParam: nextPageParam,
  })

  // 🔴 按 id 去重：翻页期间来了新通知，第 2 页会和第 1 页重叠一条（重复显示、FlatList 重复 key）
  const items = React.useMemo(() => (list.data ? uniqueItems(list.data.pages) : null), [list.data])
  // 首屏失败才占整屏；翻页失败挂在列表底部（前面的数据是好的），下拉刷新失败走 toast —— 三个分开（见 users/index.tsx）
  const firstPageError = list.isError && items === null ? errText(list.error) : null
  const nextPageError = list.isFetchNextPageError ? errText(list.error) : null

  async function onRefresh() {
    const [r] = await Promise.all([list.refetch(), refreshUnread()])
    if (r.isError) toast.error(t('刷新失败'), { description: errText(r.error) })
  }

  async function markRead(n: Notification) {
    if (n.read_time) return
    // 乐观更新：这个接口是幂等的（重复标记返回 0 行也算成功），
    // 失败了也不用手工回滚 —— 下面 onSettled 里的 invalidate 会纠正
    const now = new Date().toISOString()
    qc.setQueryData<InfiniteData<NotificationPage, number>>(listKey, (prev) =>
      mapPagedItems(prev, (x: Notification) => (x.id === n.id ? { ...x, read_time: now } : x)),
    )
    try {
      // 路径参数走 `params.path`：第一个参数是 **schema 里的模板** `{pk}`，
      // 不是拼好的串 —— 这样路径写错就是编译错误
      await api.PUT('/api/v1/sys/notifications/{pk}/read', { params: { path: { pk: n.id } } })
    } finally {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['notifications', 'list'] }),
        refreshUnread(),
        // 公告的已读跟着收件箱这一行走 —— 首页「公告」组的未读圆点也要跟着变
        qc.invalidateQueries({ queryKey: noticesKey.feeds }),
      ])
    }
  }

  /**
   * 点一行：标已读（和原来一样）；审批消息按单号进详情。
   *
   * ⚠️ 其余分类的 `link` 是 **web 的路由**（`/profile`、`/task/...`），移动端没有对应页面，
   * 仍然只标已读不跳。认公告靠 `source`（`notice:<id>`），**不靠解析 `link`** ——
   * 链接是给 web 用的，形状随 web 的路由改。
   *
   * 🔴 **公告那一行点了不在这里标已读，交给详情屏**（#190）。必须确认的公告在这里标掉就等于替读者点了
   * 「我已阅读」—— 后端对那种公告只认显式已读，这一标就是。收件箱这一行现在带 `requires_ack` 了（「全部已读」
   * 按钮要用），但标已读仍只放在详情屏一处：普通的打开成功才标（和原来一样），必须确认的等读者点按钮。
   * 打不开（404 = 已撤回 / 过期）的那一行后端会自己撤掉
   */
  function onPressRow(n: Notification) {
    const noticeId = noticeIdFromSource(n.source)
    if (noticeId) {
      router.push({ pathname: '/notices/[id]', params: { id: noticeId } })
      return
    }
    void markRead(n)
    const id = workflowIdOf(n.link)
    if (id) router.push({ pathname: '/workflow/[id]', params: { id } })
  }

  const markAll = useMutation({
    mutationFn: () => api.PUT('/api/v1/sys/notifications/read-all'),
    /*
     * 🔴 失败要说一声（硬纪律 9，#496）：原来只有 `onSettled`，断网 / 5xx 时按钮转一下就恢复、列表不变、
     * 什么都不说 —— 看起来像「点了没反应」。写操作失败走 toast（components 分册那张表），同屏的删除也是这样
     */
    onError: (e) => toast.error(t('全部已读失败'), { description: errText(e) }),
    onSettled: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['notifications'] }),
        qc.invalidateQueries({ queryKey: noticesKey.feeds }),
      ])
    },
  })

  /*
   * 删除（#449）：只有发给我本人的能删，公告和全员广播是全员共用的一行、后端不让删。
   * 🔴 写失败走 `toast.error`（components 分册那张表）：确认框关掉之后屏上没有位置可占，那条还在列表里就是对的
   */
  const del = useMutation({
    mutationFn: (n: Notification) =>
      api.DELETE('/api/v1/sys/notifications/{pk}', { params: { path: { pk: n.id } } }),
    onError: (e) => toast.error(t('删除失败'), { description: errText(e) }),
    onSettled: async () => {
      setDeleting(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['notifications'] }),
        qc.invalidateQueries({ queryKey: noticesKey.feeds }),
      ])
    },
  })

  const total = unread?.total ?? 0
  /*
   * 「全部已读」标得掉的条数：必须确认的公告（#190）后端会跳过，只能在详情屏点「我已阅读」。
   * 按 `total` 判的话，只剩那几条时按钮还亮着、点了什么都不变（红点照亮是对的 —— 它们确实没读）
   */
  const markable = Math.max(0, total - (unread?.requires_ack_count ?? 0))
  /*
   * 🔴 **只在「确实知道是 0」的时候禁用。**
   *
   * 曾经写的是 `disabled={total === 0}`，而 `total` 是 `unread?.total ?? 0` ——
   * 未读数那个请求失败时它是 0，于是按钮**永久禁用**，界面上没有任何理由，
   * 看起来像「这个功能不存在」（硬纪律 9）。`known`（= query 的 `isSuccess`）
   * 为假时放开：接口本身是幂等的，点了最多是白点一次。
   */
  const canMarkAll = !markAll.isPending && (!unreadKnown || markable > 0)

  return (
    <View className="bg-background flex-1">
      {/* 「全部已读」是对整屏的一个动作，放导航栏右上角（同「发起」「编辑」），页签独占一整行 */}
      <Stack.Screen
        options={{
          headerRight: () => (
            <HeaderAction
              label={t('全部已读')}
              onPress={() => markAll.mutate()}
              disabled={!canMarkAll}
              loading={markAll.isPending}
              testID="notif-mark-all"
            />
          ),
        }}
      />
      <View className="px-4 pt-3 pb-1">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList className="flex-row">
            <TabsTrigger value="all" className="flex-1">
              <Text>{t('全部')}</Text>
            </TabsTrigger>
            <TabsTrigger value="unread" className="flex-1">
              <Text>{total > 0 ? t('未读 {{n}}', { n: total }) : t('未读')}</Text>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </View>

      {/* 硬纪律 9：失败必须是**可见状态**，不是缺失状态 —— 不能让「拉取失败」
          和「一条通知都没有」长得一样 */}
      {firstPageError ? (
        <View className="px-4 pt-3">
          <Alert variant="destructive" icon={TriangleAlertIcon}>
            <AlertTitle>{t('通知拉取失败')}</AlertTitle>
            <AlertDescription>{firstPageError}</AlertDescription>
            <Button variant="outline" size="sm" onPress={() => void list.refetch()} className="mt-2 self-start">
              <Text>{t('重试')}</Text>
            </Button>
          </Alert>
        </View>
      ) : items === null ? (
        <View className="gap-3 px-4 pt-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => String(n.id)}
          contentContainerClassName="px-4 pb-10 pt-3"
          // 🔴 行的圆角取决于「是不是末行」，翻页后旧的末行要重画（同 users/index.tsx）
          extraData={items.length}
          refreshControl={
            <RefreshControl
              refreshing={list.isRefetching && !list.isFetchingNextPage}
              onRefresh={() => void onRefresh()}
            />
          }
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            // 🔴 一次滚动里会被调多次，不挡的话连发几页
            if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage()
          }}
          ListEmptyComponent={
            <Group className="mx-0 items-center gap-2 py-10">
              <Icon as={BellIcon} className="text-muted-foreground size-8" />
              <Text variant="small" className="text-muted-foreground">
                {t(filter === 'unread' ? '没有未读通知' : '还没有通知')}
              </Text>
              <Text className="text-muted-foreground text-center text-xs">
                {t(filter === 'unread' ? '所有通知都读过了' : '有新消息时会出现在这里')}
              </Text>
            </Group>
          }
          ListFooterComponent={
            <View className="gap-3 pt-4">
              {nextPageError ? (
                <View className="items-center gap-2">
                  <Text className="text-destructive text-xs">{t('加载更多失败')}</Text>
                  <Button variant="outline" size="sm" onPress={() => void list.fetchNextPage()}>
                    <Text>{t('重试')}</Text>
                  </Button>
                </View>
              ) : list.isFetchingNextPage ? (
                <ActivityIndicator size="small" />
              ) : !list.hasNextPage && (list.data?.pages.length ?? 0) > 1 ? (
                // 只有真的翻过页才说「没有更多了」—— 一页就装完的时候这句是噪音
                <Text className="text-muted-foreground/70 text-center text-xs">{t('没有更多了')}</Text>
              ) : null}
              {/* 长按没有视觉入口，不说就只有作者知道。只在这一屏真有能删的行时说 */}
              {items.some((n) => n.deletable) ? (
                <Text className="text-muted-foreground text-center text-xs">{t('长按发给你个人的通知可以删除')}</Text>
              ) : null}
            </View>
          }
          renderItem={({ item, index }) => (
            <NotifRow
              n={item}
              index={index}
              count={items.length}
              onPress={() => onPressRow(item)}
              onLongPress={item.deletable ? () => setDeleting(item) : undefined}
            />
          )}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) setDeleting(null)
        }}
        title={t('删除通知')}
        description={deleting ? t('确定删除「{{title}}」吗？此操作不可撤销。', { title: deleting.title }) : undefined}
        confirmLabel={t('删除')}
        cancelLabel={t('取消')}
        busy={del.isPending}
        onConfirm={() => deleting && del.mutate(deleting)}
        testID="notification-delete-confirm"
      />
    </View>
  )
}

function NotifRow({
  n,
  index,
  count,
  onPress,
  onLongPress,
}: {
  n: Notification
  index: number
  count: number
  onPress: () => void
  /** 只有能删的行才传（#449）；不传 = 长按没反应，公告不会弹一个注定失败的确认框 */
  onLongPress?: () => void
}) {
  const { t } = useTranslation()
  const unread = !n.read_time
  // 公告来的那一行能点进详情 —— 给一枚 chevron，否则它和「只标已读」的行长得一样，没人知道能点进去
  const opensNotice = noticeIdFromSource(n.source) !== null
  return (
    // 🔴 要翻页的列表用 `ListItem`，不用 `Group` 包一整块（和虚拟化冲突，见 components 分册）
    <ListItem
      index={index}
      count={count}
      inset={20}
      onPress={onPress}
      onLongPress={onLongPress}
      testID={opensNotice ? 'notification-row-notice' : 'notification-row'}
      className="gap-2 px-5 py-3.5"
    >
      <View className="flex-1 gap-1.5">
        <View className="flex-row items-center gap-2">
          {/* 未读只用一枚主色圆点 —— 不要把分类标签染成主色，
              那是「状态」和「分类」两回事混在一起 */}
          {unread ? <View className="bg-primary h-1.5 w-1.5 rounded-full" /> : null}
          <Text className="text-muted-foreground text-[11px]">
            {t(NOTIFICATION_CATEGORY[n.category] ?? '通知')}
          </Text>
          {/* 📎：来源对象（公告）**现在**的附件数，后端查询时现算的 —— 发布之后再挂的也算 */}
          <AttachmentCount count={n.attachment_count} />
          {/* 必须确认的（#190）：「全部已读」标不掉它，标出来 —— 不然按钮灰了、红点还在，看不出为什么 */}
          {unread && n.requires_ack ? (
            <Text className="text-primary text-[11px]" testID="notification-needs-ack">
              {t('需确认')}
            </Text>
          ) : null}
          <View className="flex-1" />
          <Text className="text-muted-foreground text-[12px]">{relativeTime(n.created_time)}</Text>
        </View>
        <Text className={`text-[15px] ${unread ? 'font-semibold' : ''}`}>{n.title}</Text>
        <Text variant="small" className="text-muted-foreground leading-5" numberOfLines={2}>
          {n.content}
        </Text>
      </View>
      {opensNotice || workflowIdOf(n.link) ? <Chevron icon={ChevronRightIcon} /> : null}
    </ListItem>
  )
}

type NotificationPage = { items: Notification[]; page: number; total_pages: number }

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
