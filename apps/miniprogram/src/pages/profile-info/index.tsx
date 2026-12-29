import { View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { Button, Group } from '@/components/mobile'
import { GroupHeader, GroupNote, ValueRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { accountKind } from '@/lib/format'
import { go } from '@/lib/nav'
import { useMe } from '@/lib/session'

export default function ProfileInfoPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('个人资料')}>
      <Info />
    </Screen>
  )
}

function Info() {
  const { t } = useTranslation()
  const me = useMe()
  if (!me) return null
  return (
    <View className='column body'>
      <GroupHeader>{t('账号')}</GroupHeader>
      <Group>
        <ValueRow label={t('用户名')} value={me.username} mono />
        <ValueRow label={t('昵称')} value={me.nickname} />
        <ValueRow label={t('账号类型')} value={t(accountKind(me))} />
      </Group>
      <GroupHeader>{t('组织')}</GroupHeader>
      <Group>
        <ValueRow label={t('部门')} value={me.dept} />
        <ValueRow label={t('角色')} value={me.roles.join('、')} />
      </Group>
      <GroupHeader>{t('联系方式')}</GroupHeader>
      <Group>
        <ValueRow label={t('手机号')} value={me.phone} />
        <ValueRow label={t('邮箱')} value={me.email} />
      </Group>
      <GroupNote>{t('手机号和邮箱要收验证码，请在网页端修改。')}</GroupNote>
      <View className='actions'>
        <Button id='profile-edit' onClick={() => go('profile-edit')}>
          {t('编辑资料')}
        </Button>
      </View>
    </View>
  )
}
