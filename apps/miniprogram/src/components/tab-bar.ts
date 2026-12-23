import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { useUnread } from '@/lib/notices'
import { queryClient } from '@/lib/query'
import { useWorkflowCounts } from '@/lib/workflow'

/** 页签栏是原生的：文字要跟着语言换，角标要自己推。三个页签页都调一次 */
export function useTabBar() {
  const { t, i18n } = useTranslation()
  const unread = useUnread().data?.total ?? 0
  const todo = useWorkflowCounts().data?.todo ?? 0

  const sync = () => {
    // 不在页签页上时微信会报错，回到页签页会再同步一次，不用处理
    const quiet = (p: Promise<unknown>) => void p?.catch?.(() => {})
    ;[t('首页'), t('应用'), t('我的')].forEach((text, index) => quiet(Taro.setTabBarItem({ index, text })))
    const badge = (index: number, n: number) =>
      quiet(n > 0 ? Taro.setTabBarBadge({ index, text: n > 99 ? '99+' : String(n) }) : Taro.removeTabBarBadge({ index }))
    badge(0, unread)
    badge(1, todo)
  }
  useDidShow(() => {
    sync()
    // 页签页切走也不卸载，react-query 不会当成重新进入：不主动问，待办和未读就停在上一次。只问过期的
    void queryClient.refetchQueries({ type: 'active', stale: true }, { cancelRefetch: false })
  })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sync 只依赖这三个值
  useEffect(sync, [i18n.language, unread, todo])
}
