import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { IconListDetails } from '@tabler/icons-react'
import { Combobox, type ComboboxOption } from '@admin/ui/components/combobox'
import type { FlowModel, FlowNode } from '../workflow/api'

export function FlowDirectory({ model, selected, onSelect }: {
  model: FlowModel
  selected: string | null
  onSelect: (id: string) => void
}) {
  const { t } = useTranslation()
  // 鼠标按下后，组合框会在下一帧请求打开。Esc 或 Tab 可能先到达触发器。
  const cancelledAt = useRef(-1)
  const kinds = { approval: t('审批'), handle: t('办理'), fill: t('填写'), confirm: t('确认'), cc: t('抄送'), data: t('数据操作') }
  const options: ComboboxOption[] = [{ value: model.root.id, label: t('发起人'), hint: t('流程开始') }]
  function visit(head: FlowNode | null, path: string[]) {
    for (let n = head; n; n = n.next) {
      if (n.type === 'condition') {
        const group = n
        group.branches.forEach((b, index) => {
          const priority = b.default ? t('默认分支') : t('优先级 {{n}}', { n: index + 1 })
          options.push({ value: `${group.id}:${b.id}`, label: b.name, hint: [...path, group.name, priority].join(' › ') })
          visit(b.child, [...path, b.name])
        })
      } else {
        const kind = n.type === 'approval' ? n.taskKind ?? 'approval' : n.type
        options.push({ value: n.id, label: n.name, hint: [...path, kinds[kind]].join(' › ') })
      }
    }
  }
  visit(model.root.next, [])
  const counts = new Map<string, number>()
  for (const option of options) counts.set(option.label, (counts.get(option.label) ?? 0) + 1)
  options.forEach((option, i) => {
    if (!option.label || counts.get(option.label)! > 1) option.label = `${option.label || t('未命名')} · ${i + 1}`
  })
  return (
    <div
      className="absolute start-3 top-3 z-20 w-52 max-w-[calc(100%-9rem)]"
      onKeyDownCapture={event => {
        if (event.key === 'Escape' || event.key === 'Tab') cancelledAt.current = event.timeStamp
      }}
    >
      <label htmlFor="flow-directory" className="sr-only">{t('节点目录')}</label>
      <IconListDetails aria-hidden className="pointer-events-none absolute start-3 top-2 size-4 text-primary" />
      <Combobox
        id="flow-directory"
        onOpenChange={(open, details) => {
          if (open && details.event.timeStamp <= cancelledAt.current) details.cancel()
        }}
        data-testid="flow-directory"
        size="sm"
        className="rounded-lg bg-card ps-9 pe-3 text-xs font-medium shadow-sm dark:bg-card [&_[data-slot=combobox-value]]:truncate"
        value={selected}
        options={options}
        placeholder={t('节点目录')}
        searchPlaceholder={t('搜索节点或分支')}
        emptyText={t('没有匹配项')}
        onValueChange={id => { if (id) onSelect(id) }}
        renderItem={option => (
          <span className="min-w-0" title={`${option.label} · ${option.hint}`}>
            <span className="block truncate text-sm">{option.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{option.hint}</span>
          </span>
        )}
      />
    </div>
  )
}
