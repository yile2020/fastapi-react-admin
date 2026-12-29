import { Text, View } from '@tarojs/components'
import { useReachBottom, useRouter } from '@tarojs/taro'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Group, PressRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { SummaryLines } from '@/components/workflow'
import { Badge, Btn, Dot, Empty, ErrorBlock, ListFooter, Segmented, Skeletons } from '@/components/ui'
import { relativeTime } from '@/lib/format'
import { go } from '@/lib/nav'
import { uniqueItems } from '@/lib/paging'
import { useRefresh } from '@/lib/refresh'
import { type InboxTab, type InstanceRow, STATUS_TEXT, STATUS_TONE, useInbox, useWorkflowCounts } from '@/lib/workflow'

export default function WorkflowPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('审批')}>
      <Inbox />
    </Screen>
  )
}

const TABS: { value: InboxTab; label: string; empty: string }[] = [
  { value: 'todo', label: '待办', empty: '没有待你审批的单子' },
  { value: 'done', label: '已办', empty: '你还没审批过单子' },
  { value: 'initiated', label: '我发起的', empty: '你还没发起过审批' },
  { value: 'cc', label: '抄送我的', empty: '没有抄送给你的单子' },
]

/** 每个页签关心的时间不同：什么时候到我这 / 我什么时候办的 / 什么时候抄给我 / 什么时候提交的 */
const timeOf = (r: InstanceRow, tab: InboxTab) =>
  tab === 'todo' ? r.arrived_time : tab === 'done' ? r.handled_time : tab === 'cc' ? r.cc_time : r.created_time

function Inbox() {
  const { t } = useTranslation()
  const asked = useRouter().params.tab
  const [tab, setTab] = useState<InboxTab>(TABS.find((x) => x.value === asked)?.value ?? 'todo')
  const q = useInbox(tab)
  const counts = useWorkflowCounts()
  useRefresh(q, counts)
  useReachBottom(() => {
    if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage()
  })

  const items = q.data && uniqueItems(q.data.pages, (r) => `${r.id}:${r.task_id ?? r.cc_id ?? ''}`)
  const countOf = (v: InboxTab) => (v === 'todo' ? counts.data?.todo : v === 'cc' ? counts.data?.cc_unread : 0)

  return (
    <>
      <View className='column body'>
        <Segmented value={tab} onChange={setTab} options={TABS.map((x) => ({ value: x.value, label: t(x.label), count: countOf(x.value) }))} />
        {!items ? (
          q.isError ? (
            <ErrorBlock title={t('审批单拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
          ) : (
            <Skeletons n={4} />
          )
        ) : items.length === 0 ? (
          <Empty icon='file-check' title={t(TABS.find((x) => x.value === tab)!.empty)} />
        ) : (
          <Group>
            {items.map((r) => {
              const at = timeOf(r, tab)
              return (
                <PressRow key={`${r.id}:${r.task_id ?? r.cc_id ?? ''}`} id={`wf-${r.id}`} onClick={() => go('workflow-detail', { id: r.id })}>
                  <View className='item'>
                    <View className='item-line'>
                      {tab === 'cc' && !r.read_time && <Dot />}
                      <Text className='item-title strong ellipsis'>{r.title}</Text>
                      {r.urgent && <Badge tone='bad'>{t('加急')}</Badge>}
                      {/* 待办都是「审批中」，挂徽标是噪音 */}
                      {tab !== 'todo' && <Badge tone={STATUS_TONE[r.status]}>{t(STATUS_TEXT[r.status])}</Badge>}
                    </View>
                    <SummaryLines row={r} />
                    <View className='item-foot'>
                      {/* 标题多半就是「谁的什么申请」，标题里有的不再说一遍 */}
                      <Text className={tab === 'todo' ? 'item-meta item-step ellipsis' : 'item-meta ellipsis'}>
                        {tab === 'todo' ? r.node_name : [r.initiator_name, r.definition_name].filter((x) => x && !r.title.includes(x)).join(' · ')}
                      </Text>
                      {at && <Text className='item-time'>{relativeTime(at)}</Text>}
                    </View>
                  </View>
                </PressRow>
              )
            })}
          </Group>
        )}
        {!!items?.length && <ListFooter q={q} />}
      </View>
      <View className='bottom-bar'>
        <View className='column bottom-bar-body'>
          <Btn id='wf-start' onClick={() => go('workflow-start')}>
            {t('发起审批')}
          </Btn>
        </View>
      </View>
    </>
  )
}
