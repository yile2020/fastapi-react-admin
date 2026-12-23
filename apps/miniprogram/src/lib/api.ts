import { ApiError, createApiClient, NETWORK_STATUS } from '@admin/api'
import type { paths } from '@admin/api/schema'
import { currentLanguage, t } from '@admin/i18n'

import { transport } from '@/platform/http'

/**
 * access token 只放内存，冷启动 / 刷新页面靠 refresh cookie 静默恢复（和 web 一样，#138）。
 * 小程序的 refresh cookie 由 `platform/cookie-jar.ts` 自己存
 */
let token: string | null = null

const BASE = process.env.TARO_APP_API_BASE ?? ''

export const api = createApiClient<paths>({
  ...transport,
  getBaseUrl: () => BASE,
  getToken: () => token,
  setToken: (v) => {
    token = v
  },
  clearToken: () => {
    token = null
  },
  getLanguage: () => currentLanguage(),
  onNetworkError: (err) =>
    new ApiError(
      NETWORK_STATUS,
      NETWORK_STATUS,
      t('连不上服务器（{{base}}）：{{reason}}', { base: BASE || '/', reason: err.message }),
      err.detail,
    ),
})

export const setToken = (v: string | null) => {
  token = v
}

/** 接口给的 `/uploads/…` 相对地址 → 完整地址。H5 同源部署时没有 BASE，用当前页面的 */
export const absoluteUrl = (path: string) => `${BASE || window.location.origin}${path}`

/** 正文图片只放行本服务器的，拿它当判据 */
export const API_BASE = BASE

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
