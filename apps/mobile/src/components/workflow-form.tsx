import { mobileTokens } from '@/styles/mobile-tokens'
import { Sheet, SheetClose } from '@/components/ui/sheet'
import { useIsFocused } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PaperclipIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react-native'
import { useTranslation } from 'react-i18next'
import * as React from 'react'
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native'

import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { CheckRow, SearchField } from '@/components/ui/grouped'
import { Input, Textarea } from '@/components/ui/input'
import { Text } from '@/components/ui/text'
import { toast } from '@/components/ui/toast'
import { ReadonlyField, UserPicker } from '@/components/workflow'
import { removePhotoCopy, uploadPhoto } from '@/lib/workflow-photo'
import { uploadGate } from '@/lib/workflow-upload'
import { formatBytes } from '@/lib/attachments'
import {
  uploadWorkflowFile,
  useDirectoryDepts,
  useDirectoryUsersByIds,
  useFileDetails,
  type FieldPerm,
  type FormData,
  type FormField,
  type FormSchema,
} from '@/lib/workflow'
import { changeFormValue, formRules, formValueProblem, isEmpty, reportUpload, type UploadFeedback, type UploadNotice, retainEditableFields, visibleFormFields } from '@admin/api'
import { wallClock } from '@admin/i18n'
import { RecordField } from './workflow-form-record'

/**
 * 审批表单渲染器（原生版）—— 发起页、审批人可编辑字段、被退回后重新提交**三处用同一个**。
 * 口径照 web `packages/platform/src/pages/workflow/form-renderer.tsx`，控件换成手机上的：
 * 下拉 / 日期 / 选人 / 选部门都是**底部弹层**，不是 web 的下拉框。
 *
 * - `perms` 不传 = 全部可填（发起页传的是开始节点上的发起人权限，没配的当可填）
 * - `perms[id] === 'editable'` 的才是输入框，其余只读
 *
 * 🔴 这里的字段权限**只是体验**：隐藏字段服务端已经从 schema 和数据里裁掉了，
 * 「只收可编辑字段」也是服务端拒的。
 *
 * 值的形状和后端 `engine/form.py` 的表一致：日期 `YYYY-MM-DD`、日期区间 `[开始, 结束]`、
 * 金额是十进制**字符串**、人员 / 部门是 ID **字符串**（硬纪律 6）。
 *
 * 联动（`lib/workflow-form.ts`）：显示条件不成立的字段不画；自动计算的字段只读、显示当场算出来的值。
 * `onChange` 回去的值里**不含**算出来的值 —— 提交时服务端自己算。
 */
export function useUploads(generation = 0) {
  // 选择器可能引起表单重挂。以仍在前台的这张单及其任务为准，不以字段组件为准。
  const focused = useIsFocused()
  const current = React.useRef<number | null>(null)
  React.useLayoutEffect(() => {
    current.current = focused ? generation : null
    return () => { current.current = null }
  }, [focused, generation])
  const isCurrent = () => current.current === generation
  const [state, setState] = React.useState<UploadFeedback>({ generation, fields: {} })
  if (state.generation !== generation) setState({ generation, fields: {} })
  function retain(editable: ReadonlySet<string>, nextGeneration: number) {
    setState({ generation: nextGeneration, fields: retainEditableFields(state.fields, editable) })
  }
  function report(id: string, notice?: UploadNotice) {
    setState(old => reportUpload(old, generation, id, notice))
  }
  const [uploading, setUploading] = React.useState(0)
  const [owner, setOwner] = React.useState({ generation, field: '' })
  const [gate] = React.useState(() => uploadGate(setUploading))
  function onUploading(delta: 1 | -1, field: string) {
    if (!gate(delta)) return false
    if (delta === 1) setOwner({ generation, field })
    return true
  }
  const uploadingHere = owner.generation === generation ? uploading : 0
  return { uploading, uploadingHere, uploadingField: uploadingHere ? owner.field : null, onUploading, isCurrent, feedback: state.fields, report, retain }
}

type UploadProps = ReturnType<typeof useUploads>

export function WorkflowForm({
  schema,
  value,
  onChange,
  perms,
  errors,
  onPosition,
  files,
  ...uploads
}: UploadProps & {
  schema: FormSchema
  value: FormData
  /** `id` = 这次改的是哪个字段 */
  onChange: (v: FormData, id: string) => void
  perms?: Record<string, FieldPerm | string>
  errors?: Record<string, string>
  onPosition?: (id: string, y: number) => void
  /** 已有附件的文件名（详情接口带的）。新上传的由附件控件自己记着 */
  files?: Record<string, { name: string }>
}) {
  const { t } = useTranslation()
  // 🔴 用最新的值合并，不用这次渲染闭包里的 `value`：附件上传是异步的，传完才回调 ——
  // 用闭包里的旧值，上传期间在别的字段里打的字会被整个盖回去（同 web）
  const latestRef = useLatest(value)
  const set = (id: string, v: unknown) => {
    const next = changeFormValue(schema, latestRef.current, id, v)
    latestRef.current = next
    onChange(next, id)
  }
  const ruled = React.useMemo(() => formRules(schema, value), [schema, value])
  // 不传 `perms` = 全部可填（发起页）；传了的话没列出来的当只读（审批节点上没配 = 只读，同 web）
  const canEdit = (f: FormField) => !f.calc && (!perms || perms[f.id] === 'editable')
  const shown = visibleFormFields(schema, ruled.inactive, perms)
  if (shown.length === 0) return null

  return (
    <View className="bg-card mx-ui-lg rounded-ui-card px-ui-lg py-ui-xs" testID="wf-form">
      {shown.map((f, i) => {
        const border = i > 0 ? 'border-border border-t' : ''
        if (f.type === 'description') {
          return (
            <View key={f.id} className={`py-ui-md ${border}`}>
              <Text className={f.widget === 'section' ? 'text-primary-text text-ui-body font-semibold' : 'text-muted-foreground text-ui-secondary leading-5'}>
                {f.widget === 'section' ? f.label : f.content || f.label}
              </Text>
            </View>
          )
        }
        const editable = canEdit(f)
        const error = errors?.[f.id] ?? (editable && formValueProblem(f, value[f.id], t))
        return (
          <View key={f.id} onLayout={e => onPosition?.(f.id, e.nativeEvent.layout.y)} className={`gap-ui-sm py-ui-md ${border}`} testID={`wf-field-${f.id}`}>
            <View className="flex-row items-center gap-ui-xs">
              <Text className="text-muted-foreground text-ui-secondary">{f.label}</Text>
              {editable && f.required ? <Text className="text-action-red text-ui-secondary">*</Text> : null}
              {f.calc ? <Text className="text-muted-foreground ml-auto text-ui-caption">{t('自动计算')}</Text> : null}
            </View>
            {f.calc ? (
              <Text className="text-ui-body">{isEmpty(ruled.data[f.id]) ? '—' : String(ruled.data[f.id])}</Text>
            ) : f.type === 'relation' ? (
              f.source === 'my_approved' ? <RecordField value={value[f.id]} onChange={editable ? (v) => set(f.id, v) : undefined} />
                : <Text>{t('记录来源不可用')}</Text>
            ) : editable ? (
              <FieldInput {...uploads} field={f} value={value[f.id]} onChange={(v) => set(f.id, v)} files={files} />
            ) : (
              <ReadonlyField field={f} value={value[f.id]} files={files ?? {}} />
            )}
            {editable && f.helpText && <Text className="text-muted-foreground text-ui-caption">{f.helpText}</Text>}
            {error ? (
              <Text className="text-action-red text-ui-caption" testID={`wf-error-${f.id}`}>
                {error}
              </Text>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

/**
 * 一个总是指向最新 props 的 ref（异步回调里读它，不读闭包）。
 * 在 layout effect 里更新 —— 渲染期写 ref 是 react-hooks/refs 禁止的；layout effect 在提交后、
 * 任何用户事件之前同步跑完，回调读到的不会比屏幕上的旧。回调自己改了值也要顺手写回去（见 `set`）。
 */
function useLatest<T>(v: T) {
  const ref = React.useRef(v)
  React.useLayoutEffect(() => {
    ref.current = v
  })
  return ref
}

/* ────────────────────────── 单个字段 ────────────────────────── */

function FieldInput({
  field: f,
  value,
  onChange,
  files,
  ...uploads
}: UploadProps & {
  field: FormField
  value: unknown
  onChange: (v: unknown) => void
  files?: Record<string, { name: string }>
}) {
  const { t } = useTranslation()
  const placeholder = f.placeholder ?? undefined
  switch (f.type) {
    case 'phone':
    case 'time':
      return <Input testID={`wf-input-${f.id}`} keyboardType={f.type === 'phone' ? 'phone-pad' : 'default'}
        maxLength={f.type === 'phone' ? 16 : 5} value={String(value ?? '')}
        placeholder={placeholder || (f.type === 'time' ? 'HH:mm' : undefined)} onChange={onChange} />
    case 'text':
      return (
        <Input
          value={(value as string) ?? ''}
          placeholder={placeholder}
          onChange={onChange}
          testID={`wf-input-${f.id}`}
        />
      )
    case 'textarea':
      return (
        <Textarea
          value={(value as string) ?? ''}
          placeholder={placeholder}
          onChange={onChange}
          testID={`wf-input-${f.id}`}
        />
      )
    case 'number':
      return <NumberInput id={f.id} value={value} placeholder={placeholder} onChange={onChange} />
    case 'amount':
      // 金额留成字符串交给后端按精度归一 —— 前端不做浮点运算（同 web）
      return (
        <Input
          value={(value as string) ?? ''}
          placeholder={placeholder ?? '0.00'}
          keyboardType="decimal-pad"
          onChange={(s) => onChange(s.replace(/[^\d.-]/g, ''))}
          testID={`wf-input-${f.id}`}
        />
      )
    case 'date':
      return <DateField id={f.id} mode="single" value={value} onChange={onChange} placeholder={placeholder} />
    case 'daterange':
      return <DateField id={f.id} mode="range" value={value} onChange={onChange} placeholder={placeholder} />
    case 'select':
    case 'multiselect':
      return <OptionField field={f} value={value} onChange={onChange} />
    case 'user':
      return <UserField field={f} value={value} onChange={onChange} />
    case 'dept':
      return <DeptField id={f.id} value={value} onChange={onChange} placeholder={placeholder ?? t('请选择部门')} />
    case 'table':
      return <TableInput {...uploads} field={f} value={(value as Record<string, unknown>[]) ?? []} onChange={onChange} />
    case 'attachment':
      return <AttachmentInput {...uploads} image={f.widget === 'image'} id={f.id} ids={(value as string[]) ?? []} onChange={onChange} files={files} />
    default:
      return <Text className="text-muted-foreground">{t('这个字段暂不支持在这里填写')}</Text>
  }
}

/**
 * 数字：输入框里留着**原样的字符串**，往外交的是数字。
 * 直接 `Number(text)` 回填的话，打到「1.」那一刻会被吃成「1」，小数点永远打不出来。
 */
function NumberInput({
  id,
  value,
  placeholder,
  onChange,
}: {
  id: string
  value: unknown
  placeholder?: string
  onChange: (v: unknown) => void
}) {
  const outer = value === undefined || value === null ? '' : String(value)
  const [text, setText] = React.useState(outer)
  const [prevOuter, setPrevOuter] = React.useState(outer)
  // 外面的值变了（清空重填）而且和输入框里的不是同一个数：跟外面走。
  // 渲染期对齐（React 文档「根据 props 调整 state」那一招），不走 effect —— 自己打字引起的变化数值相同、不会被冲掉
  if (outer !== prevOuter) {
    setPrevOuter(outer)
    if (parseNum(text) !== (outer === '' ? null : Number(outer))) setText(outer)
  }
  return (
    <Input
      value={text}
      placeholder={placeholder}
      keyboardType="numeric"
      onChange={(s) => {
        const clean = s.replace(/[^\d.-]/g, '')
        setText(clean)
        onChange(parseNum(clean))
      }}
      testID={`wf-input-${id}`}
    />
  )
}

function parseNum(s: string): number | null {
  if (s === '' || s === '-' || s === '.' || s === '-.') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** 点开弹层的那种字段：看起来像输入框，右边一个小图标 */
function PickerBox({
  text,
  placeholder,
  icon,
  onPress,
  testID,
}: {
  text: string | null
  placeholder: string
  icon: React.ComponentProps<typeof Icon>['as']
  onPress: () => void
  testID?: string
}) {
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      className="border-input bg-background active:bg-muted min-h-ui-input flex-row items-center gap-ui-sm rounded-ui-small border px-ui-md py-ui-sm"
    >
      <Text className={`flex-1 text-ui-body leading-5 ${text ? '' : 'text-muted-foreground'}`}>{text || placeholder}</Text>
      <Icon as={icon} className="text-muted-foreground size-4" />
    </Pressable>
  )
}

/* ────────────────────────── 下拉 / 多选 ────────────────────────── */

function OptionField({ field: f, value, onChange }: { field: FormField; value: unknown; onChange: (v: unknown) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const multiple = f.type === 'multiselect'
  const options = f.options ?? []
  const picked = multiple ? ((value as string[]) ?? []) : isEmpty(value) ? [] : [value as string]
  if (f.widget === 'radio') return (
    <View>
      {options.map(o => <CheckRow key={o.value} title={o.label} checked={value === o.value}
        onPress={() => onChange(value === o.value ? null : o.value)} />)}
    </View>
  )
  const label = picked.map((v) => options.find((o) => o.value === v)?.label ?? v).join('、')
  return (
    <>
      <PickerBox
        text={label || null}
        placeholder={f.placeholder ?? t('请选择')}
        icon={ChevronDownIcon}
        onPress={() => setOpen(true)}
        testID={`wf-input-${f.id}`}
      />
      {open ? (
        <OptionSheet
          title={f.label}
          options={options}
          multiple={multiple}
          initial={picked}
          onClose={() => setOpen(false)}
          onDone={(v) => {
            setOpen(false)
            onChange(multiple ? v : (v[0] ?? null))
          }}
        />
      ) : null}
    </>
  )
}

/** 调用方只在打开时挂载（每次打开都是新的一份状态，同 `UserPicker`） */
function OptionSheet({
  title,
  options,
  multiple,
  initial,
  onClose,
  onDone,
}: {
  title: string
  options: { label: string; value: string }[]
  multiple: boolean
  initial: string[]
  onClose: () => void
  onDone: (v: string[]) => void
}) {
  const { t } = useTranslation()
  const [picked, setPicked] = React.useState(() => new Set(initial))
  return (
    <Sheet open onClose={onClose} variant="bottom" testID="wf-options">
      <View className="mb-ui-md flex-row items-center gap-ui-sm">
        <Text className="flex-1 text-ui-body font-semibold">{title}</Text>
        {multiple ? (
          // 保持原选项的顺序，不按点的先后
          <Button size="sm" onPress={() => onDone(options.filter((o) => picked.has(o.value)).map((o) => o.value))}>
            {t('确定')}
          </Button>
        ) : null}
        <SheetClose onClose={onClose} />
      </View>
      <ScrollView className="shrink" keyboardShouldPersistTaps="handled">
        {options.map(o => {
          const on = picked.has(o.value)
          return (
            <CheckRow key={o.value} title={o.label} checked={on} multiple={multiple}
              testID={`wf-option-${o.value}`}
              onPress={() => {
                if (!multiple) return onDone([o.value])
                setPicked((prev) => {
                  const next = new Set(prev)
                  if (next.has(o.value)) next.delete(o.value)
                  else next.add(o.value)
                  return next
                })
              }}
            />
          )
        })}
      </ScrollView>
    </Sheet>
  )
}

/* ────────────────────────── 日期 ────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function DateField({
  id,
  mode,
  value,
  onChange,
  placeholder,
}: {
  id: string
  mode: 'single' | 'range'
  value: unknown
  onChange: (v: unknown) => void
  placeholder?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const range = mode === 'range' && Array.isArray(value) ? (value as string[]) : null
  const text = mode === 'range' ? (range ? `${range[0]} ~ ${range[1]}` : null) : ((value as string) || null)
  return (
    <>
      <PickerBox
        text={text}
        placeholder={placeholder ?? (mode === 'range' ? t('选择开始和结束日期') : t('选择日期'))}
        icon={CalendarIcon}
        onPress={() => setOpen(true)}
        testID={`wf-input-${id}`}
      />
      {open ? (
        <Calendar
          mode={mode}
          initial={mode === 'range' ? (range ?? []) : typeof value === 'string' && DATE_RE.test(value) ? [value] : []}
          onClose={() => setOpen(false)}
          onClear={() => {
            setOpen(false)
            onChange(null)
          }}
          onDone={(v) => {
            setOpen(false)
            onChange(mode === 'range' ? v : v[0])
          }}
        />
      ) : null}
    </>
  )
}

/**
 * 月历弹层。自己画，不装 `@react-native-community/datetimepicker`：系统的日期框一次只能选一个日期，
 * 区间要弹两次；而且两端长得完全不一样。
 *
 * 区间：第一下是开始，第二下是结束（点在开始之前就当新的开始）；两头都有了才能点「确定」。
 * 周一开头（中文日历的习惯）。日期全按**本地日历**算，只拼 `YYYY-MM-DD`，不经过时区换算。
 */
function Calendar({
  mode,
  initial,
  onClose,
  onClear,
  onDone,
}: {
  mode: 'single' | 'range'
  initial: string[]
  onClose: () => void
  onClear: () => void
  onDone: (v: string[]) => void
}) {
  const { t } = useTranslation()
  // 「今天」按账号的显示时区算，和网页端日期选择器的「今天」同一个口径（#474）。传的是 Date.now()，不会是 null
  const now = wallClock() ?? { year: 1970, month: 1, day: 1 }
  const today = ymd(now.year, now.month - 1, now.day)
  const [sel, setSel] = React.useState<string[]>(initial.filter((s) => DATE_RE.test(s)))
  const anchor = sel[0] ?? today
  const [ym, setYm] = React.useState(() => ({ y: Number(anchor.slice(0, 4)), m: Number(anchor.slice(5, 7)) - 1 }))

  // 网格只是日历算术，用 UTC 的字段算 —— 和哪个时区无关，也不经过设备时区
  const lead = (new Date(Date.UTC(ym.y, ym.m, 1)).getUTCDay() + 6) % 7 // 周一 = 0
  const count = new Date(Date.UTC(ym.y, ym.m + 1, 0)).getUTCDate()
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: count }, (_, i) => ymd(ym.y, ym.m, i + 1)),
  ]
  while (cells.length % 7) cells.push(null)

  const shift = (d: number) => setYm(({ y, m }) => ({ y: m + d < 0 ? y - 1 : m + d > 11 ? y + 1 : y, m: (m + d + 12) % 12 }))

  function tap(d: string) {
    if (mode === 'single') return onDone([d])
    setSel((prev) => (prev.length !== 1 || d < prev[0] ? [d] : [prev[0], d]))
  }

  const [a, b] = sel
  return (
    <Sheet open onClose={onClose} variant="bottom" testID="wf-calendar">
      <View className="mb-ui-sm flex-row items-center">
        <Pressable onPress={() => shift(-1)} hitSlop={10} className="p-ui-xs" accessibilityLabel={t('上个月')}>
          <Icon as={ChevronLeftIcon} className="text-foreground size-5" />
        </Pressable>
        <Text className="flex-1 text-center text-ui-body font-semibold">{t('{{y}} 年 {{m}} 月', { y: ym.y, m: ym.m + 1 })}</Text>
        <Pressable onPress={() => shift(1)} hitSlop={10} className="p-ui-xs" accessibilityLabel={t('下个月')}>
          <Icon as={ChevronRightIcon} className="text-foreground size-5" />
        </Pressable>
      </View>
      <View className="flex-row">
        {[t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六'), t('周日')].map((w) => (
          <Text key={w} className="text-muted-foreground flex-1 py-ui-xs text-center text-ui-caption">
            {w}
          </Text>
        ))}
      </View>
      <View className="flex-row flex-wrap">
        {cells.map((d, i) => {
          if (!d) return <View key={i} style={{ width: `${100 / 7}%` }} className="min-h-ui-touch" />
          const edge = d === a || d === b
          const inside = !!a && !!b && d > a && d < b
          return (
            <Pressable
              key={d}
              onPress={() => tap(d)}
              style={{ width: `${100 / 7}%` }}
              className={`min-h-ui-touch items-center justify-center ${inside ? 'bg-primary-soft' : ''}`}
              testID={`wf-day-${d}`}
            >
              <View className={`size-9 items-center justify-center rounded-ui-round ${edge ? 'bg-primary' : ''}`}>
                <Text
                  className={`text-ui-body ${edge ? 'text-primary-foreground font-semibold' : d === today ? 'text-primary-text font-semibold' : ''}`}
                >
                  {Number(d.slice(8))}
                </Text>
              </View>
            </Pressable>
          )
        })}
      </View>
      <View className="mt-ui-md flex-row items-center gap-ui-sm">
        <Button variant="secondary" size="sm" onPress={onClear}>
          {t('清空')}
        </Button>
        {mode === 'range' ? (
          <Text className="text-muted-foreground flex-1 text-center text-ui-caption">
            {a && b ? `${a} ~ ${b}` : a ? t('再点一下结束日期') : t('先点开始日期')}
          </Text>
        ) : (
          <View className="flex-1" />
        )}
        {mode === 'range' ? (
          <Button size="sm" disabled={!a || !b} onPress={() => onDone([a!, b!])} testID="wf-calendar-done">
            {t('确定')}
          </Button>
        ) : null}
      </View>
    </Sheet>
  )
}

/* ────────────────────────── 人员 / 部门 ────────────────────────── */

function UserField({ field: f, value, onChange }: { field: FormField; value: unknown; onChange: (v: unknown) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const ids = isEmpty(value) ? [] : Array.isArray(value) ? (value as string[]) : [value as string]
  const users = useDirectoryUsersByIds(ids)
  const names = ids.map((id) => users.data?.find((u) => u.id === id)?.nickname ?? (users.isPending ? '…' : id))
  return (
    <>
      <PickerBox
        text={names.join('、') || null}
        placeholder={f.placeholder ?? (f.multiple ? t('选择人员（可多选）') : t('选择人员'))}
        icon={ChevronRightIcon}
        onPress={() => setOpen(true)}
        testID={`wf-input-${f.id}`}
      />
      {open ? (
        <UserPicker
          open
          multiple={!!f.multiple}
          initial={ids}
          title={f.label}
          onClose={() => setOpen(false)}
          onDone={(us) => {
            setOpen(false)
            onChange(f.multiple ? us.map((u) => u.id) : (us[0]?.id ?? null))
          }}
        />
      ) : null}
    </>
  )
}

function DeptField({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string
  value: unknown
  onChange: (v: unknown) => void
  placeholder: string
}) {
  const [open, setOpen] = React.useState(false)
  const depts = useDirectoryDepts(true)
  const v = isEmpty(value) ? null : (value as string)
  const name = v ? (depts.data?.find((d) => d.id === v)?.name ?? (depts.isPending ? '…' : v)) : null
  return (
    <>
      <PickerBox text={name} placeholder={placeholder} icon={ChevronRightIcon} onPress={() => setOpen(true)} testID={`wf-input-${id}`} />
      {open ? (
        <DeptPicker
          current={v}
          onClose={() => setOpen(false)}
          onDone={(d) => {
            setOpen(false)
            onChange(d)
          }}
        />
      ) : null}
    </>
  )
}

/** 部门：整棵树拍平成带缩进的列表；搜索时只按名字过滤、不缩进 */
function DeptPicker({
  current,
  onClose,
  onDone,
}: {
  current: string | null
  onClose: () => void
  onDone: (id: string) => void
}) {
  const { t } = useTranslation()
  const q = useDirectoryDepts(true)
  const [keyword, setKeyword] = React.useState('')
  const rows = React.useMemo(() => {
    const list = q.data ?? []
    const kw = keyword.trim()
    if (kw) return list.filter((d) => d.name.includes(kw)).map((d) => ({ ...d, depth: 0 }))
    const kids = new Map<string | null, typeof list>()
    const ids = new Set(list.map((d) => d.id))
    for (const d of list) {
      // 父部门不在列表里（被删了 / 没权限）的当根
      const p = d.parent_id && ids.has(d.parent_id) ? d.parent_id : null
      kids.set(p, [...(kids.get(p) ?? []), d])
    }
    const out: ((typeof list)[number] & { depth: number })[] = []
    const walk = (p: string | null, depth: number) => {
      for (const d of kids.get(p) ?? []) {
        out.push({ ...d, depth })
        walk(d.id, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [q.data, keyword])

  return (
    <Sheet open onClose={onClose} variant="full" testID="wf-dept-picker">
      <View className="flex-1">
        <View className="flex-row items-center gap-ui-md px-ui-lg py-ui-md">
          <Text className="flex-1 text-ui-body font-semibold">{t('选择部门')}</Text>
          <SheetClose onClose={onClose} />
        </View>
        <SearchField className="mx-ui-lg" value={keyword} onChange={setKeyword} placeholder={t('搜索部门')} />
        {q.error && !q.data ? (
          <View className="items-center gap-ui-sm pt-10">
            <Text className="text-action-red text-ui-secondary">{q.error.message}</Text>
            <Button variant="secondary" size="sm" onPress={() => void q.refetch()}>
              {t('重试')}
            </Button>
          </View>
        ) : q.isPending ? (
          <ActivityIndicator className="pt-10" />
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(d) => d.id}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="px-ui-lg pt-ui-md pb-10"
            ListEmptyComponent={<Text className="text-muted-foreground pt-10 text-center text-ui-secondary">{t('没有匹配的部门')}</Text>}
            renderItem={({ item, index }) => (
              <Pressable
                onPress={() => onDone(item.id)}
                testID={`wf-dept-${item.id}`}
                style={{ paddingLeft: mobileTokens.space.lg * (1 + item.depth) }}
                className={`bg-card active:bg-muted flex-row items-center gap-ui-md py-ui-md pr-ui-lg ${index === 0 ? 'rounded-t-ui-card' : 'border-border border-t'} ${index === rows.length - 1 ? 'rounded-b-ui-card' : ''}`}
              >
                <Text className={`flex-1 text-ui-body ${item.id === current ? 'text-primary-text font-medium' : ''}`}>{item.name}</Text>
                {item.id === current ? <Icon as={CheckIcon} className="text-primary-text size-5" /> : null}
              </Pressable>
            )}
          />
        )}
      </View>
    </Sheet>
  )
}

/* ────────────────────────── 明细表 ────────────────────────── */

/** 明细表：手机上横排的表格填不了，每一行是一张小卡片，列竖着排 */
function TableInput({
  field: f,
  value,
  onChange,
  ...uploads
}: UploadProps & {
  field: FormField
  value: Record<string, unknown>[]
  onChange: (v: unknown) => void
}) {
  const { t } = useTranslation()
  const cols = f.columns ?? []
  return (
    <View className="gap-ui-sm">
      {value.map((row, i) => (
        <View key={i} className="bg-muted/50 gap-ui-sm rounded-ui-card px-ui-md py-ui-md">
          <View className="flex-row items-center">
            <Text className="text-muted-foreground flex-1 text-ui-caption">{t('第 {{n}} 行', { n: i + 1 })}</Text>
            <Pressable
              hitSlop={10}
              accessibilityLabel={t('删除这一行')}
              onPress={() => onChange(value.filter((_, j) => j !== i))}
              testID={`wf-row-del-${f.id}-${i}`}
            >
              <Icon as={Trash2Icon} className="text-muted-foreground size-4" />
            </Pressable>
          </View>
          {cols.map((c) => (
            <View key={c.id} className="gap-ui-xs">
              <View className="flex-row gap-ui-xs">
                <Text className="text-muted-foreground text-ui-caption">{c.label}</Text>
                {c.required ? <Text className="text-action-red text-ui-caption">*</Text> : null}
              </View>
              <FieldInput {...uploads}
                field={{ ...c, id: `${f.id}-${i}-${c.id}` }}
                value={row[c.id]}
                onChange={(v) => onChange(value.map((r, j) => (j === i ? { ...r, [c.id]: v } : r)))}
              />
            </View>
          ))}
        </View>
      ))}
      <Button variant="secondary" size="sm" className="self-start" onPress={() => onChange([...value, {}])} testID={`wf-row-add-${f.id}`}>
        <Icon as={PlusIcon} className="size-4" />
        <Text>{t('添加一行')}</Text>
      </Button>
    </View>
  )
}

/* ────────────────────────── 附件 ────────────────────────── */

/**
 * 附件：系统文件选择器（可多选）→ 逐个传到 `/sys/workflow/files` → 文件 ID 挂进表单值。
 *
 * 名字从哪来：这次刚传的记在本地；详情接口带的 `files`；都没有（从草稿恢复的）就按 ID 现查一次。
 */
function AttachmentInput({
  image,
  id,
  ids,
  onChange,
  files,
  uploading, onUploading, isCurrent, feedback, report,
}: UploadProps & {
  image: boolean
  id: string
  ids: string[]
  onChange: (v: unknown) => void
  files?: Record<string, { name: string }>
}) {
  const { t } = useTranslation()
  const [uploaded, setUploaded] = React.useState<Record<string, { name: string; size: number }>>({})
  const busy = uploading > 0
  // 上传是异步的、一个个传：用 ref 拿最新的值，别让后回来的覆盖先回来的（同 web）
  const latestRef = useLatest(ids)
  const unknown = ids.filter((x) => !uploaded[x] && !files?.[x])
  const details = useFileDetails(unknown)

  async function choose(album: boolean) {
    if (!album) {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true, copyToCacheDirectory: true,
        type: image ? ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif'] : '*/*',
      })
      return res.assets ?? []
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    })
    return (result.assets ?? []).map(({ uri, mimeType, fileName }) => ({
      uri, mimeType, name: fileName || uri.split('/').pop() || 'image',
    }))
  }

  async function pick(album = false) {
    if (!onUploading(1, id)) return
    let assets: Awaited<ReturnType<typeof choose>> = []
    try {
      if (image) report(id)
      assets = await choose(album)
      for (const a of assets) {
        if (!isCurrent()) return
        try {
          const result = image
            ? await uploadPhoto(a, isCurrent, uploadWorkflowFile)
            : { file: await uploadWorkflowFile(a), compressed: false }
          if (!isCurrent() || !result) return
          const meta = result.file
          if (result.compressed) report(id, { compressed: meta.id })
          setUploaded((u) => ({ ...u, [meta.id]: { name: meta.name || a.name, size: meta.size } }))
          latestRef.current = [...latestRef.current, meta.id]
          onChange(latestRef.current)
        } catch (e) {
          if (!isCurrent()) return
          const error = `${a.name}：${e instanceof Error ? e.message : t('上传失败，请稍后重试')}`
          if (image) report(id, { error })
          else toast.error(error)
        }
      }
    } catch (e) {
      if (isCurrent()) toast.error(e instanceof Error ? e.message : t('上传失败，请稍后重试'))
    } finally {
      if (image) assets.forEach(a => removePhotoCopy(a.uri))
      onUploading(-1, id)
    }
  }

  return (
    <View className="gap-ui-sm" testID={`wf-files-${id}`}>
      {ids.map((fid) => {
        const i = unknown.indexOf(fid)
        const d = i >= 0 ? details[i] : undefined
        const name =
          uploaded[fid]?.name ?? files?.[fid]?.name ?? d?.data?.original_name ?? (d?.isError ? t('（文件信息没取到）') : '…')
        const size = uploaded[fid]?.size ?? d?.data?.size
        return (
          <View key={fid} className="bg-muted/50 flex-row items-center gap-ui-sm rounded-ui-small px-ui-md py-ui-sm">
            <Icon as={PaperclipIcon} className="text-muted-foreground size-4" />
            <Text className="flex-1 text-ui-body" numberOfLines={1}>
              {name}
            </Text>
            {size !== undefined ? <Text className="text-muted-foreground text-ui-caption">{formatBytes(size)}</Text> : null}
            <Pressable
              hitSlop={10}
              disabled={busy}
              accessibilityLabel={t('移除附件')}
              onPress={() => onChange(ids.filter((x) => x !== fid))}
            >
              <Icon as={XIcon} className="text-muted-foreground size-4" />
            </Pressable>
          </View>
        )
      })}
      <Button busy={busy}
        variant="secondary"
        size="sm"
        className="self-start"
        disabled={busy}
        onPress={() => void pick()}
        testID={`wf-files-add-${id}`}
      >
        {image ? t('选择图片') : t('添加附件')}
      </Button>
      {image && (
        <Button variant="secondary" size="sm" className="self-start" disabled={busy}
          onPress={() => void pick(true)} testID={`wf-album-${id}`}>
          {t('从相册选择')}
        </Button>
      )}
      {feedback[id]?.compressed.some(fid => ids.includes(fid)) && (
        <Text className="text-muted-foreground text-ui-caption">{t('照片已转换或压缩后上传，需要原图请用附件字段')}</Text>
      )}
      {feedback[id]?.failures.map((line, index) => (
        <Text key={index} className="text-action-red text-ui-caption">{line}</Text>
      ))}
    </View>
  )
}
