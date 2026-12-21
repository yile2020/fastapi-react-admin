import { View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BrandTop } from '@/components/brand-top'
import { DangerRow, Group, GroupHeader, LinkRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { useTabBar } from '@/components/tab-bar'
import { Avatar, Chevron } from '@/components/ui'
import { errorText } from '@/lib/api'
import { accountKind } from '@/lib/format'
import { confirmDialog, go, toast } from '@/lib/nav'
import { useRefresh } from '@/lib/refresh'
import { logout, reloadMe, useMe } from '@/lib/session'

import './index.css'

const me$ = { refetch: () => reloadMe().then(() => ({}), () => ({ isError: true })) }

export default function MePage() {
  return (
    <Screen>
      <Me />
    </Screen>
  )
}

function Me() {
  const { t } = useTranslation()
  const me = useMe()
  const [leaving, setLeaving] = useState(false)
  useTabBar()
  useRefresh(me$)
  if (!me) return null
  const name = me.nickname || me.username

  const leave = async () => {
    const ok = await confirmDialog({
      title: t('退出登录'),
      content: t('下次进来要重新输入账号密码。'),
      confirmText: t('退出'),
      cancelText: t('取消'),
    })
    if (!ok) return
    setLeaving(true)
    try {
      await logout()
    } catch (err) {
      toast(errorText(err))
      setLeaving(false)
    }
  }

  return (
    <>
      <BrandTop>
        <View id='me-header' className='me' hoverClass='pressed' onClick={() => go('profile-info')}>
          <Avatar name={name} src={me.avatar} />
          <View className='me-text'>
            <View className='me-name ellipsis'>{name}</View>
            <View className='me-sub mono ellipsis'>
              @{me.username} · {t(accountKind(me))}
            </View>
          </View>
          <Chevron />
        </View>
      </BrandTop>
      <View className='column body'>
        <GroupHeader>{t('安全')}</GroupHeader>
        <Group>
          <LinkRow id='me-password' icon='key-round' label={t('修改密码')} onClick={() => go('password')} />
        </Group>
        <View className='me-gap' />
        <Group>
          <LinkRow id='me-settings' icon='settings' label={t('设置')} onClick={() => go('settings')} />
        </Group>
        <View className='me-gap' />
        <Group>
          <DangerRow id='logout' disabled={leaving} onClick={() => void leave()} label={t('退出登录')} />
        </Group>
      </View>
    </>
  )
}
