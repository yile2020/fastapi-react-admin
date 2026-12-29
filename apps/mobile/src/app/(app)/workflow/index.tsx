import { ApprovalCard } from '@/components/approval-card'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import * as React from 'react'
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native'

import { HeaderAction } from '@/components/ui/grouped'
import { StateBlock } from '@/components/ui/feedback'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Segmented } from '@/components/ui/tabs'
import { Text } from '@/components/ui/text'
import { useInbox, useWorkflowCounts, type InboxTab } from '@/lib/workflow'

/**
 * 审批收件箱（#224 2a）：待办 · 已办 · 我发起的 · 抄送我的。
 *
 * 当前 tab 写在路由参数里（`?tab=cc`）：「应用」宫格 / 通知可以直接定位到某个 tab，
 * 而且从详情返回时 tab 还在（参数跟着这一屏走）。
 *
 * 四个 tab 各是一份 `useInfiniteQuery` 缓存（key 里带 tab），切回去秒开、互不串页。
 */
const TABS: { value: InboxTab; label: string; empty: string }[] = [
  { value: 'todo', label: '待办', empty: '没有待你审批的单子' },
  { value: 'done', label: '已办', empty: '你还没审批过单子' },
  { value: 'initiated', label: '我发起的', empty: '你还没发起过审批' },
  { value: 'cc', label: '抄送我的', empty: '没有抄送给你的单子' },
]

function isTab(v: unknown): v is InboxTab {
  return TABS.some((x) => x.value === v)
}

export default function WorkflowInboxScreen() {
  const { t } = useTranslation()
  const router = useRouter()
  const params = useLocalSearchParams<{ tab?: string }>()
  const tab: InboxTab = isTab(params.tab) ? params.tab : 'todo'
  const q = useInbox(tab)
  const counts = useWorkflowCounts()

  const items = q.data ? q.data.pages.flatMap((p) => p.items) : null
  // 首屏失败占住整块（硬纪律 9）；翻页失败只挂在底部，已经加载的照常显示
  const firstPageError = !q.data && q.error ? q.error.message : null
  const nextPageError = q.data && q.isFetchNextPageError ? (q.error?.message ?? null) : null

  async function onPullRefresh() {
    await Promise.all([q.refetch(), counts.refetch()])
  }

  const badge = (v: InboxTab) => (v === 'todo' ? counts.data?.todo : v === 'cc' ? counts.data?.cc_unread : 0) ?? 0

  return (
    <View className="bg-background flex-1">
      {/* 发起入口在导航栏右上角：收件箱是这一屏的主体，「发起」是一个动作 */}
      <Stack.Screen
        options={{
          headerRight: () => (
            <HeaderAction label={t('发起审批')} onPress={() => router.push('/workflow/start')} testID="wf-start-entry" />
          ),
        }}
      />
      <View className="px-ui-lg pt-ui-md pb-ui-sm">
        <Segmented value={tab} onChange={(v) => router.setParams({ tab: v })}
          options={TABS.map(x => ({
            value: x.value, label: t(x.label), count: badge(x.value) || undefined, testID: `wf-tab-${x.value}`,
          }))} />
      </View>

      {firstPageError ? (
        <StateBlock kind="error" title={t('审批单拉取失败')} message={firstPageError} onRetry={() => void q.refetch()} />
      ) : items === null ? (
        <View className="px-ui-lg py-ui-sm">
          <Skeleton lines={4} className="min-h-ui-row rounded-ui-card" />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(r) => `${r.id}:${r.task_id ?? r.cc_id ?? ''}`}
          contentContainerClassName="px-ui-lg pt-ui-xs pb-10"
          // 🔴 行的圆角取决于「是不是末行」，翻页后旧的末行要重画 —— FlatList 默认不重画没变的行
          extraData={items.length}
          refreshControl={
            <RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void onPullRefresh()} />
          }
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage()
          }}
          ListEmptyComponent={
            <StateBlock kind="empty" title={t(TABS.find((x) => x.value === tab)!.empty)}>
              {/* 空态给下一步：「我发起的」空着时最自然的动作就是发起一张 */}
              {tab === 'initiated' ? (
                <Button variant="secondary" size="sm" className="mt-ui-sm" onPress={() => router.push('/workflow/start')}>
                  <Text>{t('发起审批')}</Text>
                </Button>
              ) : null}
            </StateBlock>
          }
          ListFooterComponent={
            nextPageError ? (
              <View className="items-center gap-ui-sm pt-ui-lg">
                <Text className="text-action-red text-ui-caption">{t('加载更多失败')}</Text>
                <Button variant="secondary" size="sm" onPress={() => void q.fetchNextPage()}>
                  <Text>{t('重试')}</Text>
                </Button>
              </View>
            ) : q.isFetchingNextPage ? (
              <View className="items-center pt-ui-lg">
                <ActivityIndicator size="small" />
              </View>
            ) : null
          }
          renderItem={({ item, index }) => (
            <ApprovalCard
              index={index}
              count={items.length}
              row={item}
              tab={tab}
              onPress={() =>
                router.push({ pathname: '/workflow/[id]', params: { id: item.id } })
              }
            />
          )}
        />
      )}
    </View>
  )
}
