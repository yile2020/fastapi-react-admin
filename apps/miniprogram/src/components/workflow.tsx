import { ScrollView, Text, View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type FormField, isEmpty, type TrackItem } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { useDebounced } from '@/lib/debounce'
import { useDepts, useDirectory, useFiles, useUsersByIds } from '@/lib/workflow'

import { Attachments } from './attachments'
import { Btn, Empty, ErrorBlock, Icon, SearchField, Sheet, Spinner } from './ui'


type Files = Record<string, { name: string }>
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : [v as string])

/**
 * 申请内容（只读）。空值的字段整行不画：分不清「没填」和「显示条件不成立、本来就不该出现」，
 * 画成「—」会让审批人以为申请人漏填了
 */
export function FormFields({ fields, data, files }: { fields: FormField[]; data: Record<string, unknown>; files: Files }) {
  const shown = fields.filter((f) => f.type === 'description' || !isEmpty(data[f.id]))
  // 明细表里也会有人员 / 部门列，一起收上来查
  const cells = shown.flatMap((f): { type: string; value: unknown }[] =>
    f.type === 'table'
      ? (data[f.id] as Record<string, unknown>[]).flatMap((row) => (f.columns ?? []).map((c) => ({ type: c.type, value: row[c.id] })))
      : [{ type: f.type, value: data[f.id] }],
  )
  const users = useUsersByIds([...new Set(cells.filter((c) => c.type === 'user' && !isEmpty(c.value)).flatMap((c) => list(c.value)))])
  const depts = useDepts(cells.some((c) => c.type === 'dept' && !isEmpty(c.value)))
  const userName = (id: string) => users.data?.find((u) => u.id === id)?.nickname ?? (users.isPending ? '…' : id)
  const deptName = (id: string) => depts.data?.find((d) => d.id === id)?.name ?? (depts.isPending ? '…' : id)

  const text = (f: FormField, v: unknown): string => {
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
        return deptName(v as string)
      default:
        return String(v)
    }
  }

  if (shown.length === 0) return null
  return (
    <View className='card'>
      {shown.map((f) => (
        <View key={f.id} id={`field-${f.id}`} className='field'>
          {f.type === 'description' ? (
            <View className='field-label'>{f.content ?? f.label}</View>
          ) : (
            <>
              <View className='field-label'>{f.label}</View>
              {f.type === 'attachment' ? (
                <FileField ids={list(data[f.id])} files={files} />
              ) : f.type === 'table' ? (
                // 手机上横向表格读不了：每行展开成一张小卡片
                (data[f.id] as Record<string, unknown>[]).map((row, i) => (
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
              ) : (
                <Text userSelect className='field-text'>
                  {text(f, data[f.id])}
                </Text>
              )}
            </>
          )}
        </View>
      ))}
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
