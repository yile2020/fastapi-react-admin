import { focusManager, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { ApiError, createIdempotentSender, createTodoRun, nextDirectoryId, type BusinessAction, type CustomRequest, sendWorkflowAction, type FormData, type FormField, type ProgressDetail } from '@admin/api'

import { api } from '@/lib/api'
import { nextPageParam } from '@/lib/paging'

/**
 * 审批：收件箱 · 详情 · 办理。发起在 `lib/workflow-start.ts`。
 * 后端这几个接口返回的是裸 `ResponseModel`，生成的类型里 `data` 是 `unknown`，
 * 所以响应类型照 `apps/mobile/src/lib/workflow.ts` 抄用得到的那部分，在取数这一层断言一次。
 */
export type InstanceStatus = 'running' | 'approved' | 'rejected' | 'withdrawn' | 'terminated'
export type InboxTab = 'todo' | 'done' | 'initiated' | 'cc'
export type Action =
  | 'approve' | 'reject' | 'withdraw' | 'transfer' | 'cc' | 'remind' | 'terminate' | 'send_back' | 'reassign' | 'take_back' | 'add_sign'

export type InstanceRow = {
  id: string
  title: string
  summary: string | null
  definition_name: string | null
  status: InstanceStatus
  initiator_id: string
  initiator_name: string | null
  created_time: string
  finished_time: string | null
  task_id?: string
  node_name?: string
  arrived_time?: string
  handled_time?: string | null
  cc_id?: string
  read_time?: string | null
  cc_time?: string
  urgent?: boolean
}

export type Capability = { action: Action; enabled: boolean; reason: string | null }

export type InstanceDetail = Omit<ProgressDetail, 'tasks'> & {
  instance: InstanceRow & { seq: number; definition_code: string }
  form_schema: { fields: FormField[] }
  form_data: FormData
  field_perms: Record<string, string>
  model: { root: { id: string } }
  tasks: (ProgressDetail['tasks'][number] & { assignee_id: string })[]
  ccs: { user_id: string; user_name: string | null; read_time: string | null }[]
  capabilities: Capability[]
  business_actions?: BusinessAction[]
  business_status?: string | null
  my_task_id: string | null
  files: Record<string, { name: string }>
  send_back_targets: { node_id: string; name: string }[]
  /** 被退回后重新提交时要（重新）选人的节点 */
  select_nodes?: { id: string; name: string; selected: string[] }[]
}

type PageData<T> = { items: T[]; total: number; page: number; size: number; total_pages: number }

export const ALL = ['workflow']

/** 路径写成字面量，类型推断要求每个都写全 */
const fetchInbox = (tab: InboxTab, page: number, keyword: string) => {
  const params = { query: { page, size: 20, keyword: keyword || undefined } }
  switch (tab) {
    case 'todo':
      return api.GET('/api/v1/sys/workflow/inbox/todo', { params })
    case 'done':
      return api.GET('/api/v1/sys/workflow/inbox/done', { params })
    case 'initiated':
      return api.GET('/api/v1/sys/workflow/inbox/initiated', { params })
    case 'cc':
      return api.GET('/api/v1/sys/workflow/inbox/cc', { params })
  }
}

export const todoRun = createTodoRun(
  async (keyword, page) => (await fetchInbox('todo', page, keyword)) as PageData<InstanceRow>,
  async id => {
    const d = (await api.GET('/api/v1/sys/workflow/instances/{pk}', { params: { path: { pk: id } } })) as InstanceDetail
    return d.my_task_id
  },
)

/** 审批是插件。不带单号的接口回 404 = 服务端没装，入口整块不出；带单号的 404 是这张单看不到，照旧算错误 */
export const isWorkflowMissing = (err: unknown) => err instanceof ApiError && err.httpStatus === 404

export const useInbox = (tab: InboxTab, keyword = '') =>
  useInfiniteQuery({
    queryKey: [...ALL, 'inbox', tab, keyword],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => (await fetchInbox(tab, pageParam, keyword)) as PageData<InstanceRow>,
    getNextPageParam: nextPageParam,
  })

export const useWorkflowCounts = () =>
  useQuery({
    queryKey: [...ALL, 'counts'],
    queryFn: async () => (await api.GET('/api/v1/sys/workflow/inbox/counts')) as { todo: number; cc_unread: number },
  })

const focused = () => focusManager.isFocused()

/** 详情页每次可见都重验。按页面和账号隔离，离开时只取消这一页的请求，防止重进时沿用旧答复。 */
export function useInstance(id: string, enabled = true, viewer?: string) {
  const page = useId()
  const client = useQueryClient()
  const foreground = useSyncExternalStore(focusManager.subscribe, focused)
  const active = !!id && enabled && (viewer === undefined || (!!viewer && foreground))
  const queryKey = useMemo(() => {
    const detail = [...ALL, 'detail', id]
    return viewer === undefined ? detail : [...detail, viewer, page]
  }, [id, page, viewer])
  useLayoutEffect(() => {
    if (viewer !== undefined && !active) {
      void client.cancelQueries({ queryKey, exact: true })
      void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' })
    }
  }, [active, client, queryKey, viewer])
  return useQuery({
    queryKey,
    enabled: active,
    // 离开时才过期，避免列表刚显示时把将要卸载的详情也顺带刷新。
    ...(viewer !== undefined && { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false }),
    queryFn: async ({ signal }) =>
      (await api.GET('/api/v1/sys/workflow/instances/{pk}', { params: { path: { pk: id } }, signal })) as InstanceDetail,
  })
}

export type DirectoryUser = { id: string; nickname: string; username: string; dept_name: string | null }

/** 选人走审批自己的通讯录，不是 `/sys/users`（那个要管理权限） */
export const useDirectory = (keyword: string) =>
  useInfiniteQuery({
    queryKey: [...ALL, 'directory', keyword],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await api.GET('/api/v1/sys/workflow/directory/users', {
        params: { query: { keyword: keyword.trim() || undefined, after_id: pageParam } },
      })) as DirectoryUser[],
    getNextPageParam: nextDirectoryId,
  })

/** 表单里的人员字段存的是 ID，回查名字 */
export const useUsersByIds = (ids: string[]) => {
  const key = [...ids].sort().join(',')
  return useQuery({
    queryKey: ['directory-ids', key],
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () =>
      (await api.GET('/api/v1/sys/workflow/directory/users', { params: { query: { ids: key } } })) as DirectoryUser[],
  })
}

export type Dept = { id: string; name: string; parent_id: string | null }

export const useDepts = (enabled: boolean) =>
  useQuery({
    queryKey: ['directory-depts'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => (await api.GET('/api/v1/sys/workflow/directory/depts')) as Dept[],
  })

export const useFiles = (ids: string[]) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: ['files', id],
      queryFn: () => api.GET('/api/v1/sys/files/{pk}', { params: { path: { pk: id } } }),
      staleTime: 5 * 60_000,
    })),
  })

export type ActBody = {
  action: Action
  opinion?: string
  target_user_ids?: string[]
  target_node_id?: string
  task_id?: string
  sign_mode?: 'before' | 'after'
  resume?: boolean
  /** 办理人改过的字段（只带改了的） */
  form?: FormData
  /** 被退回后重新提交：重选的审批人 */
  selected?: Record<string, string[]>
}

/** 幂等键，后端要 8–64 位。小程序没有 `crypto.randomUUID` */
export const newKey = () => `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`

export type ActionContext = {
  me: string | null
  refresh: () => Promise<InstanceDetail>
  deny: (error: ApiError) => void
}

export function useAct(d: InstanceDetail, context: ActionContext) {
  const qc = useQueryClient()
  const [send] = useState(() => createIdempotentSender(newKey))
  return useMutation({
    mutationFn: (body: ActBody | CustomRequest) =>
      sendWorkflowAction(send, body, d.my_task_id, context, payload =>
        api.POST('/api/v1/sys/workflow/instances/{pk}/actions', {
          params: { path: { pk: d.instance.id } },
          body: payload,
        }),
      ),
    // 失败时发送器已单独重验本页，不能再拿旧闭包的详情判定结果。
    // 改派或失权后，返回时仍挂载的列表和角标也要更新。详情只由发送器重取一次。
    onError: () => {
      void qc.invalidateQueries({ queryKey: [...ALL, 'inbox'] })
      void qc.invalidateQueries({ queryKey: [...ALL, 'counts'] })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ALL }),
  })
}

/** 打开即已读：办理人记「看过了」，抄送人的角标跟着减 */
export function useMarkInstanceRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: string; kind: 'task' | 'cc' }) => {
      const init = { params: { path: { pk: v.id } } }
      if (v.kind === 'task') await api.PUT('/api/v1/sys/workflow/instances/{pk}/read', init)
      else await api.PUT('/api/v1/sys/workflow/instances/{pk}/cc-read', init)
    },
    // 只动列表和角标。连详情一起作废的话，每打开一张单都要把刚拿到的详情再拉一遍
    onSuccess: () =>
      Promise.all([qc.invalidateQueries({ queryKey: [...ALL, 'inbox'] }), qc.invalidateQueries({ queryKey: [...ALL, 'counts'] })]),
  })
}

/* 下面几张表的值都是 key，用的时候再 `t()`；文案和网页端、移动端同一批 */

export const ACTION_TEXT: Record<Action, string> = {
  approve: '同意', reject: '驳回', withdraw: '撤回', transfer: '转交', cc: '抄送', remind: '催办',
  terminate: '终止', send_back: '退回', reassign: '改办理人', take_back: '拿回', add_sign: '加签',
}

export const DONE_TEXT: Record<Action, string> = {
  approve: '已同意', reject: '已驳回', withdraw: '已撤回', transfer: '已转交', cc: '已抄送', remind: '已催办',
  terminate: '已终止', send_back: '已退回', reassign: '已改办理人', take_back: '已拿回', add_sign: '已加签',
}
