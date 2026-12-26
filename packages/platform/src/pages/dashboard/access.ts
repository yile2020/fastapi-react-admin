import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { codesQuery, meQuery, sidebarQuery } from '../../auth/queries'
import { dashKeys, isAccessDenied } from './api'

/**
 * 外壳的身份、权限和菜单会缓存整个会话。工作台每次挂载、从隐藏页签回来或手动刷新，
 * 都先复核三者，再允许卡片挂载。失败时 React Query 仍有旧 data，不能据此放行。
 */
export function useDashboardAccess() {
  const qc = useQueryClient()
  const me = useQuery(meQuery)
  const codes = useQuery(codesQuery)
  const sidebar = useQuery(sidebarQuery)
  const { refetch: loadMe } = me
  const { refetch: loadCodes } = codes
  const { refetch: loadSidebar } = sidebar
  // 每轮检查携带本轮被拒绝的卡片，避免权限接口与卡片接口不一致时循环重试。
  const [denied, setDenied] = React.useState<ReadonlySet<string>>(() => new Set())
  const [verified, setVerified] = React.useState<ReadonlySet<string> | null>(null)
  const refresh = () => setDenied(new Set())

  React.useLayoutEffect(() => {
    let current = true
    // 移除按权限过滤的发布版、系统区各时区缓存并取消在途查询，迟到的旧响应不能回填。
    qc.removeQueries({ queryKey: dashKeys.all })
    void Promise.all([loadMe(), loadCodes(), loadSidebar()]).then(() => {
      if (current) setVerified(denied)
    })

    // 通过权限复核后仍可能在卡片请求返回前被撤权。禁用被拒卡片，
    // 并重新核对共享权限的其他卡片（例如访问统计与「需要你留意」的登录失败来源）。
    const unsubscribe = qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'error' || !isAccessDenied(event.action.error)) return
      const id = event.query.meta?.dashboardCard
      if (typeof id !== 'string') return
      setDenied((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
    })
    return () => {
      current = false
      unsubscribe()
      setVerified(null)
    }
  }, [qc, loadMe, loadCodes, loadSidebar, denied])

  const checking = verified !== denied || me.isFetching || codes.isFetching || sidebar.isFetching
  const error = checking ? null : me.error ?? codes.error ?? sidebar.error
  const ready = !checking && !error && Boolean(me.data && codes.data && sidebar.data)
  return { me, ready, checking, refresh, error, denied }
}
