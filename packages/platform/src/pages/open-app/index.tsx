import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { createColumnHelper, useTable } from '@tanstack/react-table'
import {
  IconFileDescription,
  IconHistory,
  IconListDetails,
  IconLoader2,
  IconPencil,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconWebhook,
} from '@tabler/icons-react'

import { formatDateTime } from '@admin/i18n'
import { Alert } from '@admin/ui/components/alert'
import { Badge } from '@admin/ui/components/badge'
import { Button } from '@admin/ui/components/button'
import { CopyButton } from '@admin/ui/components/copy-button'
import { ACTIONS_COLUMN_ID, DataTable, DataTableColumnVisibility } from '@admin/ui/components/data-table'
import { QueryBar, countActive, type FilterField } from '@admin/ui/components/query-bar'

import { RowActions, TimeCell } from '../_shared/cells'
import { DataChangeSheet } from '../_shared/data-change/history-sheet'
import { Can } from '../../auth/can'
import { usePerm } from '../../auth/use-perm'
import { ConfirmDialog } from '../../shell/confirm-dialog'
import { PageHeader } from '../../shell/page-header'
import { RefreshButton, ResetButton } from '../_shared/filters'
import { listState, usePageRecovery } from '../_shared/list-query'
import { logFeatures as features } from '../_shared/log-features'
import { DEFAULT_PAGE_SIZE } from '../_shared/pagination'
import { StatusPill, type Tone } from '../_shared/status'
import { useUrlColumnVisibility } from '../_shared/use-column-visibility'
import { useUrlColumnOrder } from '../_shared/use-column-order'
import { useQuerySearch } from '../_shared/use-query-search'
import {
  downloadOpenApiDoc,
  openAppKeys,
  openAppsQuery,
  useDeleteOpenApp,
  useResetOpenAppSecret,
  useRevokeOpenAppMcp,
  useRotateOpenAppMcpToken,
  type IssuedSecret,
  type IssuedToken,
  type OpenApp,
} from './api'
import { OpenAppFormSheet } from './form'
import { McpAccessSheet } from './mcp-sheet'
import { TokenDialog } from './mcp-token-dialog'
import { SecretDialog } from './secret-dialog'
import { WebhookSheet, type WebhookTab, type WebhookView } from './webhook-sheet'
import { ListBody, PageShell } from '../_shared/page-shell'

const col = createColumnHelper<typeof features, OpenApp>()

/** 「已过期」不是库里的状态（库里只有启用 / 停用），后端按失效时间算 —— 筛选值 2 也由后端解释 */
const FIELDS: FilterField[] = [
  {
    key: 'name',
    label: '应用',
    type: 'text',
    group: '应用',
    defaultVisible: true,
    placeholder: '名称或编码',
  },
  {
    key: 'status',
    label: '状态',
    type: 'select',
    group: '应用',
    defaultVisible: true,
    options: [
      { value: 1, label: '正常' },
      { value: 0, label: '停用' },
      { value: 2, label: '已过期' },
    ],
  },
]

const STATE_META: Record<OpenApp['state'], { label: string; tone: Tone }> = {
  enabled: { label: '正常', tone: 'success' },
  disabled: { label: '停用', tone: 'muted' },
  expired: { label: '已过期', tone: 'warning' },
}

const COLUMN_LABELS = {
  name: '应用',
  access: '接入方式',
  access_key: 'Access Key',
  scopes: '授权接口',
  rate_per_minute: '限流',
  state: '状态',
  expire_time: '失效时间',
  last_used_time: '最近调用',
}

export type OpenAppSearch = {
  page?: number
  size?: number
  /** 以下由 QueryBar 管，键 = FIELDS 里的 key */
  name?: string
  status?: number
  f?: string
  hide?: string
  /** 可移动列的顺序（和默认一样时不写），逗号分隔 */
  cols?: string
  /** Webhook 抽屉（#167）：打开的是哪个应用、哪个页签、投递记录的筛选 / 页码 / 打开的那一条 */
  webhook?: string
  wtab?: WebhookTab
  wstatus?: string
  whook?: string
  wpage?: number
  wdel?: string
}

function webhookView(s: OpenAppSearch): WebhookView {
  return { tab: s.wtab, deliveries: { status: s.wstatus, hook: s.whook, page: s.wpage, open: s.wdel } }
}

const WEBHOOK_KEYS = ['webhook', 'wtab', 'wstatus', 'whook', 'wpage', 'wdel'] as const

function withoutWebhook(s: OpenAppSearch): OpenAppSearch {
  const next = { ...s }
  for (const k of WEBHOOK_KEYS) delete next[k]
  return next
}

function buildQuery(params: Record<string, unknown>, page: number, size: number): string {
  const q = new URLSearchParams({ page: String(page), size: String(size) })
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  }
  return q.toString()
}

export function OpenAppPage({
  search = {},
  onSearchChange,
}: {
  search?: OpenAppSearch
  onSearchChange?: (n: OpenAppSearch) => void
}) {
  const { t } = useTranslation()
  const page = search.page ?? 1
  const size = search.size ?? DEFAULT_PAGE_SIZE
  const patch = React.useCallback(
    (n: Partial<OpenAppSearch>) => onSearchChange?.({ ...search, ...n }),
    [onSearchChange, search]
  )
  const q = useQuerySearch({
    fields: FIELDS,
    search,
    onSearchChange,
    refreshKey: openAppKeys.all,
    keep: ['hide', 'cols', ...WEBHOOK_KEYS],
  })
  const openWebhooks = React.useCallback(
    (appId: string) => onSearchChange?.({ ...withoutWebhook(search), webhook: appId }),
    [onSearchChange, search]
  )

  const listQuery = useQuery(openAppsQuery(buildQuery(q.params, page, size)))
  const { data, isFetching } = listQuery
  const list = listState(listQuery)
  usePageRecovery(listQuery, { page, size, onPageChange: (page) => patch({ page: page === 1 ? undefined : page }) })
  const rows = data?.items ?? []

  const reset = useResetOpenAppSecret()
  const del = useDeleteOpenApp()
  const rotateMcp = useRotateOpenAppMcpToken()
  const revokeMcp = useRevokeOpenAppMcp()
  const { can } = usePerm()
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<OpenApp | null>(null)
  const [issued, setIssued] = React.useState<IssuedSecret | null>(null)
  const [pendingReset, setPendingReset] = React.useState<OpenApp | null>(null)
  const [pendingDelete, setPendingDelete] = React.useState<OpenApp | null>(null)
  const [historyOf, setHistoryOf] = React.useState<OpenApp | null>(null)
  const [mcpOf, setMcpOf] = React.useState<OpenApp | null>(null)
  const [issuedToken, setIssuedToken] = React.useState<IssuedToken | null>(null)
  const [pendingRotateMcp, setPendingRotateMcp] = React.useState<OpenApp | null>(null)
  const [pendingRevokeMcp, setPendingRevokeMcp] = React.useState<OpenApp | null>(null)
  const [actionError, setActionError] = React.useState<string | null>(null)
  const [exporting, setExporting] = React.useState(false)

  const [columnVisibility, setColumnVisibility] = useUrlColumnVisibility(
    search.hide,
    React.useCallback((hide) => onSearchChange?.({ ...search, hide }), [onSearchChange, search])
  )

  function openSheet(target: OpenApp | null) {
    setEditing(target)
    setSheetOpen(true)
  }

  async function exportDoc() {
    if (exporting) return
    setExporting(true)
    setActionError(null)
    try {
      await downloadOpenApiDoc()
    } catch (e) {
      // 硬纪律 9：失败要看得见，不能和「点了没反应」长得一样
      setActionError(e instanceof Error ? e.message : t('导出失败'))
    } finally {
      setExporting(false)
    }
  }

  const columns = React.useMemo(
    () => [
      col.accessor('name', {
        header: t('应用'),
        cell: ({ row }) => (
          <div className="flex flex-col">
            <span className="text-sm font-medium leading-tight">{row.original.name}</span>
            <span className="font-mono text-xs leading-tight text-muted-foreground">{row.original.code}</span>
          </div>
        ),
      }),
      col.display({
        id: 'access',
        header: t('接入方式'),
        cell: ({ row }) => {
          const a = row.original
          return (
            <div className="flex flex-wrap gap-1" data-testid={`open-app-access-${a.code}`}>
              {a.open_api_enabled ? <Badge variant="outline">{t('开放接口')}</Badge> : null}
              {a.mcp_client_id ? (
                <Badge variant="outline" className={a.mcp_enabled ? undefined : 'text-muted-foreground line-through'}>
                  MCP <span className="font-mono">{a.mcp_client_id}</span>
                </Badge>
              ) : null}
              {!a.open_api_enabled && !a.mcp_client_id ? (
                <span className="text-xs text-muted-foreground">{t('都没开通')}</span>
              ) : null}
            </div>
          )
        },
      }),
      col.accessor('access_key', {
        header: 'Access Key',
        cell: ({ getValue }) => (
          <span className="flex items-center gap-1">
            <code className="font-mono text-xs" title={getValue()}>
              {getValue().slice(0, 13)}…{getValue().slice(-4)}
            </code>
            <CopyButton text={getValue()} label={t('复制 Access Key')} className="size-6" />
          </span>
        ),
      }),
      col.accessor('scopes', {
        header: t('授权接口'),
        cell: ({ row, getValue }) =>
          !row.original.open_api_enabled ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
          <div className="flex flex-wrap gap-1">
            {getValue().map((s) => (
              <Badge key={s} variant="outline" className="font-mono font-normal">
                {s}
              </Badge>
            ))}
          </div>
        ),
      }),
      col.accessor('rate_per_minute', {
        header: t('限流'),
        cell: ({ getValue }) => (
          <span className="text-sm text-muted-foreground">
            {getValue() ? t('每分钟 {{n}} 次', { n: getValue() }) : t('全局默认')}
          </span>
        ),
      }),
      col.accessor('state', {
        header: t('状态'),
        cell: ({ getValue }) => {
          const meta = STATE_META[getValue()]
          return <StatusPill tone={meta.tone}>{t(meta.label)}</StatusPill>
        },
      }),
      col.accessor('expire_time', {
        header: t('失效时间'),
        cell: ({ getValue }) =>
          getValue() ? <TimeCell value={getValue()} /> : <span className="text-xs text-muted-foreground">{t('永不过期')}</span>,
      }),
      col.accessor('last_used_time', {
        header: t('最近调用'),
        cell: ({ row, getValue }) => {
          // 「从未调用」不是链接：调研时它也染成了链接蓝（#210）
          if (!getValue()) return <span className="text-xs text-muted-foreground">{t('从未调用')}</span>
          return (
            <Can perm="open:log:list" fallback={<TimeCell value={getValue()} />}>
              {/* 🔴 用 `<Link>` 不用 `useNavigate()`：页面组件要 router-独立（硬纪律 1） */}
              <Link
                to="/open/log"
                search={{ app: row.original.id }}
                className="font-mono text-xs whitespace-nowrap tabular-nums text-primary underline-offset-2 hover:underline"
                data-testid={`open-app-last-used-${row.original.code}`}
              >
                {formatDateTime(getValue())}
              </Link>
            </Can>
          )
        },
      }),
      col.display({
        id: ACTIONS_COLUMN_ID,
        header: () => <span className="sr-only">{t('操作')}</span>,
        cell: ({ row }) => {
          const a = row.original
          const hasMcp = a.mcp_client_id !== null
          // 只接 MCP、从没发过 SK 的应用，管 MCP 的人也能改 / 删（后端 `app_service._never_had_open_api` 同一条）
          const mcpOnly = !a.open_api_enabled && !a.secret_hint
          return (
            <RowActions
              label={a.name}
              testId={`row-actions-${a.code}`}
              items={[
                {
                  key: 'edit', label: t('编辑'), icon: IconPencil, testId: `edit-${a.code}`, onClick: () => openSheet(a),
                  hidden: !(can('open:app:edit') || (mcpOnly && can('mcp:client:edit'))),
                },
                {
                  key: 'mcp', label: hasMcp ? t('MCP 设置') : t('开通 MCP'), icon: IconPlugConnected,
                  perm: hasMcp ? 'mcp:client:edit' : 'mcp:client:add', testId: `mcp-${a.code}`, onClick: () => setMcpOf(a),
                },
                {
                  key: 'mcp-token', label: t('重新生成 MCP 令牌'), icon: IconRefresh, perm: 'mcp:client:edit',
                  hidden: !hasMcp, testId: `mcp-token-${a.code}`, onClick: () => setPendingRotateMcp(a),
                },
                {
                  key: 'webhooks', label: 'Webhook', icon: IconWebhook, perm: 'open:webhook:list',
                  testId: `webhooks-${a.code}`, onClick: () => openWebhooks(a.id),
                },
                {
                  key: 'logs', label: t('调用日志'), icon: IconListDetails, perm: 'open:log:list', testId: `logs-${a.code}`,
                  // 🔴 用 `<Link>` 不用 `useNavigate()`：页面组件要 router-独立（硬纪律 1）
                  render: <Link to="/open/log" search={{ app: a.id }} />,
                },
                {
                  key: 'history', label: t('变更记录'), icon: IconHistory, perm: 'log:change:list',
                  testId: `history-${a.code}`, onClick: () => setHistoryOf(a),
                },
                {
                  key: 'reset', label: t('重置密钥'), icon: IconRefresh, perm: 'open:app:reset',
                  hidden: !a.open_api_enabled, testId: `reset-${a.code}`, onClick: () => setPendingReset(a),
                },
                {
                  key: 'mcp-revoke', label: t('撤销 MCP'), icon: IconTrash, perm: 'mcp:client:del', danger: true,
                  hidden: !hasMcp, testId: `mcp-revoke-${a.code}`, onClick: () => setPendingRevokeMcp(a),
                },
                {
                  key: 'del', label: t('删除'), icon: IconTrash, danger: true,
                  hidden: !(can('open:app:del') || (mcpOnly && can('mcp:client:del'))),
                  testId: `delete-${a.code}`, onClick: () => setPendingDelete(a),
                },
              ]}
            />
          )
        },
      }),
    ],
    [t, openWebhooks, can]
  )

  // 列顺序进 URL（同列显隐）—— 走 onSearchChange 而不是 patch：换列序不该清勾选、也不该跳回第一页
  const [columnOrder, setColumnOrder] = useUrlColumnOrder(
    search.cols,
    React.useCallback((cols) => onSearchChange?.({ ...search, cols }), [onSearchChange, search]),
    columns
  )

  const table = useTable({
    features,
    data: rows,
    columns: columns as never,
    state: { columnVisibility, columnOrder },
    getRowId: (r: OpenApp) => r.id,
    manualPagination: true,
    rowCount: data?.total ?? 0,
    enableRowSelection: false,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
  })

  const hasFilter = countActive(q.applied, FIELDS) > 0

  return (
    <PageShell fill="always">
      <PageHeader title={t('应用管理')} description={t('一个对接的外部系统只登记一次：开放接口用 AK/SK 签名调用，MCP 用令牌代表用户调工具，两种分别开通、分别启停。密钥和令牌的明文只显示一次。')} />

      <ListBody>
        <QueryBar
          fields={FIELDS}
          value={q.value}
          onChange={q.setValue}
          onSearch={q.submit}
          onReset={q.reset}
          applied={q.applied}
          loading={isFetching}
          actions={
            <>
              {/* 只接 MCP 的应用，管 MCP 的人也能建（不发 SK）；开放接口要 open:app:add，后端判 */}
              <Can perm={['open:app:add', 'mcp:client:add']} any>
                <Button size="sm" onClick={() => openSheet(null)} data-testid="open-app-add">
                  <IconPlus className="size-4" />
                  {t('新增应用')}
                </Button>
              </Can>
              <Button
                size="sm"
                variant="outline"
                onClick={exportDoc}
                aria-busy={exporting}
                data-testid="open-app-doc"
              >
                {exporting ? <IconLoader2 className="size-4 animate-spin" /> : <IconFileDescription className="size-4" />}
                {t('开放接口文档')}
              </Button>
              <Can perm="open:log:list">
                <Button
                  size="sm"
                  variant="outline"
                  render={<Link to="/open/log" search={{}} />}
                  // render 成 <a> 时要声明，否则 Base UI 在控制台报「expected a native <button>」
                  nativeButton={false}
                  data-testid="open-app-logs"
                >
                  <IconHistory className="size-4" />
                  {t('调用日志')}
                </Button>
              </Can>
              <RefreshButton busy={isFetching} onClick={list.onRetry} />
              <DataTableColumnVisibility table={table} columnLabels={COLUMN_LABELS} />
            </>
          }
          viewsStorageKey="qb:open-app"
        />

        {actionError && (
          <Alert tone="danger" data-testid="open-app-action-error">
            {actionError}
          </Alert>
        )}

        <div
          data-testid="open-app-table"
          className="content-scroll:flex content-scroll:min-h-0 content-scroll:flex-1 content-scroll:flex-col"
        >
          <DataTable
            table={table}
            showColumnVisibility={false}
            rows={table.getRowModel().rows}
            columnCount={columns.length}
            emptyMessage={hasFilter ? t('没有匹配的应用') : t('还没有应用。点「新增应用」给对接的系统发一对密钥')}
            emptyAction={
              hasFilter ? (
                <ResetButton variant="outline" testId="empty-clear-filter" label={t('清除筛选')} onClick={q.reset} />
              ) : undefined
            }
            {...list}
            skeletonRows={5}
            pagination={{
              pageIndex: page - 1,
              pageCount: data?.total_pages ?? 1,
              pageSize: size,
              totalCount: data?.total ?? 0,
              onPageChange: (i) => patch({ page: i === 0 ? undefined : i + 1 }),
              onPageSizeChange: (s) => patch({ size: s, page: undefined }),
            }}
          />
        </div>
      </ListBody>

      <OpenAppFormSheet open={sheetOpen} onOpenChange={setSheetOpen} editing={editing} onIssued={setIssued} />
      <SecretDialog issued={issued} onClose={() => setIssued(null)} />
      <McpAccessSheet app={mcpOf} onClose={() => setMcpOf(null)} onIssued={setIssuedToken} />
      <TokenDialog issued={issuedToken} onClose={() => setIssuedToken(null)} />
      <DataChangeSheet
        entity="open_app" entityId={historyOf?.id ?? null} name={historyOf?.name}
        open={historyOf !== null} onOpenChange={(o) => !o && setHistoryOf(null)}
      />
      <WebhookSheet
        appId={search.webhook ?? null}
        view={webhookView(search)}
        onViewChange={(v) =>
          onSearchChange?.({
            ...search,
            wtab: v.tab === 'endpoints' ? undefined : v.tab,
            wstatus: v.deliveries?.status,
            whook: v.deliveries?.hook,
            wpage: v.deliveries?.page,
            wdel: v.deliveries?.open,
          })
        }
        onClose={() => onSearchChange?.(withoutWebhook(search))}
      />

      <ConfirmDialog
        open={pendingReset !== null}
        onOpenChange={(o) => !o && setPendingReset(null)}
        title={t('重置密钥')}
        description={t('「{{name}}」现在用的 Secret Key 会立即失效。对方系统换成新的 SK 之前，所有调用都会被拒绝。Access Key 不变。', {
          name: pendingReset?.name ?? '',
        })}
        confirmText={t('确定重置')}
        pending={reset.isPending}
        onConfirm={async () => {
          setActionError(null)
          try {
            if (pendingReset) setIssued(await reset.mutateAsync(pendingReset.id))
          } catch (e) {
            setActionError(e instanceof Error ? e.message : t('重置失败'))
          }
          setPendingReset(null)
        }}
      />
      <ConfirmDialog
        open={pendingRotateMcp !== null}
        onOpenChange={(o) => !o && setPendingRotateMcp(null)}
        title={t('重新生成 MCP 令牌')}
        description={t('「{{name}}」现在用的 MCP 令牌会立即失效。对方系统换成新令牌之前，所有 MCP 调用都会被拒绝。开放接口不受影响。', {
          name: pendingRotateMcp?.name ?? '',
        })}
        confirmText={t('确定重新生成')}
        pending={rotateMcp.isPending}
        onConfirm={async () => {
          setActionError(null)
          try {
            if (pendingRotateMcp) setIssuedToken(await rotateMcp.mutateAsync(pendingRotateMcp.id))
          } catch (e) {
            setActionError(e instanceof Error ? e.message : t('重新生成失败'))
          }
          setPendingRotateMcp(null)
        }}
      />
      <ConfirmDialog
        open={pendingRevokeMcp !== null}
        onOpenChange={(o) => !o && setPendingRevokeMcp(null)}
        title={t('撤销 MCP')}
        description={t('「{{name}}」的 MCP 令牌会立即失效，凭据标识和白名单一起清掉；应用和它的开放接口保留。', {
          name: pendingRevokeMcp?.name ?? '',
        })}
        destructive
        pending={revokeMcp.isPending}
        onConfirm={async () => {
          setActionError(null)
          try {
            if (pendingRevokeMcp) await revokeMcp.mutateAsync(pendingRevokeMcp.id)
          } catch (e) {
            setActionError(e instanceof Error ? e.message : t('撤销失败'))
          }
          setPendingRevokeMcp(null)
        }}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => !o && setPendingDelete(null)}
        title={t('删除应用')}
        description={t('确定删除「{{name}}」？它的密钥和 MCP 令牌会立即失效，已有的调用日志保留。', { name: pendingDelete?.name ?? '' })}
        destructive
        pending={del.isPending}
        onConfirm={async () => {
          setActionError(null)
          try {
            if (pendingDelete) await del.mutateAsync(pendingDelete.id)
          } catch (e) {
            setActionError(e instanceof Error ? e.message : t('删除失败'))
          }
          setPendingDelete(null)
        }}
      />
    </PageShell>
  )
}
