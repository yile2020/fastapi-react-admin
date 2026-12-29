import { ScrollView, Text, View } from '@tarojs/components'
import { type ComponentType, type PropsWithChildren, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type FormData, type FormField, isEmpty, type TrackItem, visibleFormFields } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { useDebounced } from '@/lib/debounce'
import { summaryPairs } from '@/lib/format'
import { type InstanceRow, useDepts, useDirectory, useFiles, useUsersByIds } from '@/lib/workflow'

import { Attachments } from './attachments'
import { Group, GroupHeader, PressRow } from './grouped'
import { Btn, Chevron, Empty, ErrorBlock, Icon, SearchField, Sheet, Spinner } from './ui'


export type Files = Record<string, { name: string }>
type FieldText = (f: FormField, v: unknown) => string
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : [v as string])

/** 只读字段的值 → 文字。人员 / 部门存的是 ID，这里把用到的一次查齐（明细表的列也算） */
export function useFieldText(fields: FormField[], data: FormData): FieldText {
  const cells = fields.flatMap((f): { type: string; value: unknown }[] =>
    f.type === 'table'
      ? ((data[f.id] ?? []) as FormData[]).flatMap((row) => (f.columns ?? []).map((c) => ({ type: c.type, value: row[c.id] })))
      : [{ type: f.type, value: data[f.id] }],
  )
  const users = useUsersByIds([...new Set(cells.filter((c) => c.type === 'user' && !isEmpty(c.value)).flatMap((c) => list(c.value)))])
  const depts = useDepts(cells.some((c) => c.type === 'dept' && !isEmpty(c.value)))
  const userName = (id: string) => users.data?.find((u) => u.id === id)?.nickname ?? (users.isPending ? '…' : id)
  const deptName = (id: string) => depts.data?.find((d) => d.id === id)?.name ?? (depts.isPending ? '…' : id)

  return (f, v) => {
    const option = (x: unknown) => f.options?.find((o) => o.value === x)?.label ?? String(x)
    switch (f.type) {
      case 'select':
        return option(v)
      case 'multiselect':
        return list(v).map(option).join('、')
      case 'daterange':
        return list(v).join(' ~ ')
      case 'user':
        return list(v).map(userName).join('、')
      case 'dept':
        return list(v).map(deptName).join('、')
      default:
        return String(v)
    }
  }
}

/** 列表里的摘要：一项一行，字段名对齐成一列。和发起人同名的那项不画，标题里已经有他了 */
export function SummaryLines({ row: r }: { row: Pick<InstanceRow, 'summary' | 'title' | 'initiator_name'> }) {
  const pairs = summaryPairs(r.summary)
  if (pairs.length === 0) return r.summary ? <View className='item-body clamp-2'>{r.summary}</View> : null
  const shown = pairs.filter((p) => !(p.value === r.initiator_name && r.title.includes(p.value)))
  return (
    <View className='kv-list'>
      {shown.map((p, i) => (
        <View key={i} className='kv'>
          <Text className='kv-label ellipsis'>{p.label}</Text>
          <Text className='kv-value ellipsis'>{p.value}</Text>
        </View>
      ))}
    </View>
  )
}

/** 分组标题。可填和只读长一样 */
export const FormSection = ({ id, children }: PropsWithChildren<{ id: string }>) => (
  <View id={`field-${id}`} className='form-section'>
    {children}
  </View>
)

/** 只读的一项。短的一行放完：左边字段名、右边值；长段文字、明细、附件这些值占满整行 */
export function ReadonlyLine({ field: f, label, children }: PropsWithChildren<{ field: FormField; label?: ReactNode }>) {
  const wide = f.type === 'textarea' || f.type === 'table' || f.type === 'attachment' || f.type === 'relation'
  return (
    <View id={`field-${f.id}`} className={wide ? 'field-line field-wide' : 'field-line'}>
      <View className='field-name'>{label ?? f.label}</View>
      <View className='field-value'>{children}</View>
    </View>
  )
}

/** 一个有值的只读字段 */
export function FieldBody({ field: f, value, text, files }: { field: FormField; value: unknown; text: FieldText; files: Files }) {
  if (f.type === 'attachment') return <FileField ids={list(value)} files={files} />
  // 手机上横向表格读不了：每行展开成一张小卡片
  if (f.type === 'table')
    return (value as FormData[]).map((row, i) => (
      <View key={i} className='field-row'>
        {(f.columns ?? [])
          .filter((c) => !isEmpty(row[c.id]))
          .map((c) => (
            <View key={c.id} className='field-cell'>
              <Text className='field-col'>{c.label}</Text>
              <Text className='field-val'>{text(c, row[c.id])}</Text>
            </View>
          ))}
      </View>
    ))
  return (
    <Text userSelect className='field-text'>
      {text(f, value)}
    </Text>
  )
}

/**
 * 申请内容（只读）。空值的字段整行不画：分不清「没填」和「显示条件不成立、本来就不该出现」，
 * 画成「—」会让审批人以为申请人漏填了
 */
export function FormFields({ fields, data, files, RecordField }: {
  fields: FormField[]
  data: FormData
  files: Files
  RecordField: ComponentType<{ value: unknown }>
}) {
  const { t } = useTranslation()
  // 没值的不画；一组全没值时，那组的标题也不留
  const shown = visibleFormFields({ fields }, new Set(fields.filter((f) => f.type !== 'description' && isEmpty(data[f.id])).map((f) => f.id)))
  const text = useFieldText(shown, data)

  if (shown.length === 0) return null
  return (
    <View className='card'>
      {shown.map((f) =>
        f.type === 'description' ? (
          f.widget === 'section' ? <FormSection key={f.id} id={f.id}>{f.label}</FormSection> : <View key={f.id} className='form-text'>{f.content ?? f.label}</View>
        ) : (
          <ReadonlyLine key={f.id} field={f}>
            {f.type !== 'relation' ? (
              <FieldBody field={f} value={data[f.id]} text={text} files={files} />
            ) : f.source === 'my_approved' ? (
              <RecordField value={data[f.id]} />
            ) : (
              <View className='field-error'>{t('记录来源不可用')}</View>
            )}
          </ReadonlyLine>
        ),
      )}
    </View>
  )
}

function FileField({ ids, files }: { ids: string[]; files: Files }) {
  const { t } = useTranslation()
  const results = useFiles(ids)
  return (
    <>
      <Attachments files={results.flatMap((r) => (r.data ? [r.data] : []))} />
      {results.some((r) => r.isPending) && <Spinner />}
      {ids
        .filter((_, i) => results[i]?.isError)
        .map((id) => (
          <View key={id} className='field-label'>
            {t('{{name}}（没取到这个附件）', { name: files[id]?.name ?? id })}
          </View>
        ))}
    </>
  )
}

/** 发起人自选审批人的那几步 */
export function PickNodes({
  nodes,
  picks,
  errors,
  onChange,
}: {
  nodes: { id: string; name: string }[]
  picks: Record<string, string[]>
  errors?: Record<string, string>
  onChange: (id: string, users: string[]) => void
}) {
  const { t } = useTranslation()
  const [node, setNode] = useState<{ id: string; name: string } | null>(null)
  const users = useUsersByIds([...new Set(Object.values(picks).flat())])
  const named = (ids: string[] = []) => ids.map((id) => ({ id, name: users.data?.find((u) => u.id === id)?.nickname ?? '…' }))
  if (nodes.length === 0) return null
  return (
    <>
      <GroupHeader>{t('选择审批人')}</GroupHeader>
      <Group>
        {nodes.map((n) => (
          <PressRow key={n.id} id={`wf-select-${n.id}`} onClick={() => setNode(n)}>
            <View className='row-main'>
              <View>{n.name}</View>
              {errors?.[n.id] && <View className='field-error'>{errors[n.id]}</View>}
            </View>
            <View className='row-value'>{named(picks[n.id]).map((u) => u.name).join('、') || t('去选择')}</View>
            <Chevron />
          </PressRow>
        ))}
      </Group>
      {node && (
        <UserPicker
          title={t('{{node}}：选择审批人', { node: node.name })}
          multiple
          exclude={[]}
          initial={named(picks[node.id])}
          onClose={() => setNode(null)}
          onDone={(us) => {
            onChange(node.id, us.map((u) => u.id))
            setNode(null)
          }}
        />
      )}
    </>
  )
}

/** 审批进度：竖向时间轴。条目由 `@admin/api` 的 `progressItems` 算，和网页端、移动端同一份 */
export const Track = ({ items }: { items: TrackItem[] }) => (
  <View className='card'>
    {items.map((it) => (
      <View key={it.key} className={it.state === 'future' || it.state === 'skipped' ? 'step step-faded' : 'step'}>
        <View className='step-rail'>
          <View className={`step-dot step-${it.state}`} />
          <View className='step-line' />
        </View>
        <View className='step-body'>
          <View className='item-line'>
            <Text className='step-title'>{it.title}</Text>
            {it.tag && <Text className='step-tag'>{it.tag}</Text>}
          </View>
          {it.time && <View className='step-time'>{formatDateTime(it.time)}</View>}
          {it.people?.map((p, i) => (
            <View key={i} className='step-person'>
              <Text>{p.name}</Text>
              {p.result && <Text className={`step-result result-${p.result.tone}`}>{p.result.text}</Text>}
              {p.opinion && <View className='step-opinion'>{p.opinion}</View>}
            </View>
          ))}
          {it.note && <View className='step-time'>{it.note}</View>}
        </View>
      </View>
    ))}
  </View>
)

export type Picked = { id: string; name: string }

/** 选人。单选点一下就定，多选要点「确定」 */
export function UserPicker({
  title,
  multiple,
  exclude,
  initial,
  onClose,
  onDone,
}: {
  title: string
  multiple: boolean
  exclude: string[]
  initial: Picked[]
  onClose: () => void
  onDone: (users: Picked[]) => void
}) {
  const { t } = useTranslation()
  const [keyword, setKeyword] = useState('')
  const [picked, setPicked] = useState(initial)
  const q = useDirectory(useDebounced(keyword))
  const users = q.data?.filter((u) => !exclude.includes(u.id))

  const toggle = (u: Picked) => {
    if (!multiple) return onDone([u])
    setPicked((old) => (old.some((x) => x.id === u.id) ? old.filter((x) => x.id !== u.id) : [...old, u]))
  }

  return (
    <Sheet title={title} onClose={onClose}>
      <View className='picker-search'>
        <SearchField id='picker-search' value={keyword} placeholder={t('搜索姓名或账号')} onChange={setKeyword} />
      </View>
      <ScrollView scrollY className='picker-list'>
        {!users ? (
          q.isError ? (
            <ErrorBlock title={t('用户拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
          ) : (
            <Spinner />
          )
        ) : users.length === 0 ? (
          <Empty icon='users' title={t('没有匹配的人')} />
        ) : (
          users.map((u) => (
            <View key={u.id} id={`pick-${u.id}`} className='picker-row' hoverClass='pressed' onClick={() => toggle({ id: u.id, name: u.nickname })}>
              <View className='item'>
                <View>{u.nickname}</View>
                <View className='row-sub'>{[u.username, u.dept_name].filter(Boolean).join(' · ')}</View>
              </View>
              {picked.some((x) => x.id === u.id) && <Icon name='check' className='on' />}
            </View>
          ))
        )}
      </ScrollView>
      {multiple && (
        <View className='sheet-actions'>
          <Btn id='picker-done' disabled={picked.length === 0} onClick={() => onDone(picked)}>
            {picked.length > 0 ? t('确定（{{n}}）', { n: picked.length }) : t('确定')}
          </Btn>
        </View>
      )}
    </Sheet>
  )
}
