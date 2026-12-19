import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { components } from '@admin/api/schema'

import { api } from '@/lib/api'
import { useMe } from '@/lib/session'

type S = components['schemas']
export type Notification = S['GetNotificationDetail']
export type NoticeFeedItem = S['GetNoticeFeedItem']
export type FileDetail = S['GetFileDetail']

/** 值是 key，用的时候再 `t()` */
export const NOTIFICATION_CATEGORY: Record<number, string> = { 0: '系统', 1: '公告', 2: '任务', 3: '审批' }
export const NOTICE_LEVEL: Record<number, string | undefined> = { 1: '重要', 2: '紧急' }

export const keys = {
  notifications: ['notifications'],
  unread: ['notifications', 'unread'],
  feeds: ['notices', 'feed'],
  detail: (id: string) => ['notices', 'detail', id],
}

export const publishedAt = (n: { publish_time?: string | null; created_time: string }) => n.publish_time ?? n.created_time

/** 认公告靠 `source`（`notice:<id>`），不解析 `link`：那是给网页端的路由 */
export const noticeIdOf = (source: string | null | undefined) => /^notice:(\d+)$/.exec(source ?? '')?.[1] ?? null

/** 审批通知没有 `source`，单号在 `link` 里（后端 `runtime_service.detail_link`）。认不出来就只标已读 */
export const workflowIdOf = (link: string | null | undefined) => /^\/workflow\/inbox\?id=(\d+)$/.exec(link ?? '')?.[1] ?? null

export function useUnread() {
  const me = useMe()
  return useQuery({
    queryKey: keys.unread,
    queryFn: () => api.GET('/api/v1/sys/notifications/unread-count'),
    enabled: me !== null,
  })
}

export const useNoticeFeed = (size: number) =>
  useQuery({
    queryKey: [...keys.feeds, size],
    queryFn: () => api.GET('/api/v1/sys/notices/feed', { params: { query: { page: 1, size } } }),
  })

export const useNoticeBanner = () =>
  useQuery({ queryKey: [...keys.feeds, 'banner'], queryFn: () => api.GET('/api/v1/sys/notices/feed/banner') })

export const useNotice = (id: string) =>
  useQuery({
    queryKey: keys.detail(id),
    queryFn: () => api.GET('/api/v1/sys/notices/feed/{pk}', { params: { path: { pk: id } } }),
    enabled: id !== '',
  })

export const useNoticeFiles = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: ['notices', 'files', id],
    queryFn: () =>
      api.GET('/api/v1/sys/files/targets/{target_type}/{target_id}', {
        params: { path: { target_type: 'NOTICE', target_id: id } },
      }),
    enabled,
  })

/** 标已读之后，通知列表、红点、首页公告的圆点、公告详情都要跟着变 */
export function useMarkRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string | number) => api.PUT('/api/v1/sys/notifications/{pk}/read', { params: { path: { pk: id } } }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.notifications }),
        qc.invalidateQueries({ queryKey: ['notices'] }),
      ]),
  })
}
