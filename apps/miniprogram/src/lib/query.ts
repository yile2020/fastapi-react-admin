import { focusManager, QueryClient } from '@tanstack/react-query'

import { ApiError } from '@admin/api'

import { watchFocus } from '@/platform/focus'

/** 401 由 `@admin/api` 收尾；403 / 404 / 422 / 429 再打一次也是同样的结果 */
const retry = (count: number, err: unknown) => {
  if (err instanceof ApiError && (err.isUnauthorized || err.isForbidden || err.isRateLimited || err.isValidation || err.httpStatus === 404))
    return false
  return count < 2
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry, staleTime: 30_000 }, mutations: { retry: false } },
})

watchFocus((focused) => focusManager.setFocused(focused))
