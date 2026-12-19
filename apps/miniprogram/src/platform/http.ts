import type { ApiClientConfig } from '@admin/api'

/** H5 用浏览器自带的 `fetch` / XHR，什么都不注入。小程序那份在 `http.weapp.ts`，Taro 按后缀选 */
export const transport: Pick<ApiClientConfig, 'fetch' | 'Request' | 'upload'> = {}
