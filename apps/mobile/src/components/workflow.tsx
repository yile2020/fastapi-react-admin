import { formatDateTime } from '@admin/i18n'
import { CheckIcon } from 'lucide-react-native'
import { useTranslation } from 'react-i18next'
import * as React from 'react'
import { Sheet, SheetClose } from './ui/sheet'
import { Tag, type Tone as TagTone } from './ui/tag'
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native'

import { AttachmentList } from '@/components/attachment-list'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { SearchField } from './ui/grouped'
import { Text } from '@/components/ui/text'
import { useDebounced } from '@/lib/debounce'
import {
  STATUS_TEXT,
  useDirectoryDepts,
  useDirectoryUsers,
  useDirectoryUsersByIds,
  useFileDetails,
  type FormField,
  type InstanceStatus,
} from '@/lib/workflow'
import { directoryOptions, type TrackItem, type TrackState, type Tone } from '@admin/api'

/* ────────────────────────── 状态徽标 ────────────────────────── */

/** 审批中 = 主色、通过 = 绿、驳回 = 红、撤回 = 灰、终止 = 琥珀（同 web `INSTANCE_STATUS` 的语气） */
const STATUS_TONE: Record<InstanceStatus, TagTone> = {
  running: 'primary', approved: 'success', rejected: 'danger', withdrawn: 'neutral', terminated: 'warning',
}

export function StatusBadge({ status }: { status: InstanceStatus }) {
  const { t } = useTranslation()
  return <Tag testID="wf-status" tone={STATUS_TONE[status]}>{t(STATUS_TEXT[status] ?? status)}</Tag>
}

/** 流程的小方块：名字第一个字 + 按名字固定挑一个底色（同一个流程每次颜色一样） */
const TILE = [
  'bg-category-sky-bg text-category-sky',
  'bg-category-emerald-bg text-category-emerald',
  'bg-category-orange-bg text-category-orange',
  'bg-category-violet-bg text-category-violet',
  'bg-category-rose-bg text-category-rose',
  'bg-category-sky-bg text-category-sky',
]

export function Tile({ name, large }: { name: string; large?: boolean }) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  const [bg, ...fg] = TILE[h % TILE.length].split(' ')
  return (
    <View className={`${bg} items-center justify-center rounded-ui-card ${large ? 'size-12' : 'size-9'}`}>
      <Text className={`${fg.join(' ')} font-semibold ${large ? 'text-ui-button' : 'text-ui-body'}`}>{[...name][0] ?? '?'}</Text>
    </View>
  )
}

/* ────────────────────────── 只读表单 ────────────────────────── */

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
}

/**
 * 申请内容（只读）。字段的显示口径照 web `form-renderer.tsx: FieldDisplay`。
 *
 * ⚠️ **空值的字段整行不画。** web 画「—」，但 web 同时按显示条件把不该出现的字段藏掉了
 * （`form-rules.ts`）；移动端没移植那套条件，空字段里分不清「没填」和「条件不成立、本来就不该出现」——
 * 画成「—」会让审批人以为申请人漏填了。必填字段服务端保证有值，不会被这条规则藏掉。
 */
export function FormFields({
  RecordField,
  fields,
  data,
  files,
}: {
  RecordField: React.ComponentType<{ value: unknown }>
  fields: FormField[]
  data: Record<string, unknown>
  files: Record<string, { name: string }>
}) {
  const { t } = useTranslation()
  const shown = fields.filter((f) => f.type === 'description' || !isEmpty(data[f.id]))
  // 名字一次性查回来，不在每一行里各查一遍
  const userIds = shown
    .filter((f) => f.type === 'user')
    .flatMap((f) => (Array.isArray(data[f.id]) ? (data[f.id] as string[]) : [data[f.id] as string]))
  const users = useDirectoryUsersByIds(userIds)
  const depts = useDirectoryDepts(shown.some((f) => f.type === 'dept'))
  const userName = (id: string) => users.data?.find((u) => u.id === id)?.nickname ?? (users.isPending ? '…' : id)
  const deptName = (id: string) => depts.data?.find((d) => d.id === id)?.name ?? (depts.isPending ? '…' : id)

  if (shown.length === 0) return null

  return (
    <View className="bg-card mx-ui-lg rounded-ui-card px-ui-lg py-ui-xs">
      {shown.map((f, i) => (
        <View key={f.id} className={`gap-ui-xs py-ui-md ${i > 0 ? 'border-border border-t' : ''}`} testID={`wf-field-${f.id}`}>
          {f.type === 'description' ? (
            <Text className="text-muted-foreground text-ui-secondary leading-5">{f.content ?? f.label}</Text>
          ) : (
            <>
              <Text className="text-muted-foreground text-ui-secondary">{f.label}</Text>
              {f.type === 'relation' ? (
                f.source === 'my_approved' ? <RecordField value={data[f.id]} /> : <Text>{t('记录来源不可用')}</Text>
              ) : (
                <FieldValue field={f} value={data[f.id]} userName={userName} deptName={deptName} files={files} />
              )}
            </>
          )}
        </View>
      ))}
    </View>
  )
}

/**
 * 单个字段的只读值（表单渲染器里「只能看」的那几个字段用）。名字自己查 —— 一张表单里只读字段不多，
 * 每个各查一次走的是同一份缓存。
 */
export function ReadonlyField({
  field,
  value,
  files,
}: {
  field: FormField
  value: unknown
  files: Record<string, { name: string }>
}) {
  const ids =
    field.type === 'user' && !isEmpty(value) ? (Array.isArray(value) ? (value as string[]) : [value as string]) : []
  const users = useDirectoryUsersByIds(ids)
  const depts = useDirectoryDepts(field.type === 'dept' && !isEmpty(value))
  if (isEmpty(value)) return <Text className="text-muted-foreground text-ui-body">—</Text>
  const userName = (id: string) => users.data?.find((u) => u.id === id)?.nickname ?? (users.isPending ? '…' : id)
  const deptName = (id: string) => depts.data?.find((d) => d.id === id)?.name ?? (depts.isPending ? '…' : id)
  return <FieldValue field={field} value={value} userName={userName} deptName={deptName} files={files} />
}

function plain(field: FormField, value: unknown, userName: (id: string) => string, deptName: (id: string) => string) {
  switch (field.type) {
    case 'select':
      return field.options?.find((o) => o.value === value)?.label ?? String(value)
    case 'multiselect':
      return (value as string[]).map((v) => field.options?.find((o) => o.value === v)?.label ?? v).join('、')
    case 'daterange':
      return (value as string[]).join(' ~ ')
    case 'user':
      return (Array.isArray(value) ? (value as string[]) : [value as string]).map(userName).join('、')
    case 'dept':
      return deptName(value as string)
    default:
      return String(value)
  }
}

function FieldValue({
  field,
  value,
  userName,
  deptName,
  files,
}: {
  field: FormField
  value: unknown
  userName: (id: string) => string
  deptName: (id: string) => string
  files: Record<string, { name: string }>
}) {
  if (field.type === 'attachment') return <Attachments ids={value as string[]} files={files} />
  if (field.type === 'table') {
    // 手机上横向表格读不了：每行展开成一张小卡片，列名在左、值在右
    const cols = field.columns ?? []
    return (
      <View className="gap-ui-sm pt-ui-xs">
        {(value as Record<string, unknown>[]).map((row, i) => (
          <View key={i} className="bg-muted/50 gap-ui-xs rounded-ui-small px-ui-md py-ui-sm">
            {cols.map((c) =>
              isEmpty(row[c.id]) ? null : (
                <View key={c.id} className="flex-row gap-ui-md">
                  <Text className="text-muted-foreground w-20 text-ui-secondary" numberOfLines={1}>
                    {c.label}
                  </Text>
                  <Text className="flex-1 text-ui-secondary">{plain(c, row[c.id], userName, deptName)}</Text>
                </View>
              ),
            )}
          </View>
        ))}
      </View>
    )
  }
  return <Text className="text-ui-body leading-6">{plain(field, value, userName, deptName)}</Text>
}

function Attachments({ ids, files }: { ids: string[]; files: Record<string, { name: string }> }) {
  const { t } = useTranslation()
  const results = useFileDetails(ids)
  const ok = results.flatMap((r) => (r.data ? [r.data] : []))
  const failed = ids.filter((_, i) => results[i]?.isError)
  const pending = results.some((r) => r.isPending)
  return (
    <View className="gap-ui-xs pt-ui-xs">
      {ok.length > 0 ? <AttachmentList files={ok} /> : null}
      {pending ? <ActivityIndicator size="small" className="self-start" /> : null}
      {/* 取不到详情的也要列出来（硬纪律 9）：名字从详情接口的 `files` 里拿，写明没取到 */}
      {failed.map((id) => (
        <Text key={id} className="text-muted-foreground text-ui-secondary">
          {t('{{name}}（没取到这个附件）', { name: files[id]?.name ?? id })}
        </Text>
      ))}
    </View>
  )
}

/* ────────────────────────── 审批进度 ────────────────────────── */

const DOT: Record<TrackState, string> = {
  done: 'bg-ok',
  current: 'bg-primary',
  future: 'bg-border',
  skipped: 'bg-muted-foreground/40',
  rejected: 'bg-destructive',
  withdrawn: 'bg-muted-foreground',
  warn: 'bg-warn',
}

const RESULT: Record<Tone, string> = {
  ok: 'text-ok',
  bad: 'text-action-red',
  muted: 'text-muted-foreground',
  pending: 'text-primary-text',
}

/** 竖向时间轴：圆点 + 连线 + 步骤名 / 标签 / 每个人的结果和意见。条目来自 `lib/workflow-progress.ts` */
export function Progress({ items }: { items: TrackItem[] }) {
  return (
    <View className="bg-card mx-ui-lg rounded-ui-card px-ui-lg py-ui-md">
      {items.map((it, i) => {
        const last = i === items.length - 1
        const faded = it.state === 'future' || it.state === 'skipped'
        return (
          <View key={it.key} className="flex-row gap-ui-md" testID={`wf-track-${it.key}`}>
            <View className="items-center pt-ui-sm">
              <View
                className={`size-2.5 rounded-ui-round ${DOT[it.state]} ${it.state === 'current' ? 'ring-primary/30 ring-4' : ''}`}
              />
              {last ? null : <View className="bg-border mt-ui-xs w-px flex-1" />}
            </View>
            <View className={`flex-1 gap-ui-xs ${last ? '' : 'pb-ui-lg'}`}>
              <View className="flex-row flex-wrap items-center gap-x-ui-sm">
                <Text className={`text-ui-body font-medium ${faded ? 'text-muted-foreground' : ''}`}>{it.title}</Text>
                {it.tag ? <Text className="text-muted-foreground text-ui-caption">{it.tag}</Text> : null}
                {it.time ? (
                  <Text className="text-muted-foreground ml-auto text-ui-caption">{formatDateTime(it.time)}</Text>
                ) : null}
              </View>
              {it.people?.map((p, j) => (
                <View key={j} className="gap-ui-xs">
                  <View className="flex-row flex-wrap items-center gap-x-ui-sm">
                    <Text className={`text-ui-secondary ${faded ? 'text-muted-foreground' : ''}`}>{p.name}</Text>
                    {p.result ? <Text className={`text-ui-secondary ${RESULT[p.result.tone]}`}>{p.result.text}</Text> : null}
                  </View>
                  {p.opinion ? (
                    <Text className="text-muted-foreground bg-muted/60 self-start rounded-ui-small px-ui-sm py-ui-xs text-ui-secondary leading-5">
                      {p.opinion}
                    </Text>
                  ) : null}
                </View>
              ))}
              {it.note ? <Text className="text-muted-foreground text-ui-caption leading-5">{it.note}</Text> : null}
            </View>
          </View>
        )
      })}
    </View>
  )
}

/* ────────────────────────── 选人 ────────────────────────── */

/**
 * 选人弹层（转交 / 抄送 / 加签 / 改办理人）。数据走审批的通讯录接口（只要登录）。
 * `exclude`：不能选的人（发起人、这一步已经有份的人）—— 服务端同样会拒，这里提前拦住只是少一次 409。
 */
export function UserPicker({
  open,
  multiple,
  exclude = [],
  initial = [],
  title,
  onClose,
  onDone,
}: {
  open: boolean
  multiple: boolean
  exclude?: string[]
  initial?: (string | { id: string; name: string })[]
  title: string
  onClose: () => void
  onDone: (users: { id: string; name: string }[]) => void
}) {
  const { t } = useTranslation()
  const [keyword, setKeyword] = React.useState('')
  const debounced = useDebounced(keyword.trim(), 300)
  const changing = keyword.trim() !== debounced
  const q = useDirectoryUsers(debounced)
  // ⚠️ 调用方只在打开时挂载它（`{picking ? <UserPicker … /> : null}`），每次打开都是新的一份状态 ——
  // 不在 effect 里按 `open` 重置（那是 setState-in-effect，多渲染一轮）
  const [picked, setPicked] = React.useState<Map<string, string>>(() =>
    new Map(initial.map((u) => typeof u === 'string' ? [u, u] : [u.id, u.name]))
  )
  const { users, skipPage } = directoryOptions(q.data?.pages, exclude)
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = q
  const canLoad = open && !changing && hasNextPage && !isFetching && !isFetchNextPageError
  React.useEffect(() => {
    if (skipPage && canLoad) void fetchNextPage({ cancelRefetch: false })
  }, [skipPage, canLoad, fetchNextPage, q.data])

  function toggle(id: string, name: string) {
    if (!multiple) {
      onDone([{ id, name }])
      return
    }
    setPicked((prev) => {
      const next = new Map(prev)
      if (next.has(id)) next.delete(id)
      else next.set(id, name)
      return next
    })
  }

  return (
    <Sheet open={open} onClose={onClose} variant="full" testID="wf-picker">
      <View className="flex-1">
        <View className="flex-row items-center gap-ui-md px-ui-lg py-ui-md">
          <Text className="flex-1 text-ui-body font-semibold">{title}</Text>
          {multiple ? (
            <Button
              size="sm"
              disabled={picked.size === 0}
              onPress={() => onDone([...picked].map(([id, name]) => ({ id, name })))}
              testID="wf-picker-done"
            >
              <Text>{picked.size > 0 ? t('确定（{{n}}）', { n: picked.size }) : t('确定')}</Text>
            </Button>
          ) : null}
          <SheetClose onClose={onClose} />
        </View>
        <View className="mx-ui-lg flex-row items-center gap-ui-sm">
          <SearchField
            value={keyword}
            onChange={setKeyword}
            placeholder={t('搜索姓名或账号')}
            autoFocus
            testID="wf-picker-search"
            className="flex-1"
          />
          {changing || q.isFetching ? <ActivityIndicator size="small" /> : null}
        </View>
        {changing ? null : q.error && !q.data ? (
          <View className="items-center gap-ui-sm pt-10">
            <Text className="text-action-red text-ui-secondary">{q.error.message}</Text>
            <Button variant="secondary" size="sm" onPress={() => void q.refetch()}>
              <Text>{t('重试')}</Text>
            </Button>
          </View>
        ) : (
          <FlatList
            key={debounced}
            data={users}
            onEndReachedThreshold={0.3}
            onEndReached={() => {
              if (canLoad) void fetchNextPage({ cancelRefetch: false })
            }}
            ListFooterComponent={hasNextPage && !isFetching ? (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => void fetchNextPage({ cancelRefetch: false })}
                testID={isFetchNextPageError ? 'wf-picker-retry' : 'wf-picker-more'}
              >
                <Text>{isFetchNextPageError ? `${t('加载更多失败')} · ${t('重试')}` : t('加载更多')}</Text>
              </Button>
            ) : null}
            keyExtractor={(u) => u.id}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="px-ui-lg pt-ui-md pb-10"
            ListEmptyComponent={
              q.isPending || hasNextPage ? null : (
                <Text className="text-muted-foreground pt-10 text-center text-ui-secondary">{t('没有匹配的人')}</Text>
              )
            }
            renderItem={({ item, index }) => {
              const on = picked.has(item.id)
              return (
                <Pressable
                  onPress={() => toggle(item.id, item.nickname)}
                  testID={`wf-picker-user-${item.id}`}
                  className={`bg-card active:bg-muted flex-row items-center gap-ui-md px-ui-lg py-ui-md ${index === 0 ? 'rounded-t-ui-card' : 'border-border border-t'} ${index === users.length - 1 ? 'rounded-b-ui-card' : ''}`}
                >
                  <View className="flex-1 gap-ui-xs">
                    <Text className="text-ui-body">{item.nickname}</Text>
                    <Text className="text-muted-foreground text-ui-caption">
                      {[item.username, item.dept_name].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  {on ? <Icon as={CheckIcon} className="text-primary-text size-5" /> : null}
                </Pressable>
              )
            }}
          />
        )}
      </View>
    </Sheet>
  )
}
