import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'

import { api } from '../../api-client/client'
import { userPreferenceKeys } from '../../auth/user-preferences'
import { LAYOUT_PREF_KEY } from './layout'

export const DASHBOARD_BASE = '/api/v1/sys/dashboard'
type Published = { version: number; layout: unknown }
export type Draft = Published & {
  revision: number
  published_by: string | null
  published_time: string | null
}

export const publishedQuery = queryOptions({
  queryKey: ['dashboard', 'default'],
  queryFn: () => api.GET<Published>(DASHBOARD_BASE + '/default'),
  staleTime: 0,
  retry: false,
})

export function useResetDashboard() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.DELETE<Published>(DASHBOARD_BASE + '/personal'),
    meta: { suppressErrorToast: true },
    onSuccess: async (current) => {
      const key = userPreferenceKeys.one(LAYOUT_PREF_KEY)
      await Promise.all([qc.cancelQueries({ queryKey: key }), qc.cancelQueries({ queryKey: publishedQuery.queryKey })])
      qc.setQueryData(publishedQuery.queryKey, current)
      qc.setQueryData(key, {
        key: LAYOUT_PREF_KEY,
        value: null,
        updated_time: null,
      })
    },
  })
}
