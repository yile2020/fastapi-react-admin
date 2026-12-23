import { useSyncExternalStore } from 'react'

import { confirmsLogout, isSessionEndReason, type SessionEndReason } from '@admin/api'
import type { components } from '@admin/api/schema'
import { setDisplayTimeZone } from '@admin/i18n'

import { api, errorText, setToken } from '@/lib/api'
import { queryClient } from '@/lib/query'

export type CurrentUser = components['schemas']['GetCurrentUserInfoWithRelationDetail']

type Session =
  | { status: 'loading' }
  /** 启动时没问上（断网 / 5xx）。不能当成「没登录」，那样输对密码还是失败，屏上没有线索（硬纪律 9） */
  | { status: 'error'; message: string }
  | { status: 'anonymous'; endReason: SessionEndReason | null }
  | { status: 'authed'; user: CurrentUser }

/** 每个页面都是独立的一棵 React 树，Context 传不过去，所以会话放模块里 */
let session: Session = { status: 'loading' }
const listeners = new Set<() => void>()

const set = (next: Session) => {
  session = next
  for (const fn of listeners) fn()
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export const useSession = () => useSyncExternalStore(subscribe, () => session, () => session)

/** 只在登录后的页面里用（外面有 `Screen` 挡着）；登出那一瞬间页面还没卸载，所以可能是 null */
export const useMe = (): CurrentUser | null => {
  const s = useSession()
  return s.status === 'authed' ? s.user : null
}

const end = (endReason: SessionEndReason | null) => {
  // 🔴 换人登录时不能看到上一个人的缓存（公告、待办都是按人发的）
  queryClient.clear()
  setDisplayTimeZone(null)
  set({ status: 'anonymous', endReason })
}

/** 重新拉「我是谁」：登录后、改完资料后 */
export const reloadMe = async () => {
  const user = await api.GET('/api/v1/sys/users/me')
  setDisplayTimeZone(user.timezone)
  set({ status: 'authed', user })
}

/** 冷启动：手里没有 token，先拿 refresh cookie 静默恢复 */
export const boot = async () => {
  set({ status: 'loading' })
  const outcome = await api.restoreSession()
  if (outcome.kind === 'transient') return set({ status: 'error', message: outcome.error.message })
  if (outcome.kind === 'ended') return end(isSessionEndReason(outcome.end.reason) ? outcome.end.reason : null)
  try {
    await reloadMe()
  } catch (err) {
    set({ status: 'error', message: errorText(err) })
  }
}

export const startSession = () => {
  api.setSessionExpiredHandler((e) => end(isSessionEndReason(e.reason) ? e.reason : null))
  void boot()
}

export const finishLogin = async (accessToken: string) => {
  setToken(accessToken)
  await reloadMe()
}

/** 服务端确认了才清本地：没确认就清，refresh cookie 还活着，下次打开会被静默登回去（#319） */
export const logout = async () => {
  try {
    await api.POST('/api/v1/auth/logout')
  } catch (err) {
    if (!confirmsLogout(err)) throw err
  }
  setToken(null)
  end(null)
}

/** 会话已经被服务端作废（改密码之后）：只清本地 */
export const dropSession = () => {
  setToken(null)
  end(null)
}
