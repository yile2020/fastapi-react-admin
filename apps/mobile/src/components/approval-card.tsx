import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { relativeTime } from '@/lib/datetime'
import type { InboxTab, InstanceRow } from '@/lib/workflow'
import { Tag } from './ui/tag'
import { Text } from './ui/text'
import { ListItem } from './ui/grouped'
import { StatusBadge } from './workflow'

export function ApprovalCard({
  row,
  tab,
  index,
  count,
  onPress,
}: {
  row: InstanceRow
  tab: InboxTab
  index: number
  count: number
  onPress: () => void
}) {
  const { t } = useTranslation()
  // 每个 tab 关心的时间不同：待办看「什么时候到我这」，已办看「我什么时候处理的」，抄送看「什么时候抄给我」
  const at =
    tab === 'todo'
      ? row.arrived_time
      : tab === 'done'
        ? row.handled_time
        : tab === 'cc'
          ? row.cc_time
          : row.created_time
  const unreadCc = tab === 'cc' && !row.read_time

  return (
    // 形状 / 分隔线 / 按下态在 `ListItem` 里；行内是纵向三段，所以把它默认的横排换成竖排
    <ListItem
      index={index}
      count={count}
      onPress={onPress}
      testID={`wf-row-${row.id}`}
      className="flex-col items-stretch gap-ui-sm"
    >
      <View className="flex-row items-center gap-ui-sm">
        {unreadCc ? <View className="bg-primary size-2 rounded-ui-round" /> : null}
        <Text className="flex-1 text-ui-button font-medium" numberOfLines={2}>
          {row.title}
        </Text>
        {row.urgent ? <Tag tone="danger">{t('加急')}</Tag> : null}
        {/* 待办都是「审批中」，挂个徽标是噪音；其余三个 tab 才显示状态 */}
        {tab !== 'todo' ? <StatusBadge status={row.status} /> : null}
      </View>
      {row.summary ? (
        <Text className="text-muted-foreground text-ui-secondary leading-5" numberOfLines={2}>
          {row.summary}
        </Text>
      ) : null}
      <View className="flex-row items-center gap-ui-xs">
        <Text className="text-muted-foreground flex-1 text-ui-caption" numberOfLines={1}>
          {[row.initiator_name, row.definition_name, tab === 'todo' ? row.node_name : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {at ? <Text className="text-muted-foreground text-ui-caption">{relativeTime(at)}</Text> : null}
      </View>
    </ListItem>
  )
}
