import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@admin/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@admin/ui/components/dialog'
import { Textarea } from '@admin/ui/components/textarea'
import type { FormData, FlowModel, FormSchema } from '../workflow/api'
import { FormRenderer } from '../workflow/form-renderer'
import { describeRule } from '../workflow/flow-view'
import { advance, targetLabel, trialButtons, trialForm, type Trial } from './route-preview'

export function TrialDialog({
  model,
  form,
  initial,
  onClose,
}: {
  model: FlowModel
  form: FormSchema
  initial: FormData
  onClose: () => void
}) {
  const { t } = useTranslation()
  const first: Trial = { current: model.root, data: initial, trace: [] }
  const [history, setHistory] = React.useState<Trial[]>([])
  const [trial, setTrial] = React.useState(first)
  const [input, setInput] = React.useState(initial)
  const [opinion, setOpinion] = React.useState('')
  const [error, setError] = React.useState('')
  const node = trial.current
  const screen = node && trialForm(form, node, input)
  const buttons = node ? trialButtons(node, t) : []

  function show(next: Trial, past: Trial[]) {
    setHistory(past)
    setTrial(next)
    setInput(next.data)
    setOpinion('')
    setError('')
  }
  function run(id: string) {
    const next = advance(model, form, trial, input, id, opinion, t)
    if (typeof next === 'string') return setError(next)
    show(next, [...history, trial])
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-auto sm:max-w-4xl" data-testid="flow-trial">
        <DialogHeader>
          <DialogTitle>{t('草稿试跑')}</DialogTitle>
          <DialogDescription>
            {t('仅在本地模拟节点和分支，不保存试填值、不上传文件、不发通知。处理人、会签和时限以发布后为准。')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-5 md:grid-cols-[minmax(0,1fr)_15rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {node && screen ? (
              <>
                <div className="rounded-lg bg-primary/10 p-3">
                  <h3 className="font-semibold">{node.type === 'start' ? t('发起人') : node.name}</h3>
                  {node.type === 'approval' && <p className="text-xs">{describeRule(node.assignee, { form }, t)}</p>}
                </div>
                <FormRenderer
                  key={trial.trace.length}
                  schema={screen.schema}
                  value={screen.value}
                  perms={screen.perms}
                  mode="view"
                  preview
                  requiredFields={node.requiredFields}
                  onChange={(value) =>
                    setInput((old) => {
                      // 渲染器联动会移除失效字段。保留当前节点不可见的旧值，避免把已移除的附件再次带回。
                      const next = { ...old }
                      for (const id of screen.editable) {
                        if (Object.hasOwn(value, id)) next[id] = value[id]
                        else if (Object.hasOwn(old, id)) next[id] = null
                      }
                      return next
                    })
                  }
                />
                {buttons.some((b) => b.opinion !== 'none') && (
                  <Textarea
                    aria-label={t('意见')}
                    placeholder={t('意见')}
                    value={opinion}
                    maxLength={512}
                    onChange={(e) => setOpinion(e.target.value)}
                  />
                )}
                {error && (
                  <p role="alert" className="text-destructive">
                    {error}
                  </p>
                )}
                {!buttons.length && <p role="alert">{t('请先为节点配置操作按钮')}</p>}
                <div className="flex flex-wrap gap-2">
                  {buttons.map((b) => (
                    <div key={b.id} className="flex flex-col gap-1">
                      <Button
                        variant={b.style === 'primary' ? 'default' : b.style === 'danger' ? 'destructive' : 'outline'}
                        onClick={() => run(b.id)}
                        data-testid={`trial-act-${b.id}`}
                      >
                        {b.name}
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        → {targetLabel(b, model, t, node.id)} {b.opinion === 'required' && t('意见必填')}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <h3 className="text-lg font-semibold" data-testid="trial-result">
                {trial.result === 'approved'
                  ? t('审批通过')
                  : trial.result === 'terminated'
                    ? t('已终止')
                    : t('审批驳回')}
              </h3>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-4">
            <h3 className="font-medium">{t('试跑轨迹')}</h3>
            {trial.status && (
              <p className="text-sm text-primary">
                {t('业务状态')} · {trial.status}
              </p>
            )}
            <ol className="flex flex-col gap-2 border-s ps-3">
              {trial.trace.map((item, i) => (
                <li key={i} className="break-words">
                  <strong>{item.name}</strong> · {item.action}
                  <p className="text-xs text-muted-foreground">
                    {[item.opinion, item.status].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!history.length}
                onClick={() => show(history[history.length - 1], history.slice(0, -1))}
              >
                {t('重试上一步')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => show(first, [])}>
                {t('重置')}
              </Button>
            </div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  )
}
