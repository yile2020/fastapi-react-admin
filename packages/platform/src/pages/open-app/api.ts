import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'

import { api, type PageData } from '../../api-client/client'
import { saveFile } from '../../api-client/download'

/**
 * 能力开放应用：一个对接的外部系统只在这里登记一次（#515），可以分别开通两种接入：
 *
 * - **开放接口**：一对 AK/SK，签名调用勾选的开放接口（`/api/open/v1`），身份是应用自己
 * - **MCP**：一把令牌，调 MCP 网关（`/api/v1/mcp`），身份是应用代表某个用户（`mcp_act_as` 白名单）
 *
 * 🔴 **接口永远不下发 SK，也不下发密文** —— 只有 `secret_hint`（前几位，用来辨认）。
 * 明文只出现在新建 / 重置密钥那一次的响应里（`IssuedSecret`），关掉弹窗就再也拿不到。
 * MCP 令牌同理：只有 `mcp_token_hint`，明文只在开通 / 重新生成那一次（`IssuedToken`）。
 */
export type OpenApp = {
  id: string
  code: string
  name: string
  access_key: string
  secret_hint: string
  scopes: string[]
  /** null = 不限 */
  ip_whitelist: string[] | null
  rate_per_minute: number | null
  expire_time: string | null
  status: number
  /** 派生状态：过期由后端按失效时间算，前端不自己比时间 */
  state: 'enabled' | 'disabled' | 'expired'
  remark: string | null
  last_used_time: string | null
  created_time: string
  /** 开放接口开着没有。只开 MCP 的应用没有 SK（`secret_hint` 为空串）、`scopes` 为空 */
  open_api_enabled: boolean
  /** 开通过 MCP = `mcp_client_id` 非空；`mcp_enabled` 是开着还是停着 */
  mcp_enabled: boolean
  mcp_client_id: string | null
  mcp_token_hint: string | null
  /** 可代表的用户名；`*` = 任何普通用户 */
  mcp_act_as: string[] | null
  mcp_allow_superuser: boolean
  /** 允许发起写操作：仍不直接执行，每次都要被代表的人本人在网页确认 */
  mcp_allow_write: boolean
  /** 工具白名单；null = 不限（只能收窄） */
  mcp_tools: string[] | null
  mcp_last_used_time: string | null
}

export type OpenAppBody = {
  name: string
  open_api_enabled: boolean
  scopes: string[]
  ip_whitelist: string[] | null
  rate_per_minute: number | null
  expire_time: string | null
  status: number
  remark: string | null
}

/** `secret_key` 为 null：建的是只开 MCP 的应用，没发 SK */
export type IssuedSecret = { id: string; code: string; access_key: string; secret_key: string | null }

/** MCP 那一半的配置（限流 / 启停 / 失效时间 / 名称 / 备注是应用这一份） */
export type McpAccessBody = {
  act_as: string[]
  allow_superuser: boolean
  allow_write: boolean
  tools: string[] | null
  enabled: boolean
}

export type IssuedToken = { id: string; client_id: string; mcp_token: string }

export type OpenScope = { scope: string; label: string; method: string; path: string }

export const openAppKeys = {
  all: ['open-app'] as const,
  list: (qs: string) => [...openAppKeys.all, 'list', qs] as const,
  detail: (id: string) => [...openAppKeys.all, 'detail', id] as const,
  scopes: () => [...openAppKeys.all, 'scopes'] as const,
}

export function openAppsQuery(qs: string) {
  return queryOptions({
    queryKey: openAppKeys.list(qs),
    queryFn: () => api.GET<PageData<OpenApp>>(`/api/v1/open-apps?${qs}`),
    placeholderData: (prev) => prev,
  })
}

/** 给调用日志页的「应用」下拉用：应用天然只有几十个，一次取够 */
export function allOpenAppsQuery() {
  return queryOptions({
    queryKey: openAppKeys.list('all'),
    queryFn: () => api.GET<PageData<OpenApp>>('/api/v1/open-apps?page=1&size=200'),
  })
}

export function openAppQuery(id: string | null) {
  return queryOptions({
    queryKey: openAppKeys.detail(id ?? ''),
    queryFn: () => api.GET<OpenApp>(`/api/v1/open-apps/${id}`),
    enabled: id !== null,
    retry: false,
  })
}

export function openScopesQuery() {
  return queryOptions({
    queryKey: openAppKeys.scopes(),
    queryFn: () => api.GET<OpenScope[]>('/api/v1/open-apps/scopes'),
    staleTime: Infinity,
  })
}

export function useCreateOpenApp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: OpenAppBody & { code: string }) => api.POST<IssuedSecret>('/api/v1/open-apps', { body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useUpdateOpenApp() {
  const qc = useQueryClient()
  return useMutation({
    // 这次保存开通了开放接口、而应用原来没有 SK（只接 MCP）时，回的是新发的 SK（只这一次）；否则 null
    mutationFn: ({ id, body }: { id: string; body: OpenAppBody }) =>
      api.PUT<IssuedSecret | null>(`/api/v1/open-apps/${id}`, { body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useResetOpenAppSecret() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.POST<IssuedSecret>(`/api/v1/open-apps/${id}/secret`),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useDeleteOpenApp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.DELETE(`/api/v1/open-apps/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useEnableOpenAppMcp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: McpAccessBody & { client_id: string | null } }) =>
      api.POST<IssuedToken>(`/api/v1/open-apps/${id}/mcp`, { body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useUpdateOpenAppMcp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: McpAccessBody }) => api.PUT(`/api/v1/open-apps/${id}/mcp`, { body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useRotateOpenAppMcpToken() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.POST<IssuedToken>(`/api/v1/open-apps/${id}/mcp/token`),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

export function useRevokeOpenAppMcp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.DELETE(`/api/v1/open-apps/${id}/mcp`),
    onSuccess: () => qc.invalidateQueries({ queryKey: openAppKeys.all }),
  })
}

/** 导出只含开放接口的 OpenAPI 文档。地址要 Authorization 头，不能做成 `<a href>`（存下来的会是 401 的 JSON） */
export async function downloadOpenApiDoc(): Promise<void> {
  const doc = await api.GET<unknown>('/api/v1/open-apps/openapi.json')
  saveFile(JSON.stringify(doc, null, 2), 'open-api.json', 'application/json')
}

/** 「每行一个 / 逗号分隔」的文本框 ↔ 字符串数组 */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[\n,，]/).map((s) => s.trim()).filter(Boolean))]
}
