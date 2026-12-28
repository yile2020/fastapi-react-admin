import { useTranslation } from 'react-i18next'

import { cn } from '@admin/ui/lib/utils'
import type { FlowModel, FormField } from '../workflow/api'
import { participants, permission, setPermission, type Permission } from './form-edit'

export function FormPermissions({
  field,
  model,
  onChange,
  onLocate,
}: {
  field: FormField
  model: FlowModel
  onChange?: (model: FlowModel) => void
  onLocate?: (id: string) => void
}) {
  const { t } = useTranslation()
  const options: [Permission, string][] = [
    ['hidden', t('隐藏')],
    ['readonly', t('只读')],
    ['editable', t('可填')],
    ['required', t('必填')],
  ]
  const locked = field.type === 'description' || !!field.calc
  return (
    <div className="flex flex-col gap-5">
      <p className="text-xs text-muted-foreground">
        {locked
          ? t('说明和计算字段不能手动填写')
          : field.required
            ? t('已开启全局必填，所有可填节点都必须填写。要设为选填，请先关闭全局必填。')
            : t('这里的修改会同步到流程设计')}
      </p>
      {participants(model).map((node) => {
        const name = node.type === 'start' ? t('发起人') : node.name
        const p = permission(node, field.id)
        const inherited = locked && p === 'editable' ? 'readonly' : p
        const explicit = node.fieldPerms?.[field.id] || node.requiredFields?.includes(field.id)
        return (
          <div key={node.id} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="truncate text-sm font-medium enabled:hover:text-primary"
                disabled={!onLocate}
                onClick={() => onLocate?.(node.id)}
              >
                {name}
              </button>
              {explicit && (
                <button
                  type="button"
                  className="shrink-0 text-xs text-muted-foreground hover:text-primary"
                  disabled={!onChange}
                  onClick={() => onChange?.(setPermission(model, node.id, field.id, 'reset'))}
                >
                  {t('恢复默认')}
                </button>
              )}
            </div>
            <div className="flex rounded-lg bg-muted p-1" role="group" aria-label={name}>
              {options.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`fd-perm-${node.id}-${key}`}
                  aria-pressed={inherited === key}
                  className={cn(
                    'min-w-0 flex-1 rounded-md border border-transparent py-1.5 text-xs wrap-anywhere disabled:opacity-45',
                    inherited === key && 'border-primary/30 bg-card text-primary shadow-xs'
                  )}
                  disabled={!onChange || (locked && (key === 'editable' || key === 'required'))}
                  onClick={() => onChange?.(setPermission(model, node.id, field.id, key))}
                >
                  {label}
                </button>
              ))}
            </div>
            {!locked && (inherited === 'required' || (field.required && inherited === 'editable')) && (
              <p className="text-xs text-primary">{inherited === 'required' ? t('节点必填') : t('全局必填')}</p>
            )}
          </div>
        )
      })}
    </div>
  )
}
