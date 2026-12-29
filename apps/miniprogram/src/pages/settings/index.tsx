import { View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { changeLanguage, LANGUAGES } from '@admin/i18n'

import { CheckRow, Group, ListRow } from '@/components/mobile'
import { GroupHeader, GroupNote, ValueRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { BRAND } from '@/lib/brand'
import { go } from '@/lib/nav'
import { useMe } from '@/lib/session'

export default function SettingsPage() {
  const { t, i18n } = useTranslation()
  const me = useMe()
  return (
    <Screen title={t('设置')}>
      <View className='column body'>
        <GroupHeader>{t('语言')}</GroupHeader>
        <Group>
          {/* 语言名不翻译：切错了语言，也要认得出自己那一项 */}
          {LANGUAGES.map((l) => (
            <CheckRow key={l.value} id={`lang-${l.value}`} title={l.label} checked={i18n.language === l.value} onClick={() => void changeLanguage(l.value)} />
          ))}
        </Group>
        <GroupHeader>{t('显示时区')}</GroupHeader>
        <Group>
          <ListRow arrow id='settings-timezone' title={t('时区')} value={me?.timezone} onClick={() => go('timezone')} />
        </Group>
        <GroupNote>{t('影响所有时间的显示。这是账号级设置，和 web 端共用一份。')}</GroupNote>
        <GroupHeader>{t('关于')}</GroupHeader>
        <Group>
          <ValueRow label={t('技术栈')} value={BRAND.stack.join(' · ')} mono />
        </Group>
      </View>
    </Screen>
  )
}
