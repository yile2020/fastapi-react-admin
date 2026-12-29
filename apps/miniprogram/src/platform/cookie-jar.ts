import Taro from '@tarojs/taro'

/**
 * 小程序没有 cookie jar，自己收发后端的 HttpOnly cookie，只用于认证接口。
 * 后端下发新凭证时还会清理根路径的同名旧凭证，写入和删除都要同时匹配名称与路径。
 */
const KEY = 'auth.cookies'
const AUTH_PATH = '/api/v1/auth'

type Cookie = { name: string; value: string; path: string; expiresAt?: number }

function read(): Cookie[] {
  const stored: unknown = Taro.getStorageSync(KEY)
  if (!stored || typeof stored !== 'object') return []
  if (Array.isArray(stored)) {
    return stored.filter((c) =>
      typeof c?.name === 'string' && typeof c.value === 'string' && c.value &&
      typeof c.path === 'string' && c.path.startsWith('/') &&
      (c.expiresAt === undefined || c.expiresAt > Date.now()),
    )
  }
  // 旧版只存名称和值，按认证路径沿用，下次轮换时写回新格式。
  return Object.entries(stored).flatMap(([name, value]) =>
    typeof value === 'string' && value ? [{ name, value, path: AUTH_PATH }] : [],
  )
}

// 微信没有 URL 全局量。路径不含查询串和片段，匹配要卡在 / 边界（RFC 6265 §5.1.4）。
const pathOf = (url: string) => url.split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/]+/i, '')
const matches = (request: string, path: string) =>
  request === path || request.startsWith(path.endsWith('/') ? path : `${path}/`)

export function cookieFor(url: string): string | null {
  const request = pathOf(url)
  if (!matches(request, AUTH_PATH)) return null
  const pairs = read()
    .filter((c) => matches(request, c.path))
    .sort((a, b) => b.path.length - a.path.length)
    .map((c) => `${c.name}=${c.value}`)
  return pairs.length ? pairs.join('; ') : null
}

export function storeCookies(url: string, setCookies: string[]) {
  const request = pathOf(url)
  if (!matches(request, AUTH_PATH) || !setCookies.length) return
  const defaultPath = request.slice(0, request.lastIndexOf('/')) || '/'
  let jar = read()
  for (const line of setCookies) {
    const [pair, ...attrs] = line.split(';')
    const eq = pair.indexOf('=')
    if (eq < 1) continue
    const name = pair.slice(0, eq).trim()
    if (!name) continue
    const value = pair.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
    let path = defaultPath
    let maxAge: number | undefined
    let expiresAt: number | undefined
    for (const attr of attrs) {
      const i = attr.indexOf('=')
      if (i < 0) continue
      const key = attr.slice(0, i).trim().toLowerCase()
      const val = attr.slice(i + 1).trim()
      if (key === 'path') path = val.startsWith('/') ? val : defaultPath
      if (key === 'max-age' && /^-?\d+$/.test(val)) maxAge = Number(val)
      if (key === 'expires') {
        const date = Date.parse(val)
        if (Number.isFinite(date)) expiresAt = date
      }
    }
    if (maxAge !== undefined) expiresAt = Date.now() + maxAge * 1000
    jar = jar.filter((c) => c.name !== name || c.path !== path)
    if (value && (expiresAt === undefined || expiresAt > Date.now())) jar.push({ name, value, path, expiresAt })
  }
  if (jar.length) Taro.setStorageSync(KEY, jar)
  else Taro.removeStorageSync(KEY)
}
