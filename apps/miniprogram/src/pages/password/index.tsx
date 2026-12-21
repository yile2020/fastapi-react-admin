import { Input, View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FieldRow, Group, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Btn } from '@/components/ui'
import { api, errorText } from '@/lib/api'
import { toast } from '@/lib/nav'
import { dropSession } from '@/lib/session'

export default function PasswordPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('修改密码')}>
      <Password />
    </Screen>
  )
}

function Password() {
  const { t } = useTranslation()
  const [v, setV] = useState({ old: '', next: '', confirm: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const same = v.next !== '' && v.next === v.old
  const mismatch = v.confirm !== '' && v.next !== v.confirm
  const ready = v.old !== '' && v.next !== '' && v.confirm !== '' && !same && !mismatch

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.PUT('/api/v1/sys/users/me/password', {
        body: { old_password: v.old, new_password: v.next, confirm_password: v.confirm },
      })
      // 改完密码服务端就作废了这个会话，主动回登录页；不收场的话下一个请求会莫名其妙弹回登录
      toast(t('密码已修改，请用新密码登录'))
      dropSession()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  const row = (key: keyof typeof v, label: string) => (
    <FieldRow label={label}>
      <Input id={`pw-${key}`} className='input' password value={v[key]} onInput={(e) => setV((old) => ({ ...old, [key]: e.detail.value }))} />
    </FieldRow>
  )

  return (
    <View className='column body'>
      <Group>
        {row('old', t('当前密码'))}
        {row('next', t('新密码'))}
        {row('confirm', t('确认'))}
      </Group>
      {same ? (
        <GroupNote bad>{t('新密码不能与当前密码相同')}</GroupNote>
      ) : mismatch ? (
        <GroupNote bad>{t('两次输入的新密码不一致')}</GroupNote>
      ) : error ? (
        <GroupNote bad>{error}</GroupNote>
      ) : (
        <GroupNote>{t('服务端有强度与历史密码校验，不合格会在提交时告诉你。')}</GroupNote>
      )}
      <View className='actions'>
        <Btn id='pw-submit' busy={busy} disabled={!ready} onClick={() => void submit()}>
          {t('确认修改')}
        </Btn>
      </View>
    </View>
  )
}
