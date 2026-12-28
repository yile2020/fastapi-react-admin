import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
  IconArrowDown,
  IconArrowUp,
  IconCopy,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconEye,
  IconGripVertical,
  IconTrash,
} from '@tabler/icons-react'

import { Button } from '@admin/ui/components/button'
import { Input } from '@admin/ui/components/input'
import { cn } from '@admin/ui/lib/utils'
import { formValueProblem } from '@admin/api'

import type { FlowModel, FormData, FormField, FormSchema } from '../workflow/api'
import { EMPTY_MODEL, walk } from '../workflow/flow-edit'
import { blankField, controlOf, FIELD_TYPES } from './form-catalog'
import { brokenReference, copyField, copyPermissions, dependencies, flowReferences, moveField, participants } from './form-edit'
import { FormPermissions } from './form-permissions'
import { FormPreview } from './form-preview'
import { FieldProps, FieldRules } from './form-properties'

export { FIELD_TYPES } from './form-catalog'

type Drag = { control: (typeof FIELD_TYPES)[number] } | { field: string }
type Panel = 'properties' | 'rules' | 'permissions'
type Pane = 'library' | 'canvas' | 'inspector'

export function FormDesigner({
  form,
  onChange,
  selected,
  onSelect,
  usedByFlow,
  issueFields,
  model = EMPTY_MODEL,
  onModelChange,
  onLocateFlow,
  onTrial,
}: {
  form: FormSchema
  /** 复制字段时连同继承的节点权限一起提交，撤销时不能留下未受保护的副本。 */
  onChange: (f: FormSchema, model?: FlowModel) => void
  selected: string | null
  onSelect: (id: string | null) => void
  usedByFlow: Set<string>
  issueFields: Set<string>
  model?: FlowModel
  onModelChange?: (m: FlowModel) => void
  onLocateFlow?: (id: string) => void
  onTrial?: (data: FormData) => void
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = React.useState(false)
  const [phone, setPhone] = React.useState(false)
  const [pane, setPane] = React.useState<Pane>('canvas')
  const [directory, setDirectory] = React.useState(false)
  const [keyword, setKeyword] = React.useState('')
  const [panel, setPanel] = React.useState<Panel>('properties')
  const [warning, setWarning] = React.useState('')
  const [dropAt, setDropAt] = React.useState<number | null>(null)
  const drag = React.useRef<Drag | null>(null)
  const canvas = React.useRef<HTMLDivElement>(null)
  const fields = form.fields
  const current = fields.find((f) => f.id === selected)
  const names = new Map([[model.root.id, t('发起人')]])
  walk(model, (n) => names.set(n.id, n.name))
  const flowRefs = current ? flowReferences(model, current.id) : new Set<string>()
  const dependents = current ? fields.filter((f) => dependencies(f).includes(current.id)) : []
  const matches = (label: string) => label.toLowerCase().includes(keyword.trim().toLowerCase())
  const groups = [
    [
      t('基础控件'),
      FIELD_TYPES.filter((c) => !['user', 'dept', 'relation', 'table', 'attachment', 'description'].includes(c.type)),
    ],
    [t('业务控件'), FIELD_TYPES.filter((c) => ['user', 'dept', 'relation', 'table', 'attachment'].includes(c.type))],
    [t('布局与说明'), FIELD_TYPES.filter((c) => c.type === 'description')],
  ] as const
  const tabs: [Panel, string][] = [
    ['properties', t('字段属性')],
    ['rules', t('联动规则')],
    ['permissions', t('节点权限')],
  ]
  const panes: [Pane, string][] = [
    ['library', t('添加控件')],
    ['canvas', t('画布')],
    ['inspector', t('字段设置')],
  ]
  const select = (id: string, show: Pane = 'inspector') => {
    setWarning('')
    setPane(show)
    setPanel('properties')
    onSelect(id)
  }
  const set = (next: FormField[], nextModel?: FlowModel) => {
    setWarning('')
    onChange({ ...form, fields: next }, nextModel)
  }
  const patch = (p: Partial<FormField>) => {
    if (current && p.calc && participants(model).some((node) => node.requiredFields?.includes(current.id))) {
      setWarning(t('请先取消节点必填，再启用自动计算'))
      return
    }
    if (current) set(fields.map((f) => (f.id === current.id ? { ...f, ...p } : f)))
  }
  const add = (control: (typeof FIELD_TYPES)[number], at = fields.length) => {
    const f = blankField(control.type, t(control.label), t, control.widget)
    set([...fields.slice(0, at), f, ...fields.slice(at)])
    select(f.id, 'canvas')
  }
  const copy = (f: FormField, i: number) => {
    const duplicate = copyField(f, t('{{name}} 副本', { name: f.label }))
    const next = copyPermissions(model, f.id, duplicate.id)
    set([...fields.slice(0, i + 1), duplicate, ...fields.slice(i + 1)], next === model ? undefined : next)
    select(duplicate.id, 'canvas')
  }
  const remove = (f: FormField) => {
    if (usedByFlow.has(f.id) || flowReferences(model, f.id).size || fields.some((x) => dependencies(x).includes(f.id))) {
      select(f.id, 'canvas')
      setWarning(t('请先解除「{{name}}」的字段或流程引用，再删除', { name: f.label }))
      return
    }
    set(fields.filter((x) => x.id !== f.id))
    if (selected === f.id) onSelect(null)
    setPane('canvas')
  }
  const move = (from: number, to: number) => {
    const next = moveField(fields, from, to)
    if (!next) return setWarning(t('无法移动。条件和计算只能引用排在前面的字段。'))
    if (next !== fields) set(next)
  }

  // 只处理本组件启动的拖动，不读取外来 HTML、文件或序列化表单。
  const begin = (e: React.DragEvent, source: Drag) => {
    drag.current = source
    e.dataTransfer.effectAllowed = 'control' in source ? 'copy' : 'move'
    e.dataTransfer.setData('text/plain', 'workflow-field')
  }
  const finish = () => {
    drag.current = null
    setDropAt(null)
  }
  const drop = (e: React.DragEvent, index: number) => {
    e.preventDefault()
    e.stopPropagation()
    const source = drag.current
    finish()
    if (!source) return
    if ('control' in source) add(source.control, index)
    else
      move(
        fields.findIndex((f) => f.id === source.field),
        Math.min(index, fields.length - 1)
      )
  }
  const over = (e: React.DragEvent, index: number) => {
    if (!drag.current) return
    e.preventDefault()
    e.stopPropagation()
    setDropAt(index)
  }
  React.useEffect(() => {
    if (selected && !preview) {
      const card = Array.from(canvas.current?.children ?? []).find((el) => el.getAttribute('data-id') === selected)
      card?.scrollIntoView({ block: 'nearest' })
    }
  }, [selected, preview, pane])

  const problems = new Map<string, string>()
  for (const f of fields) {
    const error =
      brokenReference(fields, f) !== undefined
        ? t('引用已失效，请检查前置字段或合计列')
        : f.min != null && f.max != null && f.min > f.max
          ? t('最小值不能大于最大值')
          : formValueProblem(f, f.defaultValue, t)
    if (error) problems.set(f.id, error)
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col content-scroll:[@media(min-height:40rem)]:min-h-0">
      {!preview && (
        <div className="flex shrink-0 border-b bg-muted p-1 @min-[58rem]/studio:hidden">
          {panes.map(([key, label]) => (
            <Tab key={key} active={pane === key} onClick={() => setPane(key)}>
              {label}
            </Tab>
          ))}
        </div>
      )}
      <div
        className={cn(
          'grid min-h-0 min-w-0 flex-1 grid-cols-1 content-scroll:[@media(min-height:40rem)]:grid-rows-[minmax(0,1fr)]',
          // 78–86rem 之间两侧分别分走新增宽度的 1/8 和 1/4，避免跨断点时中央表单突然变窄。
          !preview &&
            '@min-[58rem]/studio:grid-cols-[14rem_minmax(0,1fr)_19rem] @min-[78rem]/studio:grid-cols-[clamp(14rem,calc(12.5cqi_+_4.25rem),15rem)_minmax(0,1fr)_clamp(19rem,calc(25cqi_-_0.5rem),21rem)]'
        )}
      >
        {!preview && (
          <aside
            data-testid="fd-palette"
            className={cn(
              'min-h-0 min-w-0 flex-col @min-[58rem]/studio:flex',
              pane === 'library' ? 'flex' : 'hidden'
            )}
          >
            <div className="flex shrink-0 gap-1 border-b px-2">
              <Tab
                active={!directory}
                onClick={() => {
                  setDirectory(false)
                  setKeyword('')
                }}
              >
                {t('控件库')}
              </Tab>
              <Tab
                active={directory}
                onClick={() => {
                  setDirectory(true)
                  setKeyword('')
                }}
              >
                {t('字段目录')}
              </Tab>
            </div>
            <div className="flex flex-col gap-4 p-3 content-scroll:[@media(min-height:40rem)]:min-h-0 content-scroll:[@media(min-height:40rem)]:overflow-auto">
              <Input
                type="search"
                value={keyword}
                className="h-8 shrink-0 bg-muted/50"
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={directory ? t('搜索字段') : t('搜索控件')}
              />
              {directory ? (
                <div>
                  {fields.map(
                    (f, index) =>
                      matches(f.label + ' ' + f.id) && (
                        <button
                          key={f.id}
                          type="button"
                          className={cn(
                            'flex w-full items-center gap-2 rounded-md p-2 text-sm hover:bg-muted',
                            current === f && 'bg-primary/10 text-primary'
                          )}
                          onClick={() => select(f.id, 'canvas')}
                        >
                          <span className="text-xs text-muted-foreground tabular-nums">{index + 1}</span>
                          <span className="truncate">{f.label}</span>
                        </button>
                      )
                  )}
                </div>
              ) : (
                groups.map(([label, controls]) => {
                  const list = controls.filter((c) => matches(t(c.label)))
                  return (
                    list.length > 0 && (
                      <div key={label} className="space-y-2">
                        <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                          {label}
                          <span>{list.length}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {list.map((c) => (
                            <button
                              key={c.widget ?? c.type}
                              type="button"
                              draggable
                              data-testid={`fd-add-${c.widget ?? c.type}`}
                              onClick={() => add(c)}
                              onDragStart={(e) => begin(e, { control: c })}
                              onDragEnd={finish}
                              className="flex min-h-9 cursor-grab items-center gap-1.5 rounded-md border bg-muted/20 px-2 py-1 text-start text-xs wrap-anywhere hover:border-primary/50 hover:bg-primary/5 hover:text-primary"
                            >
                              <c.icon className="size-4 shrink-0 text-muted-foreground" />
                              {t(c.label)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  )
                })
              )}
              <p className="text-xs text-muted-foreground">{directory ? t('点击字段定位到画布') : t('点击添加或拖入表单')}</p>
            </div>
          </aside>
        )}

        <section
          className={cn(
            'min-h-0 min-w-0 flex-col @min-[58rem]/studio:flex',
            !preview && '@min-[58rem]/studio:border-x',
            preview || pane === 'canvas' ? 'flex' : 'hidden'
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b bg-card px-2 py-1.5">
            <span className="text-xs text-muted-foreground">{t('共 {{n}} 个字段', { n: fields.length })}</span>
            <div className="flex gap-0.5 rounded-lg bg-muted p-0.5">
              <Device label={t('电脑')} active={!phone} onClick={() => setPhone(false)}>
                <IconDeviceDesktop />
              </Device>
              <Device label={t('手机')} active={phone} onClick={() => setPhone(true)}>
                <IconDeviceMobile />
              </Device>
            </div>
            <Button variant="outline" size="sm" onClick={() => setPreview(!preview)} data-testid="fd-preview">
              <IconEye />
              {preview ? t('返回编辑') : t('填写预览')}
            </Button>
          </div>
          {warning && (
            <p role="alert" className="bg-destructive/10 p-2 text-sm wrap-anywhere text-destructive">
              {warning}
            </p>
          )}
          <div
            className={cn(
              'min-h-48 flex-1 bg-muted/35 p-2 @min-[65rem]/studio:p-5',
              'content-scroll:[@media(min-height:40rem)]:min-h-0 content-scroll:[@media(min-height:40rem)]:overflow-auto',
              preview ? 'rounded-b-xl' : 'rounded-b-xl @min-[58rem]/studio:rounded-none'
            )}
            data-testid="fd-canvas-body"
            style={{ backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)', backgroundSize: '16px 16px' }}
          >
            {preview ? (
              <FormPreview form={form} model={model} phone={phone} onTrial={onTrial} />
            ) : (
              <div
                className={cn(
                  '@container/paper mx-auto w-full max-w-3xl rounded-xl border bg-card p-2 shadow-sm @min-[65rem]/studio:p-4',
                  phone && 'max-w-[390px]'
                )}
                onDragOver={(e) => over(e, fields.length)}
                onDrop={(e) => drop(e, fields.length)}
              >
                <div ref={canvas} className="grid grid-cols-1 gap-1 @min-[28rem]/paper:grid-cols-2">
                  {fields.map((f, i) => {
                    const meta = controlOf(f)
                    const error = problems.get(f.id)
                    return (
                      <div
                        key={f.id}
                        data-id={f.id}
                        draggable
                        onDragStart={(e) => begin(e, { field: f.id })}
                        onDragEnd={finish}
                        onDragOver={(e) => over(e, i)}
                        onDrop={(e) => drop(e, i)}
                        data-testid={`fd-field-${f.id}`}
                        className={cn(
                          'group relative min-w-0 rounded-lg border border-transparent hover:bg-muted/50',
                          (f.width !== 1 || f.widget === 'section') && 'col-span-full',
                          current === f && 'border-primary bg-primary/5',
                          (issueFields.has(f.id) || error) && 'border-destructive',
                          dropAt === i && 'ring-2 ring-primary'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => select(f.id)}
                          aria-pressed={current === f}
                          className="flex size-full cursor-grab flex-col gap-2 rounded-lg p-2.5 text-start text-sm wrap-anywhere"
                        >
                          {f.widget === 'section' ? (
                            <span className="flex w-full items-center gap-2 font-semibold before:h-4 before:w-1 before:rounded before:bg-primary after:h-px after:flex-1 after:bg-border">
                              {f.label}
                            </span>
                          ) : f.type === 'description' ? (
                            <span className="text-muted-foreground">{f.content || f.label}</span>
                          ) : (
                            <>
                              <span className="flex flex-wrap items-center gap-1.5 font-medium">
                                {f.label}
                                {f.required && <span className="text-destructive">*</span>}
                                {usedByFlow.has(f.id) && <Badge>{t('流程在用')}</Badge>}
                                {f.calc && <Badge>{t('自动计算')}</Badge>}
                                {f.visibleWhen && <Badge>{t('按条件显示')}</Badge>}
                              </span>
                              <span
                                className={cn(
                                  'flex min-h-9 w-full items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground',
                                  f.type === 'textarea' && 'min-h-16 items-start',
                                  f.type === 'attachment' && 'justify-center border-dashed'
                                )}
                              >
                                {meta && <meta.icon className="size-4 shrink-0" />}
                                {sampleText(f) || f.placeholder || t(meta?.label ?? f.type)}
                              </span>
                              {f.helpText && <span className="text-xs text-muted-foreground">{f.helpText}</span>}
                            </>
                          )}
                          {error && <span className="text-xs text-destructive">{error}</span>}
                        </button>
                        <div
                          className={cn(
                            'absolute end-1 -top-4 z-10 flex items-center rounded-md border bg-card p-0.5 text-primary shadow-xs',
                            current !== f &&
                              'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'
                          )}
                        >
                          <IconGripVertical className="size-4 cursor-grab" />
                          <IconBtn label={t('上移')} onClick={() => move(i, i - 1)} disabled={i === 0}>
                            <IconArrowUp />
                          </IconBtn>
                          <IconBtn label={t('下移')} onClick={() => move(i, i + 1)} disabled={i === fields.length - 1}>
                            <IconArrowDown />
                          </IconBtn>
                          <IconBtn label={t('复制')} onClick={() => copy(f, i)} testId={`fd-copy-${f.id}`}>
                            <IconCopy />
                          </IconBtn>
                          <IconBtn label={t('删除')} onClick={() => remove(f)} testId={`fd-remove-${f.id}`}>
                            <IconTrash />
                          </IconBtn>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPane('library')
                    setDirectory(false)
                    setKeyword('')
                  }}
                  className={cn(
                    'mt-3 w-full rounded-lg border border-dashed p-3 text-sm text-muted-foreground hover:text-primary @min-[58rem]/studio:hidden',
                    !fields.length && 'py-16'
                  )}
                >
                  {t('添加控件')}
                </button>
                <div
                  className={cn(
                    'mt-2 hidden rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground @min-[58rem]/studio:block',
                    dropAt === fields.length && 'border-primary bg-primary/10',
                    !fields.length && 'py-20'
                  )}
                >
                  {fields.length === 0 ? t('表单还是空的') : t('拖到这里放在末尾')}
                </div>
              </div>
            )}
          </div>
        </section>

        {!preview && (
          <aside
            className={cn(
              'min-h-0 min-w-0 flex-col @min-[58rem]/studio:flex',
              pane === 'inspector' ? 'flex' : 'hidden'
            )}
            data-testid="fd-props"
          >
            <div className="flex shrink-0 border-b px-2">
              {tabs.map(([key, label]) => (
                <Tab key={key} active={panel === key} onClick={() => setPanel(key)}>
                  {label}
                </Tab>
              ))}
            </div>
            <div className="space-y-4 p-4 content-scroll:[@media(min-height:40rem)]:min-h-0 content-scroll:[@media(min-height:40rem)]:overflow-auto" key={current?.id}>
              {warning && (
                <p role="alert" className="text-xs text-destructive @min-[58rem]/studio:hidden">
                  {warning}
                </p>
              )}
              {current ? (
                <>
                  <p className="truncate font-medium">{current.label}</p>
                  {panel === 'properties' ? (
                    <FieldProps field={current} fields={fields} onChange={patch} />
                  ) : panel === 'rules' ? (
                    <FieldRules field={current} before={fields.slice(0, fields.indexOf(current))} onChange={patch} />
                  ) : (
                    <FormPermissions field={current} model={model} onChange={onModelChange} onLocate={onLocateFlow} />
                  )}
                  {(dependents.length > 0 || flowRefs.size > 0) && (
                    <div className="space-y-2 border-t pt-3 text-xs">
                      <p className="font-medium">{t('字段引用')}</p>
                      {dependents.map((f) => (
                        <button
                          type="button"
                          key={f.id}
                          className="block w-full truncate rounded-md bg-primary/5 p-2 text-start text-primary"
                          onClick={() => {
                            select(f.id)
                            setPanel('rules')
                          }}
                        >
                          {f.calc?.field === current.id ? t('自动计算') : t('显示条件')} · {f.label}
                        </button>
                      ))}
                      {Array.from(flowRefs).map((id) => (
                        <button
                          type="button"
                          key={id}
                          className="block w-full truncate rounded-md bg-primary/5 p-2 text-start text-primary"
                          disabled={!onLocateFlow}
                          onClick={() => onLocateFlow?.(id)}
                        >
                          {t('流程在用')} · {names.get(id)}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">{t('选中一个字段编辑属性')}</p>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

function sampleText(f: FormField) {
  if (f.type === 'table') return f.columns?.map((c) => c.label).join(' · ')
  if (f.defaultValue == null) return ''
  const values = Array.isArray(f.defaultValue) ? f.defaultValue : [f.defaultValue]
  return values.map((v) => f.options?.find((o) => o.value === v)?.label ?? String(v)).join('、')
}

function Badge({ children }: { children: React.ReactNode }) {
  return <span className="rounded bg-primary/10 px-1.5 text-[11px] leading-5 text-primary">{children}</span>
}

type ToggleProps = { active: boolean; onClick: () => void; children: React.ReactNode }
function Tab({ active, onClick, children }: ToggleProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'min-h-11 flex-1 border-b-2 border-transparent px-1 text-xs font-medium text-muted-foreground hover:text-primary',
        active && 'border-primary text-primary'
      )}
    >
      {children}
    </button>
  )
}

function Device({ active, label, onClick, children }: ToggleProps & { label: string }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn('h-7 px-2', active && 'bg-card text-primary shadow-xs')}
    >
      {children}
    </Button>
  )
}

function IconBtn({
  label,
  onClick,
  disabled,
  children,
  testId,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
  testId?: string
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-6"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
    </Button>
  )
}
