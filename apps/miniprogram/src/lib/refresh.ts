import Taro, { usePullDownRefresh } from '@tarojs/taro'

import { t } from '@admin/i18n'

import { toast } from '@/lib/nav'

/** 下拉刷新。失败要说一声：屏上还是旧数据，不说就像「刷新了但没有新的」 */
export const useRefresh = (...queries: { refetch: () => Promise<{ isError?: boolean }> }[]) =>
  usePullDownRefresh(() => {
    void Promise.all(queries.map((q) => q.refetch())).then((rs) => {
      Taro.stopPullDownRefresh()
      if (rs.some((r) => r.isError)) toast(t('刷新失败'))
    })
  })
