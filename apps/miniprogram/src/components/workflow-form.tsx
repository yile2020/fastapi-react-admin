import { Input, ScrollView, Text, Textarea, View } from '@tarojs/components'
import { type PropsWithChildren, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type FormData, type FormField, changeFormValue, formRules, formValueProblem, isEmpty, reportUpload, type UploadFeedback, type UploadNotice, retainEditableFields, visibleFormFields } from '@admin/api'
import { wallClock } from '@admin/i18n'

import { api, errorText } from '@/lib/api'
import { type Dept, useDepts, useFiles, useUsersByIds } from '@/lib/workflow'
import { type Uploaded, WORKFLOW_UPLOAD } from '@/lib/workflow-start'
import { decimalInput } from '@/platform/decimal'
import { pickFiles } from '@/platform/files'

import { Button, IconButton, SearchField, Sheet } from './mobile'
import { ReadonlyField } from './mobile-workflow'
import { Empty, ErrorBlock, Icon, Spinner } from './ui'
import { FieldBody, type Files, FormSection, useFieldText, UserPicker } from './workflow'
import { RecordField } from './workflow-form-record'

/** 总是指向最新的值，给异步回调读。回调自己改了值也要顺手写回去 */
function useLatest<T>(v: T) {
  const ref = useRef(v)
  useLayoutEffect(() => {
    ref.current = v
  })
  return ref
}

/** 在打开选择器之前同步占用，连点和页面重挂都不能再开一次。 */
export function useUploads(generation = 0) {
  // 退到后台时字段会卸载，错误跟着页面保留，但不能把上一轮的迟到错误写到新任务。
  const current = useRef<number | null>(null)
  useLayoutEffect(() => {
    current.current = generation
    return () => { current.current = null }
  }, [generation])
  const isCurrent = () => current.current === generation
  const [state, setState] = useState<UploadFeedback>({ generation, fields: {} })
  if (state.generation !== generation) setState({ generation, fields: {} })
  function retain(editable: ReadonlySet<string>, nextGeneration: number) {
    setState({ generation: nextGeneration, fields: retainEditableFields(state.fields, editable) })
  }
  function report(id: string, notice?: UploadNotice) {
    setState(old => reportUpload(old, generation, id, notice))
  }
  const [uploading, setUploading] = useState(0)
  const [owner, setOwner] = useState({ generation, field: '' })
  const busy = useRef(false)
  function onUploading(delta: 1 | -1, field: string) {
    if (delta === 1 && busy.current) return false
    if (delta === 1) setOwner({ generation, field })
    busy.current = delta === 1
    setUploading(busy.current ? 1 : 0)
    return true
  }
  const uploadingHere = owner.generation === generation ? uploading : 0
  return { uploading, uploadingHere, uploadingField: uploadingHere ? owner.field : null, onUploading, isCurrent, feedback: state.fields, report, retain }
}

/**
 * 审批表单（可填）。发起、审批时填写、被退回后修改三处共用，口径照移动端 `workflow-form.tsx`。
 * 值的形状和后端 `engine/form.py` 一致：日期 `YYYY-MM-DD`、区间 `[开始, 结束]`、金额是字符串、人员 / 部门是 ID 字符串。
 * 显示条件不成立的不画；自动计算的只读，算出来的值不往外交，提交时服务端自己算
 */
export function WorkflowForm({
  fields,
  value,
  onChange,
  perms,
  errors,
  files = {},
  uploads,
}: {
  fields: FormField[]
  value: FormData
  /** `id` = 这次改的是哪个字段 */
  onChange: (v: FormData, id: string) => void
  /** 没列出来的当只读 */
  perms: Record<string, string>
  errors?: Record<string, string>
  files?: Files
  /** 附件开始传 +1、传完 -1。传完之前提交会漏掉附件 */
  uploads: ReturnType<typeof useUploads>
}) {
  const { t } = useTranslation()
  // 🔴 用最新的值合并，不用闭包里的 `value`：附件传完才回调，用旧值会把上传期间打的字整个盖回去
  const latestRef = useLatest(value)
  const set = (id: string, v: unknown) => {
    const next = changeFormValue({ fields }, latestRef.current, id, v)
    latestRef.current = next
    onChange(next, id)
  }
  const ruled = useMemo(() => formRules({ fields }, value), [fields, value])
  const shown = visibleFormFields({ fields }, ruled.inactive, perms)
  const canEdit = (f: FormField) => !f.calc && perms[f.id] === 'editable'
  const text = useFieldText(shown.filter((f) => !canEdit(f)), ruled.data)

  if (shown.length === 0) return null
  return (
    <View id='wf-form' className='card'>
      {shown.map((f) => f.type === 'description' ? (
        f.widget === 'section' ? <FormSection key={f.id} id={f.id}>{f.label}</FormSection> : <View key={f.id} className='form-text'>{f.content ?? f.label}</View>
      ) : !canEdit(f) && f.type !== 'relation' && !errors?.[f.id] ? (
        <ReadonlyField key={f.id} field={f} label={f.calc && <>{f.label}<View className='field-auto'>{t('自动计算')}</View></>}>
          {isEmpty(ruled.data[f.id]) ? <View className='field-text'>—</View> : <FieldBody field={f} value={ruled.data[f.id]} text={text} files={files} />}
        </ReadonlyField>
      ) : (
        <View key={f.id} id={`field-${f.id}`} className='field'>
          <View className='field-label'>
            {f.label}
            {canEdit(f) && f.required && <Text className='danger-text'> *</Text>}
            {f.calc && <Text> · {t('自动计算')}</Text>}
          </View>
          {f.type === 'relation' ? (
            f.source === 'my_approved' ? <RecordField value={value[f.id]} onChange={canEdit(f) ? (v) => set(f.id, v) : undefined} />
              : <View className='field-error'>{t('记录来源不可用')}</View>
          ) : canEdit(f) ? (
            <FieldInput id={f.id} field={f} value={value[f.id]} onChange={(v) => set(f.id, v)} files={files} uploads={uploads} />
          ) : isEmpty(ruled.data[f.id]) ? (
            <View className='field-text'>—</View>
          ) : (
            <FieldBody field={f} value={ruled.data[f.id]} text={text} files={files} />
          )}
          {canEdit(f) && f.helpText && <View className='form-help'>{f.helpText}</View>}
          {!errors?.[f.id] && canEdit(f) && formValueProblem(f, value[f.id], t) &&
            <View className='field-error'>{formValueProblem(f, value[f.id], t)}</View>}
          {errors?.[f.id] && (
            <View id={`error-${f.id}`} className='field-error'>
              {errors[f.id]}
            </View>
          )}
        </View>
      ))}
    </View>
  )
}

type InputProps = {
  id: string
  field: FormField
  value: unknown
  onChange: (v: unknown) => void
  files: Files
  uploads: ReturnType<typeof useUploads>
}

function FieldInput({ id, field: f, value, onChange, files, uploads }: InputProps) {
  const { t } = useTranslation()
  const text = (value as string | null | undefined) ?? ''
  const shared = { id: `input-${id}`, placeholderClass: 'placeholder', placeholder: f.placeholder ?? '' }
  switch (f.type) {
    case 'phone':
    case 'time':
      return <View className='control'>
        <Input {...shared} className='input' maxlength={f.type === 'phone' ? 16 : 5}
          placeholder={f.placeholder || (f.type === 'time' ? 'HH:mm' : '')} value={text} onInput={(e) => onChange(e.detail.value)} />
      </View>
    case 'text':
      return (
        <View className='control'>
          <Input {...shared} className='input' maxlength={-1} value={text} onInput={(e) => onChange(e.detail.value)} />
        </View>
      )
    case 'textarea':
      return <Textarea {...shared} className='textarea' maxlength={-1} value={text} onInput={(e) => onChange(e.detail.value)} />
    case 'number':
      return <NumberInput {...shared} value={value} onChange={onChange} />
    case 'amount':
      // 金额一直是字符串，按精度归一交给后端，这里不做浮点运算
      return (
        <View className='control'>
          <Input
            {...shared}
            {...decimalInput}
            className='input'
            placeholder={f.placeholder ?? '0.00'}
            value={text}
            onInput={(e) => onChange(e.detail.value.trim())}
          />
        </View>
      )
    case 'date':
    case 'daterange':
      return <DateInput id={id} field={f} value={value} onChange={onChange} />
    case 'select':
    case 'multiselect':
      return <OptionInput id={id} field={f} value={value} onChange={onChange} />
    case 'user':
      return <UserInput id={id} field={f} value={value} onChange={onChange} />
    case 'dept':
      return <DeptInput id={id} field={f} value={value} onChange={onChange} />
    case 'table':
      return <TableInput id={id} field={f} value={value} onChange={onChange} files={files} uploads={uploads} />
    case 'attachment':
      return <AttachmentInput image={f.widget === 'image'} id={id} ids={(value as string[] | null) ?? []} onChange={onChange} files={files} uploads={uploads} />
    default:
      return <View className='field-error'>{t('这个字段暂不支持在这里填写')}</View>
  }
}

/** 能当数字的交数字；打了一半或打错的原样交出去，由后端指出来，不能悄悄变成空 */
const toNumber = (s: string) => {
  const x = s.trim()
  if (x === '') return null
  const n = Number(x)
  return Number.isFinite(n) ? n : x
}

/** 输入框里留着原样的字：只存数字的话，打到「1.」那一下会被吃成「1」，小数点永远打不出来 */
function NumberInput({ value, onChange, ...rest }: { id: string; placeholder: string; placeholderClass: string; value: unknown; onChange: (v: unknown) => void }) {
  const outer = isEmpty(value) ? '' : String(value)
  const [text, setText] = useState(outer)
  const [seen, setSeen] = useState(outer)
  // 外面改了值（清空重填）就跟外面走；自己打字引起的变化数值相同，不会被冲掉
  if (outer !== seen) {
    setSeen(outer)
    if (String(toNumber(text) ?? '') !== outer) setText(outer)
  }
  return (
    <View className='control'>
      <Input
        {...rest}
        {...decimalInput}
        className='input'
        value={text}
        onInput={(e) => {
          setText(e.detail.value)
          onChange(toNumber(e.detail.value))
        }}
      />
    </View>
  )
}

/** 点开弹层的那种字段：看起来像输入框，有值时右边可以清掉 */
function PickerBox({ id, text, placeholder, onOpen, onClear }: { id: string; text: string; placeholder: string; onOpen: () => void; onClear: () => void }) {
  const { t } = useTranslation()
  return (
    <View className='control'>
      <View id={`input-${id}`} className={text ? 'control-text' : 'control-text control-empty'} hoverClass='pressed' onClick={onOpen}>
        {text || placeholder}
      </View>
      {text ? (
        <IconButton id={`clear-${id}`} icon='x' label={t('清除')} onClick={onClear} />
      ) : (
        <Icon name='chevron-right' className='chevron' />
      )}
    </View>
  )
}

type PickerProps = { id: string; field: FormField; value: unknown; onChange: (v: unknown) => void }

function OptionInput({ id, field: f, value, onChange }: PickerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const multiple = f.type === 'multiselect'
  const options = f.options ?? []
  const picked = isEmpty(value) ? [] : multiple ? (value as string[]) : [value as string]

  if (f.widget === 'radio') return <View className='choices'>
    {options.map((o) => (
      <View key={o.value} className='choice' hoverClass='pressed' onClick={() => onChange(o.value === value ? null : o.value)}>
        <View className='item'>{o.label}</View>
        {value === o.value && <Icon name='check' className='on' />}
      </View>
    ))}
  </View>
  const toggle = (v: string) => {
    if (!multiple) {
      onChange(v)
      setOpen(false)
      return
    }
    // 保持选项原来的顺序，不按点的先后
    onChange(options.map((o) => o.value).filter((x) => (x === v ? !picked.includes(x) : picked.includes(x))))
  }

  return (
    <>
      <PickerBox
        id={id}
        text={picked.map((v) => options.find((o) => o.value === v)?.label ?? v).join('、')}
        placeholder={f.placeholder ?? t('请选择')}
        onOpen={() => setOpen(true)}
        onClear={() => onChange(null)}
      />
      {open && (
        <Sheet title={f.label} onClose={() => setOpen(false)}>
          <View className='choices'>
            {options.map((o) => (
              <View key={o.value} id={`option-${o.value}`} className='choice' hoverClass='pressed' onClick={() => toggle(o.value)}>
                <View className='item'>{o.label}</View>
                {picked.includes(o.value) && <Icon name='check' className='on' />}
              </View>
            ))}
          </View>
          {multiple && (
            <View className='sheet-actions'>
              <Button id='options-done' onClick={() => setOpen(false)}>
                {t('确定')}
              </Button>
            </View>
          )}
        </Sheet>
      )}
    </>
  )
}

/* ── 日期 ── */

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`

function DateInput({ id, field: f, value, onChange }: PickerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const range = f.type === 'daterange'
  const picked = isEmpty(value) ? [] : range ? (value as string[]) : [value as string]
  return (
    <>
      <PickerBox
        id={id}
        text={picked.join(' ~ ')}
        placeholder={f.placeholder ?? (range ? t('选择开始和结束日期') : t('选择日期'))}
        onOpen={() => setOpen(true)}
        onClear={() => onChange(null)}
      />
      {open && (
        <Calendar
          title={f.label}
          range={range}
          initial={picked}
          onClose={() => setOpen(false)}
          onDone={(v) => {
            onChange(range ? v : v[0])
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

/**
 * 月历。不用 Taro 的 `Picker`：一次只能选一个日期，两端长得也不一样。
 * 区间：第一下是开始、第二下是结束（点在开始之前就当新的开始）。日期只拼字符串，不经过时区换算
 */
function Calendar({ title, range, initial, onClose, onDone }: { title: string; range: boolean; initial: string[]; onClose: () => void; onDone: (v: string[]) => void }) {
  const { t } = useTranslation()
  // 「今天」按账号的显示时区算。传的是现在，不会是 null
  const now = wallClock()!
  const today = ymd(now.year, now.month, now.day)
  const [picked, setPicked] = useState(initial)
  const [month, setMonth] = useState(() => {
    const [y, m] = (initial[0] ?? today).split('-').map(Number)
    return { y, m }
  })

  // 网格只是日历算术，用 UTC 的字段算，和设备时区无关。周一开头
  const lead = (new Date(Date.UTC(month.y, month.m - 1, 1)).getUTCDay() + 6) % 7
  const count = new Date(Date.UTC(month.y, month.m, 0)).getUTCDate()
  const shift = (d: 1 | -1) =>
    setMonth(({ y, m }) => (m + d === 0 ? { y: y - 1, m: 12 } : m + d === 13 ? { y: y + 1, m: 1 } : { y, m: m + d }))
  const tap = (d: string) => {
    if (!range) onDone([d])
    else setPicked(picked.length !== 1 || d < picked[0] ? [d] : [picked[0], d])
  }

  const [from, to] = picked
  return (
    <Sheet title={title} hint={range ? (to ? `${from} ~ ${to}` : from ? t('再点一下结束日期') : t('先点开始日期')) : undefined} onClose={onClose}>
      <View className='cal-head'>
        <View id='cal-prev' className='cal-turn' hoverClass='pressed' onClick={() => shift(-1)}>
          <Icon name='chevron-left' />
        </View>
        <Text className='cal-month'>{t('{{y}} 年 {{m}} 月', month)}</Text>
        <View id='cal-next' className='cal-turn' hoverClass='pressed' onClick={() => shift(1)}>
          <Icon name='chevron-right' />
        </View>
      </View>
      <View className='cal-grid'>
        {[t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六'), t('周日')].map((w) => (
          <View key={w} className='cal-cell cal-week'>
            {w}
          </View>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <View key={`lead-${i}`} className='cal-cell' />
        ))}
        {Array.from({ length: count }, (_, i) => {
          const d = ymd(month.y, month.m, i + 1)
          const on = d === from || d === to
          return (
            <View key={d} id={`day-${d}`} className={from && to && d > from && d < to ? 'cal-cell cal-inside' : 'cal-cell'} onClick={() => tap(d)}>
              <View className={on ? 'cal-day cal-on' : d === today ? 'cal-day cal-today' : 'cal-day'}>{i + 1}</View>
            </View>
          )
        })}
      </View>
      {range && (
        <View className='sheet-actions'>
          <Button id='cal-done' disabled={!to} onClick={() => onDone(picked)}>
            {t('确定')}
          </Button>
        </View>
      )}
    </Sheet>
  )
}

/* ── 人员 / 部门 ── */

function UserInput({ id, field: f, value, onChange }: PickerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ids = isEmpty(value) ? [] : f.multiple ? (value as string[]) : [value as string]
  const users = useUsersByIds(ids)
  const picked = ids.map((uid) => ({ id: uid, name: users.data?.find((u) => u.id === uid)?.nickname ?? (users.isPending ? '…' : uid) }))
  return (
    <>
      <PickerBox
        id={id}
        text={picked.map((u) => u.name).join('、')}
        placeholder={f.placeholder ?? (f.multiple ? t('选择人员（可多选）') : t('选择人员'))}
        onOpen={() => setOpen(true)}
        onClear={() => onChange(null)}
      />
      {open && (
        <UserPicker
          title={f.label}
          multiple={!!f.multiple}
          exclude={[]}
          initial={picked}
          onClose={() => setOpen(false)}
          onDone={(us) => {
            onChange(f.multiple ? us.map((u) => u.id) : us[0].id)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

/** 部门树拍平成带缩进的一列；父部门不在列表里的当根 */
function flatten(depts: Dept[]): (Dept & { depth: number })[] {
  const known = new Set(depts.map((d) => d.id))
  const walk = (parent: string | null, depth: number): (Dept & { depth: number })[] =>
    depts
      .filter((d) => (d.parent_id && known.has(d.parent_id) ? d.parent_id : null) === parent)
      .flatMap((d) => [{ ...d, depth }, ...walk(d.id, depth + 1)])
  return walk(null, 0)
}

function DeptInput({ id, field: f, value, onChange }: PickerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const q = useDepts(true)
  // 部门字段也可能配成多选，值的形状跟着 `multiple` 走
  const picked = isEmpty(value) ? [] : f.multiple ? (value as string[]) : [value as string]
  const kw = keyword.trim()
  const rows = useMemo(
    () => (kw ? (q.data ?? []).filter((d) => d.name.includes(kw)).map((d) => ({ ...d, depth: 0 })) : flatten(q.data ?? [])),
    [q.data, kw],
  )
  const toggle = (d: string) => {
    if (f.multiple) return onChange(picked.includes(d) ? picked.filter((x) => x !== d) : [...picked, d])
    onChange(d)
    setOpen(false)
  }

  return (
    <>
      <PickerBox
        id={id}
        text={picked.map((d) => q.data?.find((x) => x.id === d)?.name ?? (q.isPending ? '…' : d)).join('、')}
        placeholder={f.placeholder ?? t('请选择部门')}
        onOpen={() => setOpen(true)}
        onClear={() => onChange(null)}
      />
      {open && (
        <Sheet title={f.label} onClose={() => setOpen(false)}>
          <View className='picker-search'>
            <SearchField id='dept-search' value={keyword} placeholder={t('搜索部门')} onChange={setKeyword} />
          </View>
          <ScrollView scrollY className='picker-list'>
            {q.isError && !q.data ? (
              <ErrorBlock title={t('部门拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
            ) : q.isPending ? (
              <Spinner />
            ) : rows.length === 0 ? (
              <Empty icon='search' title={t('没有匹配的部门')} />
            ) : (
              rows.map((d) => (
                <View key={d.id} id={`dept-${d.id}`} className='picker-row' hoverClass='pressed' onClick={() => toggle(d.id)}>
                  {d.depth > 0 && <View style={{ width: `${d.depth * 18}px` }} />}
                  <View className='item'>{d.name}</View>
                  {picked.includes(d.id) && <Icon name='check' className='on' />}
                </View>
              ))
            )}
          </ScrollView>
          {f.multiple && (
            <View className='sheet-actions'>
              <Button id='dept-done' onClick={() => setOpen(false)}>
                {t('确定')}
              </Button>
            </View>
          )}
        </Sheet>
      )}
    </>
  )
}

/* ── 明细表 / 附件 ── */

const AddRow = ({ id, busy, onClick, children }: PropsWithChildren<{ id: string; busy?: boolean; onClick: () => void }>) => (
  <View className='add-row'>
    <Button id={id} size='sm' variant='secondary' busy={busy} onClick={onClick}>{children}</Button>
  </View>
)

/** 手机上横排的表格填不了：每一行是一张小卡片，列竖着排 */
function TableInput({ id, field: f, value, onChange, ...rest }: InputProps) {
  const { t } = useTranslation()
  const rows = (value as Record<string, unknown>[] | null | undefined) ?? []
  return (
    <>
      {rows.map((row, i) => (
        // 行没有自己的 ID。各列的值都从外面传进来，删掉中间一行不会串
        <View key={i} className='table-row'>
          <View className='item-line'>
            <Text className='item-meta'>{t('第 {{n}} 行', { n: i + 1 })}</Text>
            <IconButton id={`row-del-${id}-${i}`} icon='trash-2' label={t('删除')} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </View>
          {(f.columns ?? []).map((c) => (
            <View key={c.id} className='table-cell'>
              <View className='field-label'>
                {c.label}
                {c.required && <Text className='danger-text'> *</Text>}
              </View>
              <FieldInput
                {...rest}
                id={`${id}-${i}-${c.id}`}
                field={c}
                value={row[c.id]}
                onChange={(v) => onChange(rows.map((r, j) => (j === i ? { ...r, [c.id]: v } : r)))}
              />
            </View>
          ))}
        </View>
      ))}
      <AddRow id={`row-add-${id}`} onClick={() => onChange([...rows, {}])}>
        {t('添加一行')}
      </AddRow>
    </>
  )
}

/** 选完就传，文件 ID 挂进表单值。名字：这次传的记在本地，旧单带的在 `files`，草稿恢复的按 ID 现查 */
function AttachmentInput({
  image,
  id,
  ids,
  onChange,
  files,
  uploads,
}: {
  image: boolean
  id: string
  ids: string[]
  onChange: (v: unknown) => void
  files: Files
  uploads: ReturnType<typeof useUploads>
}) {
  const { t } = useTranslation()
  const [names, setNames] = useState<Record<string, string>>({})
  const busy = uploads.uploading > 0
  const feedback = uploads.feedback[id]
  const latestRef = useLatest(ids)
  const unknown = ids.filter((x) => !names[x] && !files[x])
  const found = useFiles(unknown)

  const nameOf = (fid: string) => {
    const q = found[unknown.indexOf(fid)]
    return names[fid] ?? files[fid]?.name ?? q?.data?.original_name ?? (q?.isError ? t('（文件信息没取到）') : '…')
  }

  const add = async () => {
    if (busy || !uploads.onUploading(1, id)) return
    try {
      await choose()
    } finally {
      uploads.onUploading(-1, id)
    }
  }

  const choose = async () => {
    uploads.report(id)
    const picked = await pickFiles(image).catch((err) => {
      if (uploads.isCurrent()) uploads.report(id, { error: errorText(err) })
      return []
    })
    if (!uploads.isCurrent() || picked.length === 0) return
    // 一个个传：某一个失败了说清是哪个，不影响其它的
    for (const p of picked) {
      try {
        const result = await p.upload(async (body, compressed) => ({
          file: await api.sendUpload<Uploaded>(WORKFLOW_UPLOAD, body), compressed,
        }), uploads.isCurrent)
        if (!uploads.isCurrent() || !result) return
        const f = result.file
        if (result.compressed) uploads.report(id, { compressed: f.id })
        setNames((old) => ({ ...old, [f.id]: f.name || p.name }))
        latestRef.current = [...latestRef.current, f.id]
        onChange(latestRef.current)
      } catch (err) {
        if (!uploads.isCurrent()) return
        uploads.report(id, { error: `${p.name}：${errorText(err)}` })
      }
    }
  }

  return (
    <>
      {ids.map((fid) => (
        <View key={fid} className='file'>
          <Icon name='paperclip' />
          <Text className='file-name ellipsis'>{nameOf(fid)}</Text>
          <IconButton id={`file-del-${fid}`} icon='x' label={t('移除附件')} disabled={busy} onClick={() => onChange(ids.filter((x) => x !== fid))} />
        </View>
      ))}
      <AddRow id={`file-add-${id}`} busy={busy} onClick={() => void add()}>
        {image ? t('选择图片') : t('添加附件')}
      </AddRow>
      {feedback?.compressed.some(fid => ids.includes(fid)) && (
        <View className='field-text'>{t('照片已转换或压缩后上传，需要原图请用附件字段')}</View>
      )}
      {feedback?.failures.map((line, index) => (
        <View key={index} className='field-error'>
          {line}
        </View>
      ))}
    </>
  )
}
