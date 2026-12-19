/**
 * 微信小程序运行时里没有的那几个 web 全局量 —— **只补 `@admin/api` 和 openapi-fetch 真正用到的那部分**，
 * 不是通用 polyfill。由 `config/index.js` 的 `ProvidePlugin` 按名字注入，只在小程序构建里生效。
 *
 * 🔴 **`atob` 不能漏。** `@admin/api` 用它从 token 里取 `sub`，外面包着 `try/catch`：没有它时不报错，
 * 而是把每次 401 都当成「换了账号」，于是 token 一过期就再也续不上。
 */

type HeaderInit = Headers | Record<string, string> | [string, string][] | undefined

export class Headers {
  private map = new Map<string, string>()

  constructor(init?: HeaderInit) {
    if (!init) return
    const entries = init instanceof Headers || Array.isArray(init) ? init : Object.entries(init)
    for (const [k, v] of entries) this.append(k, v)
  }
  append(k: string, v: string) {
    const old = this.get(k)
    this.set(k, old === null ? v : `${old}, ${v}`)
  }
  set(k: string, v: string) {
    this.map.set(k.toLowerCase(), String(v))
  }
  get(k: string): string | null {
    return this.map.get(k.toLowerCase()) ?? null
  }
  has(k: string) {
    return this.map.has(k.toLowerCase())
  }
  delete(k: string) {
    this.map.delete(k.toLowerCase())
  }
  entries() {
    return this.map.entries()
  }
  [Symbol.iterator]() {
    return this.entries()
  }
}

export class Request {
  url: string
  method: string
  headers: Headers
  body: unknown
  signal: AbortSignal | undefined

  constructor(input: string, init: { method?: string; headers?: HeaderInit; body?: unknown; signal?: AbortSignal } = {}) {
    this.url = input
    this.method = (init.method ?? 'GET').toUpperCase()
    this.headers = new Headers(init.headers)
    this.body = init.body
    this.signal = init.signal
  }
}

export class Response {
  status: number
  statusText = ''
  headers: Headers

  constructor(
    private body: string | ArrayBuffer,
    init: { status: number; headers?: HeaderInit },
  ) {
    this.status = init.status
    this.headers = new Headers(init.headers)
  }
  get ok() {
    return this.status >= 200 && this.status < 300
  }
  async text(): Promise<string> {
    return typeof this.body === 'string' ? this.body : decodeUtf8(new Uint8Array(this.body))
  }
  async json(): Promise<unknown> {
    return JSON.parse(await this.text())
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    if (typeof this.body === 'string') throw new Error('这个响应是按文本收的，拿不到原始字节')
    return this.body
  }
}

/** 只为了让 `body instanceof FormData` 不抛 `ReferenceError`。小程序上传走 `wx.uploadFile` */
export class FormData {}

export class AbortController {
  private listeners = new Set<() => void>()
  signal = {
    aborted: false,
    addEventListener: (_type: string, fn: () => void) => void this.listeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => void this.listeners.delete(fn),
  }
  abort() {
    if (this.signal.aborted) return
    this.signal.aborted = true
    for (const fn of this.listeners) fn()
    this.listeners.clear()
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export function atob(input: string): string {
  const s = input.replace(/=+$/, '')
  if (/[^A-Za-z0-9+/]/.test(s) || s.length % 4 === 1) throw new Error('atob: 不是合法的 base64')
  let out = ''
  let bits = 0
  let buffer = 0
  for (const c of s) {
    buffer = ((buffer << 6) | B64.indexOf(c)) & 0xffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out += String.fromCharCode((buffer >> bits) & 0xff)
    }
  }
  return out
}

export function queueMicrotask(fn: () => void) {
  void Promise.resolve().then(fn)
}

/** 小程序没有 `TextDecoder`。只用来读「按二进制收、结果却是报错 JSON」的响应 */
function decodeUtf8(bytes: Uint8Array): string {
  let escaped = ''
  for (const b of bytes) escaped += `%${b.toString(16).padStart(2, '0')}`
  return decodeURIComponent(escaped)
}
