import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { IconPlus, IconTrash } from '@tabler/icons-react'
import { Button } from '@admin/ui/components/button'
import { Input } from '@admin/ui/components/input'
import { Switch } from '@admin/ui/components/switch'
import { FormField as Row } from '../_shared/form-fields'
import type { ApprovalNode, BusinessAction, FlowModel } from '../workflow/api'
import { newAction } from '../workflow/flow-edit'
import { destinationId, destinations, targetLabel } from './route-preview'

const select = 'h-8 w-full min-w-0 rounded-md border bg-card px-2 text-sm'

export function BusinessEditor({
  model,
  node,
  onChange,
  onTarget,
}: {
  model: FlowModel
  node: ApprovalNode
  onChange: (patch: Partial<ApprovalNode>) => void
  onTarget: (id: string | null) => void
}) {
  const { t } = useTranslation()
  const choices = destinations(model, node.id, t)
  const buttons = node.businessActions ?? []
  const [active, setActive] = React.useState<string | null>(buttons[0]?.id ?? null)
  const change = (businessActions: BusinessAction[]) => onChange({ businessActions })
  const add = () => {
    const button = newAction(t('完成'))
    setActive(button.id)
    change([...buttons, button])
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <b className="text-sm">{t('配置操作')}</b>
        <Button size="sm" variant="outline" disabled={buttons.length >= 32} onClick={add} data-testid="business-add">
          <IconPlus />
          {t('添加操作')}
        </Button>
      </div>
      {!buttons.some((b) => b.target === 'next') && (
        <p className="text-sm text-destructive">{t('至少需要一个流转至下一步的操作')}</p>
      )}
      {buttons.map((a, i) => {
        const patch = (p: Partial<BusinessAction>) => change(buttons.map((b, j) => (j === i ? { ...a, ...p } : b)))
        const preview = () => onTarget(destinationId(a, model, node.id))
        return (
          <section
            key={a.id}
            className="rounded-lg border"
            onMouseEnter={preview}
            onMouseLeave={() => onTarget(null)}
            onFocus={preview}
            onBlur={() => onTarget(null)}
          >
            <button
              type="button"
              aria-expanded={active === a.id}
              className="flex w-full items-center justify-between gap-2 p-3 text-start text-sm"
              onClick={() => setActive(active === a.id ? null : a.id)}
            >
              <span className="truncate font-medium">{a.name || t('未命名')}</span>
              <span className="truncate text-xs text-muted-foreground">→ {targetLabel(a, model, t, node.id)}</span>
            </button>
            {active === a.id && (
              <div className="flex flex-col gap-3 border-t p-3">
                <Row label={t('按钮名称')} required>
                  <Input maxLength={64} value={a.name} onChange={(e) => patch({ name: e.target.value })} />
                </Row>
                <div className="grid grid-cols-2 gap-2">
                  <Row label={t('按钮样式')}>
                    <select
                      className={select}
                      value={a.style}
                      onChange={(e) => patch({ style: e.target.value as BusinessAction['style'] })}
                    >
                      <option value="primary">{t('主按钮')}</option>
                      <option value="default">{t('普通按钮')}</option>
                      <option value="danger">{t('警示按钮')}</option>
                    </select>
                  </Row>
                  <Row label={t('意见')}>
                    <select
                      className={select}
                      value={a.opinion}
                      onChange={(e) => patch({ opinion: e.target.value as BusinessAction['opinion'] })}
                    >
                      <option value="optional">{t('选填')}</option>
                      <option value="required">{t('必填')}</option>
                      <option value="none">{t('不收集')}</option>
                    </select>
                  </Row>
                </div>
                <Row label={t('操作去向')} required>
                  <select
                    className={select}
                    value={a.target}
                    onChange={(e) => {
                      const target = e.target.value as BusinessAction['target']
                      patch({
                        target,
                        targetNodeId: target === 'return' ? choices.at(-1)?.id : undefined,
                        validate: target === 'next',
                      })
                    }}
                  >
                    <option value="next">{t('流转至下一步')}</option>
                    <option value="return">{t('退回重办')}</option>
                    <option value="reject">{t('驳回并结束')}</option>
                    <option value="cancel">{t('终止流程')}</option>
                  </select>
                </Row>
                {a.target === 'return' && (
                  <Row label={t('退回到')} required>
                    <select
                      className={select}
                      value={a.targetNodeId ?? ''}
                      onChange={(e) => patch({ targetNodeId: e.target.value })}
                    >
                      {!choices.some((c) => c.id === a.targetNodeId) && (
                        <option value={a.targetNodeId ?? ''} disabled>
                          {t('退回目标无效')}
                        </option>
                      )}
                      {choices.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </Row>
                )}
                <Row label={t('业务状态')} hint={t('留空时保持原状态')}>
                  <Input
                    value={a.businessStatus ?? ''}
                    maxLength={64}
                    onChange={(e) => patch({ businessStatus: e.target.value || undefined })}
                  />
                </Row>
                <label className="flex items-center justify-between text-sm">
                  {t('校验并提交表单')}
                  <Switch
                    checked={a.validate}
                    disabled={a.target === 'next'}
                    onCheckedChange={(validate) => patch({ validate })}
                  />
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start text-destructive"
                  onClick={() => {
                    onTarget(null)
                    change(buttons.filter((b) => b !== a))
                  }}
                >
                  <IconTrash />
                  {t('移除操作')}
                </Button>
              </div>
            )}
          </section>
        )
      })}
      <div className="flex flex-wrap gap-1 border-t pt-3" aria-label={t('操作预览')}>
        {buttons.map((a) => (
          <span
            key={a.id}
            className="rounded border px-2 py-1 text-xs data-[style=danger]:text-destructive data-[style=primary]:bg-primary data-[style=primary]:text-primary-foreground"
            data-style={a.style}
          >
            {a.name} → {targetLabel(a, model, t, node.id)}
          </span>
        ))}
      </div>
    </div>
  )
}
