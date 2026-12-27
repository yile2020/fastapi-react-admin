import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Button } from '@admin/ui/components/button'
import { QueryError } from '@admin/ui/components/query-error'
import { Skeleton } from '@admin/ui/components/skeleton'
import { toast } from '@admin/ui/components/toast'

import { api } from '../../api-client/client'
import { ConfirmDialog } from '../../shell/confirm-dialog'
import { isAccessDenied } from './api'
import { DASHBOARD_CARDS } from './cards/registry'
import type { DashboardCardDef } from './cards/types'
import { DASHBOARD_BASE, publishedQuery, type Draft } from './defaults'
import { DashboardEditor } from './editor'
import { defaultLayout, defaultSnapshot, mergeDefaultEdit, resolveLayout, sameLayout, type DashboardLayout } from './layout'

export type DefaultEdit = { session: string | null; base: Draft; layout: DashboardLayout }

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
  // Activity 隐藏时 effect 会断开，直接在请求完成时清理。对象身份同时限定会话和本轮编辑，
  // 即使旧请求迟到，也不能清掉取消后重新开始的编辑。
  const clearCurrentEdit = () => setLocal((current) => (current === local ? null : current))
  const clearIfDenied = (error: unknown) => {
    if (isAccessDenied(error)) clearCurrentEdit()
  }
  const source = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await api.GET<Draft>(DASHBOARD_BASE + '/draft')
      } catch (error) {
        clearIfDenied(error)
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
    mutationFn: ({ action, revision }: { action: 'save' | 'publish'; revision: number }) =>
      action === 'publish'
        ? api.POST<Draft>(DASHBOARD_BASE + '/publish', { body: { revision } })
        : api.PUT<Draft>(DASHBOARD_BASE + '/draft', {
            body: {
              revision,
              layout: defaultSnapshot(shown, base?.layout, DASHBOARD_CARDS),
            },
          }),
    meta: { suppressErrorToast: true },
    onError: clearIfDenied,
    onSuccess: async (saved, { action }) => {
      qc.setQueryData(queryKey, saved)
      clearCurrentEdit()
      if (action === 'publish') {
        await qc.invalidateQueries({ queryKey: publishedQuery.queryKey })
        toast.success(t('默认布局已发布为 V{{version}}', { version: saved.version }))
        changeMode()
      } else toast.success(t('草稿已保存'))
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
        !source.error && !write.error && <Skeleton className="h-80" />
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
              onChange={(layout) => setLocal({ session, base, layout })}
              onReset={() => setLocal({ session, base, layout: defaultLayout(available) })}
              onCancel={() => changeMode()}
              onSave={() => write.mutate({ action: 'save', revision: base.revision })}
            />
          )}
          <div inert className="flex flex-col gap-5" data-testid="dash-draft-grid">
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
              write.mutate({ action: 'publish', revision: base.revision })
            }}
          />
        </>
      )}
    </>
  )
}
