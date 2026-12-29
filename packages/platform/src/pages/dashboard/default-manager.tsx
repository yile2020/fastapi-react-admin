import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Button } from '@admin/ui/components/button'
import { QueryError } from '@admin/ui/components/query-error'
import { Skeleton } from '@admin/ui/components/skeleton'
import { toast } from '@admin/ui/components/toast'

import { api } from '../../api-client/client'
import { tokenStore } from '../../api-client/token-store'
import { ConfirmDialog } from '../../shell/confirm-dialog'
import { isAccessDenied } from './api'
import { DASHBOARD_CARDS } from './cards/registry'
import type { DashboardCardDef } from './cards/types'
import { DASHBOARD_BASE, publishedQuery, type Draft } from './defaults'
import { DashboardEditor } from './editor'
import { defaultLayout, defaultSnapshot, mergeDefaultEdit, resolveLayout, sameLayout, type DashboardLayout } from './layout'

export type DefaultEdit = { session: string | null; round: symbol; base: Draft; layout: DashboardLayout }

type Props = Pick<React.ComponentProps<typeof DashboardEditor>, 'titleOf' | 'groupOf' | 'pages'> & {
  local: DefaultEdit | null
  setLocal: React.Dispatch<React.SetStateAction<DefaultEdit | null>>
  session: string | null
  available: DashboardCardDef[]
  preview: boolean
  canEdit: boolean
  canPublish: boolean
  changeMode: (mode?: 'edit' | 'preview') => void
  renderCards: (layout: DashboardLayout) => React.ReactNode
}

export function DefaultManager({
  local,
  setLocal,
  session,
  available,
  preview,
  canEdit,
  canPublish,
  changeMode,
  renderCards,
  ...editor
}: Props) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // 每次进入管理或预览都重新鉴权。编辑中的版本只随显式保存、发布或刷新前进。
  const queryKey = ['dashboard-draft', session, preview]
  // 草稿随管理器卸载清空。跨重挂只记本会话写入确认的修订号，不复用上一次授权的布局。
  const revisionKey = ['dashboard-draft-revision', session]
  const confirmedRevision = () => qc.getQueryData<number>(revisionKey) ?? 0
  // 同一轮修改（包括重置、改回原值）共用标识。取消或换会话后重新编辑才开始新一轮。
  const edit = (base: Draft, layout: DashboardLayout): DefaultEdit => ({
    session,
    round: local?.round ?? Symbol(),
    base,
    layout,
  })
  // 页签隐藏时 effect 会断开，在响应到达时核对请求所属的会话和编辑轮次。
  const clearIfDenied = (error: unknown, pending: DefaultEdit | null) => {
    if (!pending || !isAccessDenied(error)) return
    setLocal((current) => (current?.session === pending.session && current.round === pending.round ? null : current))
  }
  const source = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        const read = () => api.GET<Draft>(DASHBOARD_BASE + '/draft')
        let draft = await read()
        // 切回页签时的 GET 可能在写入前取数、成功写入后才返回。只补读一次，仍旧则拒绝回填。
        if (session === tokenStore.getSessionUuid() && draft.revision < confirmedRevision()) draft = await read()
        if (session !== tokenStore.getSessionUuid() || draft.revision < confirmedRevision()) {
          throw new Error(t('加载失败，请重试'))
        }
        return draft
      } catch (error) {
        clearIfDenied(error, local)
        throw error
      }
    },
    gcTime: 0,
    staleTime: Infinity,
    refetchOnMount: 'always',
    retry: false,
  })
  const [confirm, setConfirm] = React.useState(false)
  // 重新进入时必须等受保护的草稿接口也成功，拒绝访问后不能继续展示上一次的内容。
  const base = source.isSuccess && !source.isFetching ? local?.base ?? source.data : undefined
  const baseline = resolveLayout(base?.layout, available).layout
  const shown = local ? mergeDefaultEdit(local.layout, baseline) : baseline
  const dirty = !sameLayout(shown, baseline)
  const write = useMutation({
    mutationFn: ({ action, revision }: { action: 'save' | 'publish'; revision: number; pending: DefaultEdit | null }) =>
      action === 'publish'
        ? api.POST<Draft>(DASHBOARD_BASE + '/publish', { body: { revision } })
        : api.PUT<Draft>(DASHBOARD_BASE + '/draft', {
            body: {
              revision,
              layout: defaultSnapshot(shown, base?.layout, DASHBOARD_CARDS),
            },
          }),
    meta: { suppressErrorToast: true },
    onError: (error, { pending }) => clearIfDenied(error, pending),
    onSuccess: async (saved, { action, pending }) => {
      if (session && session === tokenStore.getSessionUuid()) {
        qc.setQueryData(revisionKey, Math.max(confirmedRevision(), saved.revision))
        // 只更新仍有效的缓存，不能回退更新的读取或把已拒绝的查询改回成功。
        if (qc.getQueryState(queryKey)?.status === 'success') {
          qc.setQueryData<Draft>(queryKey, (current) =>
            current && current.revision < saved.revision ? saved : undefined,
          )
        }
      }
      setLocal((current) => {
        if (!current || current.session !== pending?.session || current.round !== pending.round) return current
        if (current.base.revision >= saved.revision) return current
        // 只清除提交时的快照。保存期间继续修改的内容保留，下一次基于本次成功的修订保存。
        return current === pending ? null : { ...current, base: saved }
      })
      if (action === 'publish') await qc.invalidateQueries({ queryKey: publishedQuery.queryKey })
      if (session !== tokenStore.getSessionUuid()) return
      toast.success(action === 'publish' ? t('默认布局已发布为 V{{version}}', { version: saved.version }) : t('草稿已保存'))
    },
  })
  const denied = isAccessDenied(write.error)
  const busy = write.isPending || source.isFetching
  const reload = () => {
    if (write.error) setLocal(null)
    write.reset()
    void source.refetch()
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3" data-testid="dash-management">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-bold">{preview ? t('预览默认布局') : t('管理默认布局')}</h2>
          <p className="text-sm text-muted-foreground">
            {base && (base.version ? t('当前生效 V{{version}}', { version: base.version }) : t('尚未发布'))}
            {base && ' · '}
            {t('按你的权限预览，发布不会覆盖个人设置。')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => changeMode()}>
            {t('返回工作台')}
          </Button>
          {preview && canEdit && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => changeMode('edit')}>
              {t('编辑草稿')}
            </Button>
          )}
          {!preview && (
            <Button
              variant="outline"
              size="sm"
              data-testid="dash-preview"
              disabled={busy || denied || !base?.layout || dirty}
              onClick={() => changeMode('preview')}
            >
              {t('预览草稿')}
            </Button>
          )}
          {canPublish && (
            <Button
              size="sm"
              data-testid="dash-publish"
              disabled={busy || denied || !base?.layout || dirty || !!source.error}
              onClick={() => setConfirm(true)}
            >
              {t('发布默认布局')}
            </Button>
          )}
        </div>
      </div>
      {(write.error || source.error) && (
        <QueryError
          error={write.error ?? source.error}
          onRetry={reload}
          title={t('操作失败，重试将重新读取草稿')}
          testId="dash-draft-error"
        />
      )}
      {!base || denied ? (
        !source.error && !write.error && <Skeleton className="h-80 rounded-lg" />
      ) : (
        <>
          {!preview && canEdit && (
            <DashboardEditor
              {...editor}
              global
              layout={shown}
              canSave={!source.error && (dirty || !base.layout)}
              saving={busy}
              saveError={null}
              onChange={(layout) => setLocal(edit(base, layout))}
              onReset={() => setLocal(edit(base, defaultLayout(available)))}
              onCancel={() => changeMode()}
              onSave={() => {
                // 首次保存内置布局也可能尚无本地修改。
                const pending = local ?? edit(base, shown)
                if (!local) setLocal(pending)
                write.mutate({ action: 'save', revision: base.revision, pending })
              }}
            />
          )}
          <div inert className="flex flex-col gap-(--app-block-gap)" data-testid="dash-draft-grid">
            {renderCards(shown)}
          </div>
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title={t('发布默认布局')}
            description={t('跟随默认布局的用户下次读取时将使用 V{{version}}，个人布局保持不变。', {
              version: base.version + 1,
            })}
            confirmText={t('发布')}
            pending={write.isPending}
            blocked={!canPublish || !!source.error || dirty}
            onConfirm={() => {
              setConfirm(false)
              // 未改动就发布也要标记本轮，切回后若在发布入库前继续编辑，保存需沿用发布后的修订。
              const pending = preview ? null : local ?? edit(base, shown)
              if (!local && pending) setLocal(pending)
              // 只有发起操作的管理器仍挂载、仍在等待这次发布时才退出。期间编辑器锁定，
              // 切页复核、取消重开或换账号后的新编辑器不接收旧 mutate 的单次回调。
              write.mutate(
                { action: 'publish', revision: base.revision, pending },
                {
                  onSuccess: () => {
                    if (session === tokenStore.getSessionUuid()) changeMode()
                  },
                },
              )
            }}
          />
        </>
      )}
    </>
  )
}
