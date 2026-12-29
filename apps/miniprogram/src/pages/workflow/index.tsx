import { View } from '@tarojs/components'
import { useReachBottom, useRouter } from '@tarojs/taro'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionBar, Button, Group, Segmented, Skeleton, StateBlock } from '@/components/mobile'
import { ApprovalCard } from '@/components/mobile-workflow'
import { Screen } from '@/components/screen'
import { ListFooter } from '@/components/ui'
import { go } from '@/lib/nav'
import { uniqueItems } from '@/lib/paging'
import { useRefresh } from '@/lib/refresh'
import { type InboxTab, useInbox, useWorkflowCounts } from '@/lib/workflow'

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
            <StateBlock kind='error' title={t('审批单拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
          ) : (
            <Skeleton lines={4} />
          )
        ) : items.length === 0 ? (
          <StateBlock kind='empty' icon='file-check' title={t(TABS.find((x) => x.value === tab)!.empty)} />
        ) : (
          <Group>
            {items.map((row) => (
              <ApprovalCard key={row.id + ':' + (row.task_id ?? row.cc_id ?? '')} row={row} tab={tab}
                onClick={() => go('workflow-detail', { id: row.id })} />
            ))}
          </Group>
        )}
        {!!items?.length && <ListFooter q={q} />}
      </View>
      <ActionBar>
        <Button id='wf-start' onClick={() => go('workflow-start')}>
          {t('发起审批')}
        </Button>
      </ActionBar>
    </>
  )
}
