import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { activeFormData, initialFormData } from '@admin/api'
import { Button } from '@admin/ui/components/button'
import { cn } from '@admin/ui/lib/utils'

import type { FlowModel, FormData, FormSchema } from '../workflow/api'
import { FormRenderer } from '../workflow/form-renderer'
import { participants, previewPermissions } from './form-edit'

export function FormPreview({
  form,
  model,
  onTrial,
  phone,
}: {
  form: FormSchema
  model: FlowModel
  onTrial?: (data: FormData) => void
  phone: boolean
}) {
  const { t } = useTranslation()
  const nodes = participants(model)
  const [id, setId] = React.useState(model.root.id)
  const current = nodes.find((node) => node.id === id) ?? nodes[0]
  const { perms } = previewPermissions(form, current)
  const start = previewPermissions(form, model.root)
  const defaults = () => initialFormData(form, {}, start.editable)
  const [data, setData] = React.useState<FormData>(defaults)
  // 只用发起人实际试填值开启试跑，其他角色的编辑不能倒灌到发起表单。
  const [starter, setStarter] = React.useState<FormData>(defaults)
  return (
    <div className={cn('mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4', phone && 'max-w-[390px]')}>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t('预览身份')}
          value={current.id}
          data-testid="fd-role"
          className="h-8 min-w-0 flex-1 rounded-md border bg-card px-2 text-sm"
          onChange={(e) => {
            setId(e.target.value)
            if (e.target.value === model.root.id) setData(starter)
          }}
        >
          {nodes.map((node) => (
            <option key={node.id} value={node.id}>
              {node.type === 'start' ? t('发起人') : node.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const next = defaults()
            setStarter(next)
            setData(next)
          }}
        >
          {t('重置')}
        </Button>
        {onTrial && current.type === 'start' && (
          <Button size="sm" data-testid="fd-trial" onClick={() => onTrial(activeFormData(form, starter, start.editable))}>
            {t('带值试跑')}
          </Button>
        )}
      </div>
      <div className="rounded-xl border bg-card p-4 shadow-sm">
        <FormRenderer
          key={current.id}
          preview
          schema={form}
          mode="view"
          perms={perms}
          requiredFields={current.requiredFields}
          value={data}
          onChange={(next) => {
            setData(next)
            if (current.type === 'start') setStarter(next)
          }}
        />
      </div>
    </div>
  )
}
