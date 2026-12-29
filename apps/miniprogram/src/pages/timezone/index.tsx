import { View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CheckRow, Group } from '@/components/mobile'
import { GroupHeader, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { api, errorText } from '@/lib/api'
import { reloadMe, useMe } from '@/lib/session'

/** 给列表不给输入框：时区名手输最容易错。`label` 是 key */
const ZONES = [
  { id: 'Asia/Shanghai', label: '中国标准时间', offset: 'UTC+8' },
  { id: 'Asia/Hong_Kong', label: '香港', offset: 'UTC+8' },
  { id: 'Asia/Taipei', label: '台北', offset: 'UTC+8' },
  { id: 'Asia/Tokyo', label: '东京', offset: 'UTC+9' },
  { id: 'Asia/Singapore', label: '新加坡', offset: 'UTC+8' },
  { id: 'Asia/Dubai', label: '迪拜', offset: 'UTC+4' },
  { id: 'Europe/London', label: '伦敦', offset: 'UTC+0/+1' },
  { id: 'Europe/Paris', label: '巴黎', offset: 'UTC+1/+2' },
  { id: 'America/New_York', label: '纽约', offset: 'UTC−5/−4' },
  { id: 'America/Los_Angeles', label: '洛杉矶', offset: 'UTC−8/−7' },
  { id: 'UTC', label: '协调世界时', offset: 'UTC+0' },
]

export default function TimezonePage() {
  const { t } = useTranslation()
  const current = useMe()?.timezone
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const pick = async (id: string) => {
    if (id === current) return
    setSaving(id)
    setError(null)
    try {
      await api.PUT('/api/v1/sys/users/me/timezone', { body: { timezone: id } })
      await reloadMe()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(null)
    }
  }

  return (
    <Screen title={t('时区')}>
      <View className='column body'>
        {error && <GroupNote bad>{`${t('没保存成功')}：${error}`}</GroupNote>}
        {current && !ZONES.some((z) => z.id === current) && (
          <>
            <GroupHeader>{t('当前')}</GroupHeader>
            <Group>
              <CheckRow title={current} checked />
            </Group>
            <GroupNote>{t('这个时区不在下面的常用列表里，是在 web 端设置的。')}</GroupNote>
          </>
        )}
        <GroupHeader>{t('常用时区')}</GroupHeader>
        <Group>
          {ZONES.map((z) => (
            <CheckRow
              key={z.id}
              id={`tz-${z.id}`}
              title={t(z.label)}
              description={z.id}
              value={z.offset}
              checked={z.id === current}
              busy={z.id === saving}
              disabled={saving !== null}
              onClick={() => void pick(z.id)}
            />
          ))}
        </Group>
      </View>
    </Screen>
  )
}
