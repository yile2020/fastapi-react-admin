import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { useMe } from '@/lib/session'

/** `known` 为假时 `can` 一律是 false —— 要先看 `error`，别把「没问上」显示成「没权限」（硬纪律 9） */
export function usePerm() {
  const me = useMe()
  const q = useQuery({
    queryKey: ['auth', 'codes'],
    queryFn: () => api.GET('/api/v1/auth/codes'),
    enabled: me !== null,
    staleTime: 5 * 60_000,
  })
  const root = me?.is_superuser ?? false
  const can = (code: string) => root || (q.data ?? []).includes(code)
  return {
    known: root || q.isSuccess,
    error: q.error?.message ?? null,
    refetch: q.refetch,
    can,
    /** 后端对写接口还要求 `is_staff` */
    canWrite: (code: string) => root || ((me?.is_staff ?? false) && can(code)),
  }
}
