import { Text, View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { relativeTime } from '@/lib/format'
import { type InboxTab, type InstanceRow, STATUS_TEXT, STATUS_TONE } from '@/lib/workflow'

import { PressRow } from './grouped'
import { Badge, Dot } from './ui'
import { SummaryLines } from './workflow'

// 业务组件单独入口，基础组件和沙箱不用加载接口、下载器或登录会话。
export { AttachmentRow } from './attachments'
export { ReadonlyLine as ReadonlyField, Track as Progress } from './workflow'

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
          {row.urgent && <Badge tone='bad'>{t('加急')}</Badge>}
          {tab !== 'todo' && <Badge tone={STATUS_TONE[row.status]}>{t(STATUS_TEXT[row.status])}</Badge>}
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
