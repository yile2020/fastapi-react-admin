import { Text, View } from '@tarojs/components'
import type { PropsWithChildren, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { FormField, TrackItem } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { relativeTime, summaryPairs } from '@/lib/format'
import type { FileDetail } from '@/lib/notices'
import type { InboxTab, InstanceRow, InstanceStatus } from '@/lib/workflow'

import { PressRow } from './grouped'
import { Tag } from './mobile'
import { Dot, Icon, Spinner } from './ui'

export const STATUS_TEXT: Record<InstanceStatus, string> = {
  running: '审批中', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回', terminated: '已终止',
}

export const STATUS_TONE = {
  running: 'primary', approved: 'success', rejected: 'danger', withdrawn: 'neutral', terminated: 'warning',
} as const

export function ApprovalCard({ row, tab, onClick, disabled }: {
  row: InstanceRow
  tab: InboxTab
  onClick: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const times = { todo: row.arrived_time, done: row.handled_time, cc: row.cc_time, initiated: row.created_time }
  const time = times[tab]
  const info = [row.initiator_name, row.definition_name].filter((name) => name && !row.title.includes(name))
  return (
    <PressRow id={'wf-' + row.id} onClick={onClick} disabled={disabled}>
      <View className='item'>
        <View className='item-line'>
          {tab === 'cc' && !row.read_time && <Dot />}
          <Text className='item-title strong ellipsis'>{row.title}</Text>
          {row.urgent && <Tag tone='danger'>{t('加急')}</Tag>}
          {tab !== 'todo' && <Tag tone={STATUS_TONE[row.status]}>{t(STATUS_TEXT[row.status])}</Tag>}
        </View>
        <SummaryLines row={row} />
        <View className='item-foot'>
          <Text className={tab === 'todo' ? 'item-meta item-step ellipsis' : 'item-meta ellipsis'}>
            {tab === 'todo' ? row.node_name : info.join(' · ')}
          </Text>
          {time && <Text className='item-time'>{relativeTime(time)}</Text>}
        </View>
      </View>
    </PressRow>
  )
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

/** 只读的一项。短的一行放完：左边字段名、右边值；长段文字、明细、附件这些值占满整行 */
export function ReadonlyField({ field: f, label, children }: PropsWithChildren<{ field: FormField; label?: ReactNode }>) {
  const wide = f.type === 'textarea' || f.type === 'table' || f.type === 'attachment' || f.type === 'relation'
  return (
    <View id={`field-${f.id}`} className={wide ? 'field-line field-wide' : 'field-line'}>
      <View className='field-name'>{label ?? f.label}</View>
      <View className='field-value'>{children}</View>
    </View>
  )
}

/** 审批进度：竖向时间轴。条目由 `@admin/api` 的 `progressItems` 算，和网页端、移动端同一份 */
export const Progress = ({ items }: { items: TrackItem[] }) => (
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

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

export function AttachmentRow({ file, busy, disabled, onClick }: {
  file: Pick<FileDetail, 'id' | 'original_name' | 'size'>
  busy?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const off = busy || disabled
  return (
    <View id={'file-' + file.id} className={disabled && !busy ? 'file row-disabled' : 'file'}
      hoverClass={off ? 'none' : 'pressed'} onClick={off ? undefined : onClick}>
      <Icon name='paperclip' />
      <Text className='file-name ellipsis'>{file.original_name}</Text>
      {busy ? <Spinner /> : <Text className='file-size'>{size(file.size)}</Text>}
    </View>
  )
}
