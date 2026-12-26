import { queryOptions } from '@tanstack/react-query'

import { api } from '../api-client/client'

/** 登录页提示（#560）：演示账号和联系链接，后端只从环境变量读。没配的项是空串 */
export type LoginHints = {
  demo_username: string
  demo_password: string
  contact_url: string
  contact_url_en: string
}

export const loginHintsQuery = queryOptions({
  queryKey: ['auth', 'login-hints'] as const,
  queryFn: () => api.GET<LoginHints>('/api/v1/auth/login-hints'),
  staleTime: 5 * 60_000,
})
