import { useTranslation } from 'react-i18next'
import { IconPlus, IconTrash } from '@tabler/icons-react'

import { formValueProblem, isEmpty, supportsDefault } from '@admin/api'
import { Button } from '@admin/ui/components/button'
import { Input } from '@admin/ui/components/input'
import { Switch } from '@admin/ui/components/switch'
import { Textarea } from '@admin/ui/components/textarea'
import { cn } from '@admin/ui/lib/utils'

import { FormField as Row } from '../_shared/form-fields'
import type { Calc, FieldType, FormField, FormSchema } from '../workflow/api'
import { newId } from '../workflow/flow-edit'
import { FieldInput } from '../workflow/form-renderer'
import { LeafEditor, OPS_BY_TYPE, type Leaf } from './flow-designer'
import { blankField, FIELD_TYPES } from './form-catalog'

const COLUMN_TYPES: FieldType[] = ['text', 'textarea', 'number', 'amount', 'date', 'select']

export function FieldProps({
  field: f,
  fields,
  onChange,
}: {
  field: FormField
  fields: FormField[]
  onChange: (p: Partial<FormField>) => void
}) {
  const { t } = useTranslation()
  const referenced = new Set(fields.flatMap((x) => (x.calc?.kind === 'sum' && x.calc.field === f.id ? [x.calc.column] : [])))
  return (
    <div className="flex flex-col gap-4">
      <code className="text-xs wrap-anywhere text-muted-foreground">{f.id}</code>
      <Row label={t('标题')} required>
        <Input value={f.label} maxLength={64} onChange={(e) => onChange({ label: e.target.value })} data-testid="fd-prop-label" />
      </Row>
      {f.widget !== 'section' && (
        <Row label={t('字段占宽')}>
          <div className="flex rounded-lg bg-muted p-1">
            {([1, 2] as const).map((width) => (
              <button
                type="button"
                key={width}
                data-testid={`fd-width-${width}`}
                aria-pressed={(f.width ?? 2) === width}
                className={cn('flex-1 rounded-md py-1 text-sm', (f.width ?? 2) === width && 'bg-card text-primary shadow-xs')}
                onClick={() => onChange({ width })}
              >
                {width === 1 ? t('半行') : t('整行')}
              </button>
            ))}
          </div>
        </Row>
      )}
      {f.type === 'description' ? (
        f.widget !== 'section' && (
          <Row label={t('说明内容')}>
            <Textarea rows={4} value={f.content ?? ''} onChange={(e) => onChange({ content: e.target.value })} />
          </Row>
        )
      ) : (
        <>
          {!f.calc && (
            <label className="flex items-center justify-between text-sm">
              {t('全局必填')}
              <Switch checked={!!f.required} onCheckedChange={(v) => onChange({ required: v })} data-testid="fd-prop-required" />
            </label>
          )}
          {!f.calc &&
            ['text', 'textarea', 'phone', 'number', 'amount', 'select', 'multiselect'].includes(f.type) &&
            f.widget !== 'radio' && (
              <Row label={t('提示文字')}>
                <Input value={f.placeholder ?? ''} onChange={(e) => onChange({ placeholder: e.target.value || null })} />
              </Row>
            )}
          {f.type === 'relation' && <p className="text-xs text-muted-foreground">{t('仅允许选择本人发起且已通过的申请')}</p>}
          {f.widget === 'image' && <p className="text-xs text-muted-foreground">{t('仅支持 PNG、JPEG、WebP 和 GIF 图片')}</p>}
          {supportsDefault(f) && (
            <Row label={t('默认值')} error={formValueProblem(f, f.defaultValue, t)}>
              <FieldInput
                field={f}
                value={f.defaultValue}
                onChange={(v) => onChange({ defaultValue: isEmpty(v) ? undefined : v })}
              />
            </Row>
          )}
          {(f.type === 'number' || f.type === 'amount') && <Limits field={f} onChange={onChange} />}
          <Row label={t('填写说明')}>
            <Textarea
              value={f.helpText ?? ''}
              maxLength={500}
              rows={2}
              onChange={(e) => onChange({ helpText: e.target.value || undefined })}
            />
          </Row>
        </>
      )}
      {f.type === 'user' && (
        <label className="flex items-center justify-between text-sm">
          {t('可以选多人')}
          <Switch checked={!!f.multiple} onCheckedChange={(v) => onChange({ multiple: v })} />
        </label>
      )}
      {(f.type === 'select' || f.type === 'multiselect') && (
        <OptionsEditor options={f.options ?? []} onChange={(options) => onChange({ options })} />
      )}
      {f.type === 'table' && (
        <ColumnsEditor referenced={referenced} columns={f.columns ?? []} onChange={(columns) => onChange({ columns })} />
      )}
    </div>
  )
}

function Limits({ field: f, onChange }: { field: FormField; onChange: (p: Partial<FormField>) => void }) {
  const { t } = useTranslation()
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {(['min', 'max'] as const).map((key) => (
          <Row key={key} label={key === 'min' ? t('最小值') : t('最大值')}>
            <Input
              type="number"
              step="any"
              placeholder={t('不限')}
              value={f[key] ?? ''}
              data-testid={`fd-${key}`}
              onChange={(e) => onChange({ [key]: e.target.value === '' ? undefined : e.target.valueAsNumber })}
            />
          </Row>
        ))}
      </div>
      {f.min != null && f.max != null && f.min > f.max && (
        <p role="alert" className="text-xs text-destructive">
          {t('最小值不能大于最大值')}
        </p>
      )}
      <Row label={t('小数位')}>
        <select
          className="h-9 rounded-md border bg-card px-2 text-sm"
          value={f.precision ?? (f.type === 'amount' ? 2 : '')}
          onChange={(e) => onChange({ precision: e.target.value === '' ? undefined : Number(e.target.value) })}
        >
          {f.type === 'number' && <option value="">{t('不限')}</option>}
          {[0, 1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Row>
    </>
  )
}

export function FieldRules({
  field: f,
  before,
  onChange,
}: {
  field: FormField
  before: FormField[]
  onChange: (p: Partial<FormField>) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-4">
      {f.type === 'description' && <p className="text-xs text-muted-foreground">{t('布局控件不参与联动')}</p>}
      {(f.type === 'number' || f.type === 'amount') && <CalcEditor field={f} before={before} onChange={onChange} />}
      {f.type !== 'description' && <VisibleWhenEditor field={f} before={before} onChange={onChange} />}
    </div>
  )
}

/**
 * 自动计算：天数（从日期区间）/ 合计（明细表的一列）。算出来的值服务端会重算，填了也不收 ——
 * 所以开了之后「必填」没有意义，不显示也不提交那个开关的效果
 */
function CalcEditor({
  field: f,
  before,
  onChange,
}: {
  field: FormField
  before: FormField[]
  onChange: (p: Partial<FormField>) => void
}) {
  const { t } = useTranslation()
  const ranges = before.filter((x) => x.type === 'daterange')
  const sums = before.flatMap((x) =>
    x.type === 'table'
      ? (x.columns ?? [])
          .filter((c) => c.type === 'number' || c.type === 'amount')
          .map((c) => ({ value: `sum:${x.id}:${c.id}`, label: t('「{{t}}」的「{{c}}」合计', { t: x.label, c: c.label }) }))
      : []
  )
  const options = [
    { value: '', label: t('不自动计算，由人填写') },
    // 天数是整数：只给数字字段
    ...(f.type === 'number'
      ? ranges.map((x) => ({ value: `days:${x.id}`, label: t('按「{{f}}」算天数（含首尾）', { f: x.label }) }))
      : []),
    ...sums,
  ]
  const value = !f.calc ? '' : f.calc.kind === 'days' ? `days:${f.calc.field}` : `sum:${f.calc.field}:${f.calc.column}`
  const parse = (v: string): Calc | null => {
    const [kind, field, column] = v.split(':')
    if (kind === 'days') return { kind: 'days', field }
    if (kind === 'sum') return { kind: 'sum', field, column }
    return null
  }
  return (
    <Row
      label={t('自动计算')}
      hint={options.length > 1 ? t('算出来的值只读；提交后由服务端重新算一遍') : t('前面还没有日期区间或带数字列的明细表')}
    >
      <select
        className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
        value={value}
        disabled={options.length === 1 && !f.calc}
        onChange={(e) =>
          onChange(e.target.value ? { calc: parse(e.target.value), required: false, defaultValue: undefined } : { calc: null })
        }
        data-testid="fd-prop-calc"
      >
        {value && !options.some((o) => o.value === value) && (
          <option value={value} disabled>
            {t('引用已失效')}
          </option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  )
}

/** 显示条件：一层「全部满足」或「任一满足」。只能用排在前面的字段 */
function VisibleWhenEditor({
  field: f,
  before,
  onChange,
}: {
  field: FormField
  before: FormField[]
  onChange: (p: Partial<FormField>) => void
}) {
  const { t } = useTranslation()
  const pool: FormSchema = { schemaVersion: 1, fields: before.filter((x) => x.type in OPS_BY_TYPE) }
  const when = f.visibleWhen
  const any = !!when && 'any' in when
  const conditions = !when ? [] : 'var' in when ? [when] : 'any' in when ? when.any : when.all
  const editable = conditions.every((c) => 'var' in c)
  const leaves = conditions as Leaf[]
  const setLeaves = (next: Leaf[], useAny = any) =>
    onChange({ visibleWhen: next.length ? (useAny ? { any: next } : { all: next }) : null })
  return (
    <Row label={t('显示条件')} hint={leaves.length ? t('隐藏后无需填写，已填的值不会提交') : t('不设置就是一直显示')}>
      {!editable ? (
        <p className="text-sm text-amber-700">{t('这个条件比较复杂，设计器编辑不了；保持原样不会被改动')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {leaves.length > 0 && (
            <select
              aria-label={t('匹配方式')}
              className="h-8 rounded-md border bg-card px-2 text-sm"
              value={any ? 'any' : 'all'}
              onChange={(e) => setLeaves(leaves, e.target.value === 'any')}
            >
              <option value="all">{t('全部满足')}</option>
              <option value="any">{t('任一满足')}</option>
            </select>
          )}
          {leaves.map((c, i) => (
            <LeafEditor
              key={i}
              leaf={c}
              form={pool}
              builtins={false}
              testPrefix="fd-vis"
              index={i}
              onChange={(nc) => setLeaves(leaves.map((x, j) => (j === i ? nc : x)))}
              onRemove={() => setLeaves(leaves.filter((_, j) => j !== i))}
            />
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={pool.fields.length === 0}
            onClick={() => {
              const x = pool.fields[0]
              setLeaves([...leaves, { var: x.id, op: OPS_BY_TYPE[x.type][0] }])
            }}
            data-testid="fd-vis-add"
          >
            <IconPlus className="size-4" />
            {t('添加显示条件')}
          </Button>
          {pool.fields.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('前面还没有能当条件的字段（数字 / 金额 / 单选 / 人员 / 部门…）')}</p>
          )}
        </div>
      )}
    </Row>
  )
}

function OptionsEditor({
  options,
  onChange,
}: {
  options: { label: string; value: string }[]
  onChange: (v: { label: string; value: string }[]) => void
}) {
  const { t } = useTranslation()
  return (
    <Row label={t('选项')} hint={t('选项的值存进数据、条件按值判断 —— 已经发起过的单子里有它，就别改值，改显示名')}>
      <div className="flex flex-col gap-2">
        {options.map((o, i) => (
          <div key={i} className="flex items-center gap-1">
            <Input
              className="h-8"
              value={o.label}
              placeholder={t('显示名')}
              onChange={(e) => onChange(options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
            />
            <Input
              className="h-8 w-28 font-mono"
              value={o.value}
              placeholder={t('值')}
              onChange={(e) => onChange(options.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label={t('删除选项')}
              onClick={() => onChange(options.filter((_, j) => j !== i))}
            >
              <IconTrash className="size-3.5" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => {
            // 值不能按「个数 + 1」生成：删过一个再加，新值会和剩下的某个撞上（opt1/2/3 删 opt1 再加 → 又一个 opt3），
            // 两个选项同一个值，存进去分不出来（发布校验 FIELD_OPTION_DUPLICATE 也会拦）
            const used = new Set(options.map((o) => o.value))
            let n = options.length + 1
            while (used.has(`opt${n}`)) n += 1
            onChange([...options, { label: t('选项 {{n}}', { n }), value: `opt${n}` }])
          }}
        >
          <IconPlus className="size-4" />
          {t('添加选项')}
        </Button>
      </div>
    </Row>
  )
}

function ColumnsEditor({
  columns,
  onChange,
  referenced,
}: {
  referenced: Set<string>
  columns: FormField[]
  onChange: (c: FormField[]) => void
}) {
  const { t } = useTranslation()
  return (
    <Row label={t('明细表的列')}>
      <div className="flex flex-col gap-2">
        {columns.map((c, i) => (
          <div key={c.id} className="flex flex-col gap-1 rounded-md border p-2">
            <div className="flex items-center gap-1">
              <Input
                className="h-8"
                value={c.label}
                onChange={(e) => onChange(columns.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              />
              <select
                className="h-8 rounded-md border bg-transparent px-2 text-sm"
                disabled={referenced.has(c.id)}
                value={c.type}
                onChange={(e) => {
                  const type = e.target.value as FieldType
                  onChange(
                    columns.map((x, j) => (j === i ? { ...blankField(type, x.label, t), id: x.id, required: x.required } : x))
                  )
                }}
              >
                {COLUMN_TYPES.map((ty) => (
                  <option key={ty} value={ty}>
                    {t(FIELD_TYPES.find((x) => x.type === ty && !x.widget)?.label ?? ty)}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                disabled={referenced.has(c.id) || columns.length === 1}
                aria-label={t('删除列')}
                onClick={() => onChange(columns.filter((_, j) => j !== i))}
              >
                <IconTrash className="size-3.5" />
              </Button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={!!c.required}
                onCheckedChange={(v) => onChange(columns.map((x, j) => (j === i ? { ...x, required: v } : x)))}
              />
              {t('必填')}
            </label>
            {referenced.has(c.id) && (
              <span className="text-xs text-muted-foreground">{t('请先移除合计引用，再删除或更改列类型')}</span>
            )}
            {(c.type === 'number' || c.type === 'amount') && (
              <Limits field={c} onChange={(patch) => onChange(columns.map((x, j) => (j === i ? { ...x, ...patch } : x)))} />
            )}
            {c.type === 'select' && (
              <OptionsEditor
                options={c.options ?? []}
                onChange={(options) => onChange(columns.map((x, j) => (j === i ? { ...x, options } : x)))}
              />
            )}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onChange([...columns, { id: newId('c'), type: 'text', label: t('新列'), required: false }])}
        >
          <IconPlus className="size-4" />
          {t('添加列')}
        </Button>
      </div>
    </Row>
  )
}
