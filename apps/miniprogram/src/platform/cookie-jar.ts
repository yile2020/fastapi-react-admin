import Taro from '@tarojs/taro'

/**
 * 小程序没有 cookie jar，而后端的 refresh token 只走 httpOnly cookie —— 自己收、自己带。
 * 和桌面端主进程同一个做法（`apps/desktop/src/main/auth.ts`），后端不用改。
 *
 * 🔴 **只带给 `/api/v1/auth/` 下的接口**，和后端 `Set-Cookie` 里的 `Path` 一致：
 * 它是能换出 access token 的长效凭据，不该跟着每个请求走。
 */
const KEY = 'auth.cookies'
const PATH = '/api/v1/auth/'

type Jar = Record<string, string>

const read = (): Jar => (Taro.getStorageSync(KEY) as Jar | '') || {}

const inScope = (url: string) => url.replace(/^https?:\/\/[^/]+/, '').startsWith(PATH)

/** 该带的 `Cookie` 头；没有就是 null */
export function cookieFor(url: string): string | null {
  if (!inScope(url)) return null
  const pairs = Object.entries(read()).map(([k, v]) => `${k}=${v}`)
  return pairs.length ? pairs.join('; ') : null
}

/** 收下响应里的 `Set-Cookie`；`Max-Age=0` / 空值（登出）是删除 */
export function storeCookies(url: string, setCookies: string[]) {
  if (!inScope(url) || !setCookies.length) return
  const jar = read()
  for (const line of setCookies) {
    const [pair = '', ...attrs] = line.split(';')
    const eq = pair.indexOf('=')
    if (eq < 1) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
    const dead = !value || attrs.some((a) => /^\s*max-age=(0|-\d+)\s*$/i.test(a))
    if (dead) delete jar[name]
    else jar[name] = value
  }
  if (Object.keys(jar).length) Taro.setStorageSync(KEY, jar)
  else Taro.removeStorageSync(KEY)
}
