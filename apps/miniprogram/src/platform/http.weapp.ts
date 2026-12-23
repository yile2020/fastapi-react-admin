import Taro from '@tarojs/taro'

import { type ApiClientConfig, UploadAbortedError } from '@admin/api'

import { cookieFor, storeCookies } from './cookie-jar'
import { Request, Response } from './web-globals'

/** 微信的失败对象是 `{ errMsg }`，不是 `Error` —— 原样抛出去界面上就是 `[object Object]` */
function toError(err: unknown): Error {
  if (err instanceof Error) return err
  const msg = (err as { errMsg?: unknown } | null)?.errMsg
  return new Error(typeof msg === 'string' ? msg : String(err))
}

/** `Set-Cookie`：`res.cookies` 是拆好的数组；老基础库只有响应头，多条会并成一个字符串 */
function setCookiesOf(res: { cookies?: string[]; header?: Record<string, unknown> }): string[] {
  if (res.cookies?.length) return res.cookies
  const key = Object.keys(res.header ?? {}).find((k) => k.toLowerCase() === 'set-cookie')
  const raw = key ? res.header![key] : null
  if (Array.isArray(raw)) return raw.map(String)
  // 逗号后面跟着 `名字=` 才是下一条 —— `Expires=Wed, 21 Oct` 里也有逗号
  return typeof raw === 'string' ? raw.split(/,(?=\s*[^;,=\s]+=)/) : []
}

const wxFetch = (input: string | Request, init: ConstructorParameters<typeof Request>[1] = {}): Promise<Response> => {
  const req = typeof input === 'string' ? new Request(input, init) : input
  if (req.method === 'PATCH') return Promise.reject(new Error('wx.request 不支持 PATCH'))
  const header = Object.fromEntries(req.headers.entries())
  const cookie = cookieFor(req.url)
  if (cookie) header.cookie = cookie
  // 显式要了非 JSON 的（下载）才按字节收
  const accept = req.headers.get('Accept')
  const binary = accept !== null && !accept.includes('json')

  return new Promise((resolve, reject) => {
    if (req.signal?.aborted) return reject(new Error('aborted'))
    const task = Taro.request({
      url: req.url,
      method: req.method as 'GET',
      header,
      data: req.body as string | undefined,
      // 不是 'json' 就不解析：解析交给上层，雪花 ID 也不会先被转成数字
      dataType: 'text',
      responseType: binary ? 'arraybuffer' : 'text',
      timeout: 60_000,
    })
    const onAbort = () => task.abort()
    req.signal?.addEventListener('abort', onAbort)
    task.then(
      (res) => {
        req.signal?.removeEventListener('abort', onAbort)
        storeCookies(req.url, setCookiesOf(res))
        resolve(new Response(res.data as string | ArrayBuffer, { status: res.statusCode, headers: stringify(res.header) }))
      },
      (err) => {
        req.signal?.removeEventListener('abort', onAbort)
        reject(toError(err))
      },
    )
  })
}

const stringify = (h: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k, String(v)]))

/** 注入给 `createApiClient` 的传输层。`web-globals` 只实现了用得到的那部分，类型上对不齐，在这一处转换 */
export const transport: Pick<ApiClientConfig, 'fetch' | 'Request' | 'upload'> = {
  fetch: wxFetch as unknown as ApiClientConfig['fetch'],
  Request: Request as unknown as ApiClientConfig['Request'],
  upload: ({ method, url, headers, body, onProgress, signal }) =>
    new Promise((resolve, reject) => {
      if (!('filePath' in body)) return reject(new Error('小程序上传要传 { filePath, name }'))
      if (method !== 'POST') return reject(new Error('wx.uploadFile 只支持 POST'))
      const task = Taro.uploadFile({ url, header: headers, ...body })
      const onAbort = () => task.abort()
      signal?.addEventListener('abort', onAbort, { once: true })
      task.progress((e) => onProgress?.(e.totalBytesSent, e.totalBytesExpectedToSend))
      task.then(
        (res) => {
          signal?.removeEventListener('abort', onAbort)
          resolve({ status: res.statusCode, statusText: '', text: res.data })
        },
        (err) => {
          signal?.removeEventListener('abort', onAbort)
          reject(signal?.aborted ? new UploadAbortedError() : toError(err))
        },
      )
    }),
}
