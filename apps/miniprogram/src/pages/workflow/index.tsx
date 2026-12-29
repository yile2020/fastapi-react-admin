import { View } from '@tarojs/components'
import { inboxRowKey } from '@admin/api'
import Taro, { useDidShow, useReachBottom, useRouter } from '@tarojs/taro'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionBar, Button, CheckRow, Group, SearchField, Segmented, Skeleton, StateBlock } from '@/components/mobile'
import { ApprovalCard } from '@/components/mobile-workflow'
import { Screen } from '@/components/screen'
import { ListFooter } from '@/components/ui'
import { useDebounced } from '@/lib/debounce'
import { useMe } from '@/lib/session'
import { go, toast } from '@/lib/nav'
import { uniqueItems } from '@/lib/paging'
import { useRefresh } from '@/lib/refresh'
import { type InboxTab, newKey, todoRun, useInbox, useWorkflowCounts } from '@/lib/workflow'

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
  const me = useMe()
  const [run] = useState(newKey)
  useDidShow(() => todoRun.stop(run))
  useEffect(() => () => todoRun.stop(run), [run])
  const [input, setInput] = useState('')
  const keyword = useDebounced(input.trim())
  const preference = 'admin.workflow.continuous'
  const [continuous, setContinuous] = useState(() => {
    try { return Taro.getStorageSync(preference) === '1' } catch { return false }
  })
  const toggle = () => {
    try {
      Taro.setStorageSync(preference, continuous ? '0' : '1')
      setContinuous(!continuous)
    } catch {
      toast(t('操作失败，请重试'))
    }
  }
  const q = useInbox(tab, keyword)
  const counts = useWorkflowCounts()
  useRefresh(q, counts)
  useReachBottom(() => {
    if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage()
  })

  const items = q.data && uniqueItems(q.data.pages, inboxRowKey)
  const countOf = (v: InboxTab) => (v === 'todo' ? counts.data?.todo : v === 'cc' ? counts.data?.cc_unread : 0)

  return (
    <>
      <View className='column body'>
        <Segmented value={tab} onChange={setTab} options={TABS.map((x) => ({ value: x.value, label: t(x.label), count: countOf(x.value) }))} />
        <SearchField id='wf-search' value={input} maxLength={64} placeholder={t('搜索标题或摘要')} onChange={setInput} />
        {tab === 'todo' && <Group><CheckRow id='wf-continuous' multiple title={t('连续办理')} checked={continuous} onClick={toggle} /></Group>}
        {q.isError && !q.isFetchNextPageError ? (
          <StateBlock kind='error' title={t('审批单拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
        ) : !items ? (
          <Skeleton lines={4} />
        ) : items.length === 0 ? (
          <StateBlock kind='empty' icon='file-check' title={keyword ? t('没有搜到匹配的审批单') : t(TABS.find((x) => x.value === tab)!.empty)} />
        ) : (
          <Group>
            {items.map((row, index) => (
              <ApprovalCard key={inboxRowKey(row)} row={row} tab={tab} disabled={input.trim() !== keyword}
                onClick={() => {
                  const chain = tab === 'todo' && continuous && me && row.task_id
                  if (chain) todoRun.start(run, String(me.id), keyword, index, row)
                  go('workflow-detail', chain ? { id: row.id, run } : { id: row.id })
                }} />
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
