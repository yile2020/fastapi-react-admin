/**
 * 审批表单：schema 的类型 + 联动（显示条件 / 自动计算）+ 必填检查。纯函数，不 import React / RN。
 *
 * 🔴 **web 和移动端共用这一份**（#257）。原来两端各一份：web `pages/workflow/form-rules.ts`，
 * 移动端 `lib/workflow-form.ts` 是它的逐字拷贝，注释里写着「三份一起改」，却没有任何东西核对它们还对得上。
 * 现在 TS 这边只剩这一份；另一份是后端 `engine/form.py: form_rules`（Python，没法共用），改规则时两边一起改。
 *
 * **只为「填的时候当场看到」**：天数跟着日期区间变、选了病假才出现「病假证明」。
 * 存什么、校验什么、走哪条分支，全按服务端那一份算（提交的天数服务端不收，自己重算）。
 * 对不上的表现是「界面上显示 5 天，提交后变成 4 天」。
 *
 * ⚠️ 金额求和用 `BigInt` —— Hermes 支持（RN 0.70 起），不要为了「兼容」改回浮点。
 */

// ── 表单 schema ──────────────────────────────────────────────────────────────

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'amount'
  | 'date'
  | 'daterange'
  | 'time'
  | 'phone'
  | 'relation'
  | 'select'
  | 'multiselect'
  | 'user'
  | 'dept'
  | 'attachment'
  | 'description'
  | 'table'

export type FieldOption = { label: string; value: string }

export type FormField = {
  /** 生成的稳定 ID —— 条件和历史数据都按它引用，改标签不影响 */
  id: string
  type: FieldType
  label: string
  required?: boolean
  /** 未指定宽度的旧字段保持整行 */
  width?: 1 | 2 | null
  widget?: 'radio' | 'image' | 'section' | null
  source?: 'my_approved' | null
  helpText?: string | null
  defaultValue?: unknown
  min?: number | null
  max?: number | null
  placeholder?: string | null
  options?: FieldOption[] | null
  precision?: number | null
  multiple?: boolean
  content?: string | null
  columns?: FormField[] | null
  /** 显示条件：只能引用排在前面的字段。不成立时不显示、不校验、不保存 */
  visibleWhen?: Cond | null
  /** 自动计算（number / amount）：服务端算，填了也不收 */
  calc?: Calc | null
}

export type Calc = { kind: 'days'; field: string } | { kind: 'sum'; field: string; column: string }

export type FormSchema = { schemaVersion: 1; fields: FormField[] }

export type FormData = Record<string, unknown>

/** 条件（显示条件和流程分支共用同一套，后端 `engine/flow.py: evaluate`） */
export type Cond = { all: Cond[] } | { any: Cond[] } | { var: string; op: CondOp; value?: unknown }

export type CondOp = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'not_in' | 'contains' | 'empty' | 'not_empty'

/** 规则只读字段列表。详情接口下发的是裁过隐藏字段的 schema，不一定带 `schemaVersion` */
type Fields = { fields: readonly FormField[] }

// ── 规则 ─────────────────────────────────────────────────────────────────────

export function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true
  // 数字框给 number，接口里的金额可能是字符串
  if (typeof a !== 'object' && typeof b !== 'object') return String(a) === String(b)
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 审批人改了一个字段之后的补丁：**只记真改过的**，改回和服务端一样就拿掉。
 *
 * 🔴 不能把所有可填字段都带上（#403）：没动过的字段带的是打开详情那一刻的旧值，会签时后同意的人
 * 只改了备注，也会把先同意的人改的金额静默盖回去
 */
export function editPatch(patch: FormData, id: string, value: unknown, server: FormData): FormData {
  const { [id]: _old, ...rest } = patch
  return sameValue(value, server[id]) ? rest : { ...rest, [id]: value }
}

/**
 * 数字按**十进制字符串**精确比，和后端 `Decimal` 同口径。
 *
 * 🔴 不能 `Number()`：人员 / 部门字段的值是雪花 ID 字符串（约 2^61），转成 double 会被舍入 ——
 * `4000000000000000005` 和 `…006` 变成同一个数，「部门不属于 X」在前端成立、在后端不成立：
 * 前端把字段藏了，后端说它必填，提交被一个看不见的字段挡住（硬纪律 6）
 */
type Dec = { neg: boolean; int: string; frac: string }

const DEC_RE = /^\s*([+-]?)(\d+)(?:\.(\d+))?\s*$/

function toDec(v: unknown): Dec | null {
  if (typeof v === 'boolean' || v === null || v === undefined) return null
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    // 表单里的数字字段是 JSON 数字，量级不大；toString 出科学计数法（1e21+）的当不是数字
    return toDec(String(v))
  }
  if (typeof v !== 'string') return null
  const m = DEC_RE.exec(v)
  if (!m) return null
  const int = m[2].replace(/^0+(?=\d)/, '')
  const frac = (m[3] ?? '').replace(/0+$/, '')
  return { neg: m[1] === '-' && (int !== '0' || frac !== ''), int, frac }
}

function cmpDec(a: Dec, b: Dec): number {
  if (a.neg !== b.neg) return a.neg ? -1 : 1
  const sign = a.neg ? -1 : 1
  if (a.int.length !== b.int.length) return (a.int.length < b.int.length ? -1 : 1) * sign
  if (a.int !== b.int) return (a.int < b.int ? -1 : 1) * sign
  const len = Math.max(a.frac.length, b.frac.length)
  const fa = a.frac.padEnd(len, '0')
  const fb = b.frac.padEnd(len, '0')
  return fa === fb ? 0 : (fa < fb ? -1 : 1) * sign
}

/** 等值：两边都是数字就按数值比（'1.0' == 1），否则原样比；一边数字一边不是 → 不等（同后端） */
function same(x: unknown, y: unknown): boolean {
  const a = toDec(x)
  const b = toDec(y)
  if (a && b) return cmpDec(a, b) === 0
  if (a || b) return false
  return x === y
}

/** 条件求值（`engine/flow.py: evaluate`）。取不到的变量当 None：除了 empty 之外都不成立 */
export function evaluate(cond: Cond | null | undefined, vars: FormData): boolean {
  if (!cond) return true
  if ('all' in cond && cond.all) return cond.all.every((c) => evaluate(c, vars))
  if ('any' in cond && cond.any) return cond.any.some((c) => evaluate(c, vars))
  if (!('var' in cond)) return true
  const left = vars[cond.var]
  const right = cond.value
  if (cond.op === 'empty') return isEmpty(left)
  if (cond.op === 'not_empty') return !isEmpty(left)
  if (left === undefined || left === null || left === '') return false
  switch (cond.op) {
    case 'eq':
      return same(left, right)
    case 'ne':
      return !same(left, right)
    case 'in':
    case 'not_in': {
      const pool = Array.isArray(right) ? right : [right]
      const lefts = Array.isArray(left) ? left : [left]
      const hit = lefts.some((x) => pool.some((y) => same(x, y)))
      return cond.op === 'in' ? hit : !hit
    }
    case 'contains':
      return Array.isArray(left) && left.map(String).includes(String(right))
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      // 都是数字按数值；都不是数字（日期串 YYYY-MM-DD）按字典序；一边一种 → 不成立（同后端）
      const a = toDec(left)
      const b = toDec(right)
      let c: number
      if (a && b) c = cmpDec(a, b)
      else if (!a && !b && typeof left === 'string' && typeof right === 'string') c = left < right ? -1 : left > right ? 1 : 0
      else return false
      return cond.op === 'gt' ? c > 0 : cond.op === 'gte' ? c >= 0 : cond.op === 'lt' ? c < 0 : c <= 0
    }
    default:
      return false
  }
}

const DAY_MS = 86_400_000

function days(range: unknown): number | null {
  if (!Array.isArray(range) || range.length !== 2) return null
  const [a, b] = range.map((s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN))
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  return Math.round((b - a) / DAY_MS) + 1
}

/** 金额按 10^6 放大成 BigInt 求和 —— 浮点加法会把 0.1 + 0.2 加成 0.30000000000000004 */
const SCALE = 6

function toScaled(v: unknown): bigint | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s)
  if (!m || (m[2] === '' && !m[3])) return null
  const frac = (m[3] ?? '').slice(0, SCALE).padEnd(SCALE, '0')
  const n = BigInt(`${m[2] || '0'}${frac}`)
  return m[1] ? -n : n
}

function fromScaled(n: bigint, precision: number): string {
  // 四舍六入五成双（和 Python Decimal.quantize 的默认 ROUND_HALF_EVEN 一致）
  // 未发布草稿也可预览，非法精度由定义校验提示，不能让整页崩溃
  if (!Number.isInteger(precision) || precision < 0 || precision > SCALE) precision = 2
  // Taro 会把 BigInt 幂运算转成只接受 number 的 Math.pow，明细有值时整页无法渲染。
  let div = 1n
  for (let i = precision; i < SCALE; i++) div *= 10n
  const neg = n < 0n
  const abs = neg ? -n : n
  let q = abs / div
  const r = abs % div
  if (r * 2n > div || (r * 2n === div && q % 2n === 1n)) q += 1n
  const str = q.toString().padStart(precision + 1, '0')
  const int = precision ? str.slice(0, -precision) : str
  const out = precision ? `${int}.${str.slice(-precision)}` : int
  return neg && q !== 0n ? `-${out}` : out
}

function compute(f: FormField, calc: Calc, data: FormData): unknown {
  const src = data[calc.field]
  if (calc.kind === 'days') return days(src)
  if (!Array.isArray(src) || src.length === 0) return null
  let total = 0n
  for (const row of src) {
    const v = row && typeof row === 'object' ? (row as Record<string, unknown>)[calc.column] : undefined
    if (isEmpty(v) || typeof v === 'boolean') continue
    const n = toScaled(v)
    if (n === null) return null
    total += n
  }
  if (f.type === 'amount') return fromScaled(total, f.precision ?? 2)
  return Number(fromScaled(total, SCALE))
}

/** 按字段顺序算一遍：返回算过之后的数据，和不显示的字段 */
export function formRules(schema: Fields, data: FormData): { data: FormData; inactive: Set<string> } {
  const out: FormData = { ...data }
  const inactive = new Set<string>()
  for (const f of schema.fields) {
    if (f.visibleWhen && !evaluate(f.visibleWhen, out)) {
      delete out[f.id]
      inactive.add(f.id)
      continue
    }
    if (f.calc) {
      const v = compute(f, f.calc, out)
      if (v === null || v === undefined) delete out[f.id]
      else out[f.id] = v
    }
  }
  return { data: out, inactive }
}

/**
 * 前端的必填检查 —— 只为当场提示，后端那份才算数（`validate_form_data`）。返回 字段 ID → 标签。
 * 只查「必填但空」，格式交给后端：两边各写一套格式规则迟早对不上。
 * `only`：只查这几个（审批人只查自己这一步能填的）。
 */
export function missingRequired(schema: Fields, value: FormData, only?: ReadonlySet<string>, requiredFields: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {}
  // 显示条件不成立的不算必填；自动计算的不归人填（同后端 validate_form_data）
  const { inactive } = formRules(schema, value)
  for (const f of schema.fields) {
    if (f.type === 'description' || !(f.required || requiredFields.includes(f.id)) || f.calc || inactive.has(f.id)) continue
    if (only && !only.has(f.id)) continue
    if (isEmpty(value[f.id])) out[f.id] = f.label
  }
  return out
}

export function supportsDefault(f: FormField): boolean {
  return !f.calc && ['text', 'textarea', 'phone', 'time', 'date', 'daterange', 'select', 'multiselect', 'number', 'amount'].includes(f.type)
}

/** 只在发起初始化时填充。显式清空（包括 null 和 []）优先，不在每次联动时补值。 */
export function initialFormData(schema: Fields, value: FormData = {}, editable?: ReadonlySet<string>): FormData {
  const entries: [string, unknown][] = []
  for (const f of schema.fields) {
    if (f.calc || f.type === 'description' || (editable && !editable.has(f.id))) continue
    if (Object.hasOwn(value, f.id)) entries.push([f.id, value[f.id]])
    else if (supportsDefault(f) && !isEmpty(f.defaultValue)) {
      entries.push([f.id, Array.isArray(f.defaultValue) ? [...f.defaultValue] : f.defaultValue])
    }
  }
  return Object.fromEntries(entries)
}

/** 仍未显现的初始值留在编辑状态。可见转隐藏时立即丢弃，带默认值的字段以 null 记录清空。 */
export function changeFormValue(schema: Fields, previous: FormData, id: string, value: unknown): FormData {
  const next = { ...previous, [id]: value === undefined ? null : value }
  const hidden = formRules(schema, next).inactive
  if (!hidden.size) return next
  const before = formRules(schema, previous).inactive
  for (const field of schema.fields) {
    const key = field.id
    if (!hidden.has(key) || !Object.hasOwn(next, key)) continue
    if (supportsDefault(field) && !isEmpty(field.defaultValue)) {
      const pristine = JSON.stringify(previous[key]) === JSON.stringify(field.defaultValue)
      if (!before.has(key) || key === id || !pristine) next[key] = null
    } else delete next[key]
  }
  return next
}

/** 全部为空但显式清除了默认值时仍要写入草稿，否则重开会重新填入默认值。 */
export function isBlankDraft(schema: Fields, form: FormData): boolean {
  return Object.values(form).every(isEmpty) && !schema.fields.some(f =>
    Object.hasOwn(form, f.id) && supportsDefault(f) && !isEmpty(f.defaultValue))
}

/**
 * 发起 / 试跑载荷只带当前可写字段。先过滤越权键再求联动，计算值只作条件来源。
 * 不能用来生成审批补丁，后者还需要保留显式清空、按合并后的值算显隐。
 */
export function activeFormData(schema: Fields, value: FormData, editable?: ReadonlySet<string>): FormData {
  const input = Object.fromEntries(schema.fields
    .filter((f) => f.type !== 'description' && !f.calc && (!editable || editable.has(f.id))
      && Object.hasOwn(value, f.id) && !isEmpty(value[f.id]))
    .map((f) => [f.id, value[f.id]]))
  const { inactive } = formRules(schema, input)
  for (const key of inactive) delete input[key]
  return input
}

function validDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const time = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

/** 给设计器和试填提供即时反馈。权限、目录和文件有效性仍由服务端决定。 */
export function formValueProblem(f: FormField, v: unknown, t: (key: string) => string): string | undefined {
  if (isEmpty(v)) return
  switch (f.type) {
    case 'number':
    case 'amount': {
      const n = toDec(v)
      if (!n || (f.type === 'number' && typeof v !== 'number') || (f.type === 'amount' && n.int.length > 15)) return t('请输入有效数字')
      const precision = f.precision ?? (f.type === 'amount' ? 2 : null)
      if (precision != null && n.frac.length > precision) return t('超出允许的小数位数')
      if ((f.min != null && !evaluate({ var: 'n', op: 'gte', value: f.min }, { n: v }))
        || (f.max != null && !evaluate({ var: 'n', op: 'lte', value: f.max }, { n: v }))) return t('超出允许的数值范围')
      break
    }
    case 'phone':
      if (typeof v !== 'string' || !/^\+?[0-9]{7,15}$/.test(v)) return t('请输入 7 至 15 位数字，可带前导 +')
      break
    case 'time':
      if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return t('请按 HH:mm 输入时间')
      break
    case 'select':
    case 'multiselect':
      if (f.type === 'multiselect' ? !Array.isArray(v) : typeof v !== 'string') return t('请选择有效选项')
      if (!(Array.isArray(v) ? v : [v]).every((x) => f.options?.some((o) => o.value === x))) return t('请选择有效选项')
      break
    case 'date':
      if (!validDate(v)) return t('请选择有效日期')
      break
    case 'daterange':
      if (!Array.isArray(v) || v.length !== 2 || !v.every(validDate) || v[0] > v[1]) return t('请选择有效日期区间')
      break
    case 'text':
    case 'textarea':
      if (typeof v !== 'string' || [...v].length > 2000) return t('文本最长 2000 个字')
      break
  }
}

/** 三端用相同的分组边界。先分组再隐藏，避免后面的可见字段把一个空组的标题带回来。 */
export function visibleFormFields(schema: Fields, inactive: ReadonlySet<string>, perms?: Readonly<Record<string, string>>) {
  const visible: FormField[] = []
  let section: FormField | undefined
  for (const f of schema.fields) {
    const hidden = inactive.has(f.id) || perms?.[f.id] === 'hidden'
    if (f.type === 'description' && f.widget === 'section') {
      section = hidden ? undefined : f
    } else if (!hidden) {
      if (section) visible.push(section)
      section = undefined
      visible.push(f)
    }
  }
  return visible
}
