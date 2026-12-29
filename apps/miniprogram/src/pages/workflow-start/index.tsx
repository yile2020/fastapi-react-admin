import { Text, View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { Avatar, Group, Skeleton, StateBlock, Tag } from '@/components/mobile'
import { GroupHeader, PressRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Chevron } from '@/components/ui'
import { go } from '@/lib/nav'
import { useRefresh } from '@/lib/refresh'
import { type Definition, useDrafts, useStartable } from '@/lib/workflow-start'

export default function WorkflowStartPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('发起审批')}>
      <Startable />
    </Screen>
  )
}

/** 按分类分组，没分类的排最后 */
function grouped(defs: Definition[]): [string, Definition[]][] {
  const map = new Map<string, Definition[]>()
  for (const d of [...defs].sort((a, b) => a.sort - b.sort)) {
    const k = d.category ?? ''
    map.set(k, [...(map.get(k) ?? []), d])
  }
  return [...map].sort(([a], [b]) => Number(a === '') - Number(b === ''))
}

function Startable() {
  const { t } = useTranslation()
  const q = useStartable()
  // 草稿列表拉失败不挡路：只是少了「草稿」两个字，进去照样会读草稿
  const drafts = useDrafts()
  useRefresh(q, drafts)

  return (
    <View className='column body'>
      {!q.data ? (
        q.isError ? (
          <StateBlock kind='error' title={t('流程列表拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
        ) : (
          <Skeleton lines={3} />
        )
      ) : q.data.length === 0 ? (
        <StateBlock kind='empty' icon='file-check' title={t('没有你能发起的流程')} />
      ) : (
        grouped(q.data).map(([category, defs]) => (
          <View key={category}>
            <GroupHeader>{category || t('其他')}</GroupHeader>
            <Group>
              {defs.map((d) => (
                <PressRow key={d.code} id={`start-${d.code}`} onClick={() => go('workflow-fill', { code: d.code })}>
                  <Avatar name={d.name} small />
                  <View className='item'>
                    <Text className='item-title'>{d.name}</Text>
                    {d.description && <View className='row-sub ellipsis'>{d.description}</View>}
                  </View>
                  {drafts.data?.some((x) => x.code === d.code) && <Tag tone='warning'>{t('草稿')}</Tag>}
                  <Chevron />
                </PressRow>
              ))}
            </Group>
          </View>
        ))
      )}
    </View>
  )
}
