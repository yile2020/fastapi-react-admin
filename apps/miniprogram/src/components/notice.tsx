import { Text, View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { NOTICE_LEVEL } from '@/lib/notices'

import { Tag } from './mobile'
import { Icon } from './ui'


/** 📎 附件数 */
export const FileCount = ({ n }: { n?: number | null }) =>
  n ? (
    <View className='file-count'>
      <Icon name='paperclip' className='icon-xs' />
      <Text>{n}</Text>
    </View>
  ) : null

/** 置顶 · 级别 · 附件数。都没有就不占一行 */
export function NoticeMeta({ n }: { n: { pinned: boolean; level: number; attachment_count: number } }) {
  const { t } = useTranslation()
  const level = NOTICE_LEVEL[n.level]
  if (!n.pinned && !level && !n.attachment_count) return null
  return (
    <View className='notice-meta'>
      {n.pinned && (
        <View className='file-count'>
          <Icon name='pin' className='icon-xs' />
          <Text>{t('置顶')}</Text>
        </View>
      )}
      {level && <Tag tone={n.level >= 2 ? 'danger' : 'neutral'}>{t(level)}</Tag>}
      <FileCount n={n.attachment_count} />
    </View>
  )
}
