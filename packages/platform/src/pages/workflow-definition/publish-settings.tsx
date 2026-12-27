import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { formatDateTimeShort } from '@admin/i18n'
import { Button } from '@admin/ui/components/button'
import { QueryError } from '@admin/ui/components/query-error'
import { versionsQuery, type FlowModel, type FormSchema } from '../workflow/api'
import { nodeList, targetLabel } from './route-preview'

export function Mapping({
  form,
  model,
  name,
  code,
}: {
  form: FormSchema
  model: FlowModel
  name: string
  code: string
}) {
  const { t } = useTranslation()
  const nodes = nodeList(model)
  return (
    <details className="min-w-0 rounded-lg border p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        {t('业务对象映射预览')} · {name}
      </summary>
      <p className="my-3 text-xs text-muted-foreground">
        {t('以流程编码标识对象，仅预览字段和操作，不连接外部系统。')}
      </p>
      <code>{code}</code>
      <dl className="mt-2 divide-y">
        {form.fields
          .filter((f) => f.type !== 'description')
          .map((f) => (
            <div className="grid grid-cols-2 gap-2 py-2" key={f.id}>
              <dt>{f.label}</dt>
              <dd className="font-mono break-all">
                {f.id} · {f.type}
              </dd>
            </div>
          ))}
        {nodes.map((n) =>
          n.type === 'approval'
            ? n.businessActions?.map((a) => (
                <div className="grid grid-cols-2 gap-2 py-2" key={n.id + ':' + a.id}>
                  <dt>
                    {n.name} · {a.name} → {targetLabel(a, model, t, n.id)}
                  </dt>
                  <dd className="font-mono break-all">
                    {n.id}.{a.id} {a.businessStatus}
                  </dd>
                </div>
              ))
            : n.type === 'data' && (
                <div key={n.id} className="py-2">
                  {n.name} → {n.businessStatus}
                </div>
              )
        )}
      </dl>
    </details>
  )
}

export function PublishSettings({
  id,
  busy,
  onCheck,
  dirty,
}: {
  id: string
  busy: boolean
  onCheck: () => void
  dirty: boolean
}) {
  const { t } = useTranslation()
  const versions = useQuery(versionsQuery(id))
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">{t('发布设置')}</h2>
      <p>
        {t('手动发起')} · {t('定时触发、数据变化及外部事件暂未接入。')}
      </p>
      <Button className="self-start" variant="outline" disabled={busy} onClick={onCheck} data-testid="wfd-check">
        {dirty ? t('保存并检查草稿') : t('发布前检查')}
      </Button>
      <h3 className="border-t pt-4 font-medium">{t('已发布版本')}</h3>
      <p className="text-xs text-muted-foreground">{t('新版本仅用于之后发起的流程，进行中的实例继续使用原版本。')}</p>
      {versions.isPending ? (
        t('加载中…')
      ) : versions.error ? (
        <QueryError error={versions.error} onRetry={() => versions.refetch()} />
      ) : versions.data?.length ? (
        versions.data.map((v) => (
          <p key={v.id} className="text-sm">
            v{v.version_no} · {formatDateTimeShort(v.created_time)}
          </p>
        ))
      ) : (
        t('未发布')
      )}
    </section>
  )
}
