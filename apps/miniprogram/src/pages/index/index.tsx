import { Text, View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { Group, ListRow, Skeleton, StateBlock, Tag } from '@/components/mobile'
import { BrandTop } from '@/components/brand-top'
import { GroupHeader, PressRow } from '@/components/grouped'
import { NoticeMeta } from '@/components/notice'
import { Screen } from '@/components/screen'
import { useTabBar } from '@/components/tab-bar'
import { Chevron, Count, Dot, Icon } from '@/components/ui'
import { errorText } from '@/lib/api'
import { relativeTime } from '@/lib/format'
import { go, toast } from '@/lib/nav'
import { type NoticeFeedItem, publishedAt, useMarkRead, useNoticeBanner, useNoticeFeed, useUnread } from '@/lib/notices'
import { useRefresh } from '@/lib/refresh'
import { useMe } from '@/lib/session'
import { type InboxTab, isWorkflowMissing, useInbox, useWorkflowCounts } from '@/lib/workflow'

import './index.css'

export default function HomePage() {
  return (
    <Screen>
      <Home />
    </Screen>
  )
}

/** 按本机时间问好，说的是「你现在」，不是账号设定的时区。返回 key */
function greeting() {
  const h = new Date().getHours() // tz-ok: 问候语刻意按设备钟点
  if (h < 6) return '夜深了'
  if (h < 12) return '上午好'
  if (h < 14) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

const TILES: { tab: InboxTab; label: string; icon: string }[] = [
  { tab: 'todo', label: '待办', icon: 'inbox' },
  { tab: 'done', label: '已办', icon: 'check-check' },
  { tab: 'initiated', label: '我发起的', icon: 'send' },
  { tab: 'cc', label: '抄送我的', icon: 'mail' },
]

function Home() {
  const { t } = useTranslation()
  const me = useMe()
  const unread = useUnread()
  const banner = useNoticeBanner()
  const feed = useNoticeFeed(3)
  const todo = useInbox('todo')
  const counts = useWorkflowCounts()
  useTabBar()
  useRefresh(unread, banner, feed, counts, todo)

  // 服务端没装审批插件：整块不出，不算错误
  const noWorkflow = isWorkflowMissing(counts.error)
  const todos = todo.data?.pages[0]?.items.slice(0, 3)
  const countOf = (tab: InboxTab) => (tab === 'todo' ? counts.data?.todo : tab === 'cc' ? counts.data?.cc_unread : 0) ?? 0
  const total = unread.data?.total ?? 0
  // 已经在最上面单独提醒的那条，公告列表里不再出现第二次
  const pinned = banner.data ?? []
  const news = feed.data?.items.filter((n) => !pinned.some((b) => b.id === n.id))

  return (
    <>
      <BrandTop>
        <View className='muted hello'>{t(greeting())}</View>
        <Text id='home-name' className='big-title'>
          {me?.nickname || me?.username}
        </Text>
      </BrandTop>
      <View className='column body'>
        {pinned.map((n) => (
          <BannerItem key={String(n.id)} n={n} />
        ))}

        {(!news || news.length > 0 || pinned.length === 0) && <GroupHeader>{t('公告')}</GroupHeader>}
        {news ? (
          <Group>
            {news.length === 0 && pinned.length === 0 && <View className='row muted'>{t('暂无公告')}</View>}
            {news.map((n) => (
              <PressRow key={String(n.id)} id={`notice-${n.id}`} onClick={() => go('notice', { id: String(n.id) })}>
                <View className='item'>
                  <View className='item-line'>
                    {!n.read && <Dot />}
                    <Text className={n.read ? 'item-title ellipsis' : 'item-title strong ellipsis'}>{n.title}</Text>
                    <Text className='item-time'>{relativeTime(publishedAt(n))}</Text>
                  </View>
                  <NoticeMeta n={n} />
                </View>
              </PressRow>
            ))}
          </Group>
        ) : feed.isError ? (
          <StateBlock kind='error' title={t('公告拉取失败')} message={feed.error.message} onRetry={() => void feed.refetch()} />
        ) : (
          <Skeleton lines={1} />
        )}

        {!noWorkflow && (
          <>
            <GroupHeader>{t('我的审批')}</GroupHeader>
            <View className='tiles'>
              {TILES.map((x) => (
                <View key={x.tab} id={`wf-${x.tab}`} className='tile' hoverClass='pressed' onClick={() => go('workflow', { tab: x.tab })}>
                  <View className='tile-icon'>
                    <Icon name={x.icon} className='fg' />
                    <View className='tile-count'>
                      <Count n={countOf(x.tab)} />
                    </View>
                  </View>
                  <Text className='tile-label'>{t(x.label)}</Text>
                </View>
              ))}
            </View>
            {todo.isError && !todos ? (
              <View className='gap-top'>
                <StateBlock kind='error' title={t('审批单拉取失败')} message={todo.error.message} onRetry={() => void todo.refetch()} />
              </View>
            ) : (
              todos &&
              todos.length > 0 && (
                <View className='gap-top'>
                  <Group>
                    {todos.map((r) => (
                      <PressRow key={r.task_id ?? r.id} onClick={() => go('workflow-detail', { id: r.id })}>
                        <View className='item'>
                          <View className='item-line'>
                            <Text className='item-title ellipsis'>{r.title}</Text>
                            {r.urgent && <Tag tone='danger'>{t('加急')}</Tag>}
                          </View>
                          <View className='item-body ellipsis'>
                            {[!r.title.includes(r.initiator_name ?? '') && r.initiator_name, r.node_name, r.arrived_time && relativeTime(r.arrived_time)]
                              .filter(Boolean)
                              .join(' · ')}
                          </View>
                        </View>
                        <Chevron />
                      </PressRow>
                    ))}
                  </Group>
                </View>
              )
            )}
          </>
        )}

        <GroupHeader>{t('入口')}</GroupHeader>
        <Group>
          <ListRow arrow
            id='home-notifications'
            icon='bell'
            title={t('通知')}
            strong={total > 0}
            value={unread.isSuccess && (total > 0 ? t('{{n}} 条未读', { n: total }) : t('没有未读'))}
            onClick={() => go('notifications')}
          />
        </Group>
      </View>
    </>
  )
}

/** 紧急置顶公告。必须确认的不能在这里关掉，要点进去读完再确认 */
function BannerItem({ n }: { n: NoticeFeedItem }) {
  const { t } = useTranslation()
  const mark = useMarkRead()
  if (mark.isPending || mark.isSuccess) return null
  return (
    <View className='alert' hoverClass='pressed' onClick={() => go('notice', { id: String(n.id) })}>
      <Icon name='megaphone' className='bad' />
      <View className='alert-text'>
        <View className='strong clamp-2'>{n.title}</View>
        <View className='row-sub'>
          {n.require_ack ? t('点标题阅读并确认') : `${t('紧急')} · ${relativeTime(publishedAt(n))}`}
        </View>
      </View>
      {n.require_ack || n.notification_id == null ? (
        <Chevron />
      ) : (
        <View
          className='alert-close'
          hoverClass='pressed'
          onClick={(e) => {
            e.stopPropagation()
            mark.mutate(n.notification_id!, { onError: (err) => toast(errorText(err)) })
          }}
        >
          <Icon name='x' />
        </View>
      )}
    </View>
  )
}
