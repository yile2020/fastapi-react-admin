import { Text, View } from '@tarojs/components'
import { useReachBottom } from '@tarojs/taro'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Group, Segmented, Skeleton, StateBlock, Tag } from '@/components/mobile'
import { GroupNote, PressRow } from '@/components/grouped'
import { FileCount } from '@/components/notice'
import { Screen } from '@/components/screen'
import { Chevron, Dot, ListFooter } from '@/components/ui'
import { api, errorText } from '@/lib/api'
import { relativeTime, summaryPairs } from '@/lib/format'
import { confirmDialog, go, toast } from '@/lib/nav'
import { keys, NOTIFICATION_CATEGORY, noticeIdOf, type Notification, useMarkRead, useUnread } from '@/lib/notices'
import { workflowIdOf } from '@admin/api'
import { nextPageParam, uniqueItems } from '@/lib/paging'
import { useRefresh } from '@/lib/refresh'

import './index.css'

/** 审批通知的正文就是那行「字段：值；字段：值」。这里只要认得出是哪张单，留值、去掉字段名 */
const summaryText = (n: Notification) => {
  const pairs = workflowIdOf(n.link) ? summaryPairs(n.content) : []
  return pairs.length > 1 ? pairs.map((p) => p.value).join(' · ') : n.content
}

export default function NotificationsPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('通知')}>
      <Notifications />
    </Screen>
  )
}

function Notifications() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const unread = useUnread()
  const markRead = useMarkRead()
  const list = useInfiniteQuery({
    queryKey: [...keys.notifications, 'list', filter],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api.GET('/api/v1/sys/notifications', {
        params: { query: { page: pageParam, size: 20, unread: filter === 'unread' ? true : undefined } },
      }),
    getNextPageParam: nextPageParam,
  })
  const reload = () =>
    Promise.all([qc.invalidateQueries({ queryKey: keys.notifications }), qc.invalidateQueries({ queryKey: ['notices'] })])

  const markAll = useMutation({
    mutationFn: () => api.PUT('/api/v1/sys/notifications/read-all'),
    onError: (e) => toast(`${t('全部已读失败')}：${errorText(e)}`),
    onSettled: reload,
  })
  const remove = useMutation({
    mutationFn: (id: string | number) => api.DELETE('/api/v1/sys/notifications/{pk}', { params: { path: { pk: id } } }),
    onError: (e) => toast(`${t('删除失败')}：${errorText(e)}`),
    onSettled: reload,
  })

  useRefresh(list, unread)
  useReachBottom(() => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage()
  })

  const items = list.data && uniqueItems(list.data.pages, (n) => String(n.id))
  const total = unread.data?.total ?? 0
  // 必须确认的公告「全部已读」标不掉，只剩它们时按钮要灰。未读数没问上时放开，否则按钮永久灰着还没有理由
  const markable = !unread.isSuccess || total - (unread.data.requires_ack_count ?? 0) > 0

  const open = (n: Notification) => {
    const noticeId = noticeIdOf(n.source)
    // 公告的已读交给详情页：必须确认的不能在这里替读者标掉，打不开的也不该算读过
    if (noticeId) return go('notice', { id: noticeId })
    if (!n.read_time) markRead.mutate(n.id, { onError: (e) => toast(errorText(e)) })
    const workflowId = workflowIdOf(n.link)
    if (workflowId) go('workflow-detail', { id: workflowId })
  }

  /** 只有发给本人的能删，公告是全员共用的一行 */
  const askRemove = async (n: Notification) => {
    const ok = await confirmDialog({
      title: t('删除通知'),
      content: t('确定删除「{{title}}」吗？此操作不可撤销。', { title: n.title }),
      confirmText: t('删除'),
      cancelText: t('取消'),
    })
    if (ok) remove.mutate(n.id)
  }

  return (
    <View className='column body'>
      <View className='n-bar'>
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('全部') },
            { value: 'unread', label: total > 0 ? t('未读 {{n}}', { n: total }) : t('未读') },
          ]}
        />
        {items && items.length > 0 && (
          <Text
            id='mark-all'
            className={markable && !markAll.isPending ? 'link' : 'link off'}
            onClick={() => markable && !markAll.isPending && markAll.mutate()}
          >
            {t('全部已读')}
          </Text>
        )}
      </View>
      {!items ? (
        list.isError ? (
          <StateBlock kind='error' title={t('通知拉取失败')} message={list.error.message} onRetry={() => void list.refetch()} />
        ) : (
          <Skeleton />
        )
      ) : items.length === 0 ? (
        <StateBlock kind='empty'
          icon='bell'
          title={filter === 'unread' ? t('没有未读通知') : t('还没有通知')}
          message={filter === 'unread' ? t('所有通知都读过了') : t('有新消息时会出现在这里')}
        />
      ) : (
        <Group>
          {items.map((n) => (
            <PressRow key={String(n.id)} id={`n-${n.id}`} onClick={() => open(n)} onLongPress={n.deletable ? () => void askRemove(n) : undefined}>
              <View className='item'>
                <View className='item-line'>
                  {!n.read_time && <Dot />}
                  <Text className='n-kind'>{t(NOTIFICATION_CATEGORY[n.category] ?? '通知')}</Text>
                  <FileCount n={n.attachment_count} />
                  {!n.read_time && n.requires_ack && <Tag tone='primary'>{t('需确认')}</Tag>}
                  <View className='item-meta' />
                  <Text className='item-time'>{relativeTime(n.created_time)}</Text>
                </View>
                <View className={n.read_time ? 'n-title' : 'n-title strong'}>{n.title}</View>
                <View className='item-body clamp-2'>{summaryText(n)}</View>
              </View>
              {(noticeIdOf(n.source) || workflowIdOf(n.link)) && <Chevron />}
            </PressRow>
          ))}
        </Group>
      )}
      {!!items?.length && <ListFooter q={list} />}
      {items?.some((n) => n.deletable) && <GroupNote>{t('长按发给你个人的通知可以删除')}</GroupNote>}
    </View>
  )
}
