import { View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Avatar, Button, Group, Input } from '@/components/mobile'
import { FieldRow, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Spinner } from '@/components/ui'
import { absoluteUrl, api, errorText } from '@/lib/api'
import { isPickCancelled } from '@/lib/error-text'
import { goBack, toast } from '@/lib/nav'
import { usePerm } from '@/lib/perm'
import { type CurrentUser, reloadMe, useMe } from '@/lib/session'
import { pickImage } from '@/platform/files'

import './index.css'

export default function ProfileEditPage() {
  const { t } = useTranslation()
  const me = useMe()
  return <Screen title={t('编辑资料')}>{me && <Edit me={me} />}</Screen>
}

function Edit({ me }: { me: CurrentUser }) {
  const { t } = useTranslation()
  const perm = usePerm()
  const [nickname, setNickname] = useState(me.nickname)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'avatar' | 'save' | null>(null)

  /** 选图即上传、上传即生效，和网页端、移动端一样 */
  const changeAvatar = async () => {
    const picked = await pickImage().catch((err) => {
      if (!isPickCancelled(err)) toast(errorText(err))
      return null
    })
    if (!picked) return
    setBusy('avatar')
    try {
      // 头像要能直接当图片地址用，所以传到公开目录；拿不到直链就报错，不能存一个打不开的地址
      const saved = await api.sendUpload<{ public_url: string | null }>('/api/v1/sys/files/upload?public=true', picked)
      if (!saved.public_url) throw new Error(t('上传成功但没有拿到直链，请检查后端 /uploads 挂载'))
      await api.PUT('/api/v1/sys/users/me/avatar', { body: { avatar: absoluteUrl(saved.public_url) } })
      await reloadMe()
      toast(t('头像已更新'))
    } catch (err) {
      toast(`${t('头像上传失败')}：${errorText(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    setBusy('save')
    setError(null)
    try {
      await api.PUT('/api/v1/sys/users/me/nickname', { body: { nickname: nickname.trim() } })
      await reloadMe()
      toast(t('资料已保存'))
      goBack()
    } catch (err) {
      setError(errorText(err))
      setBusy(null)
    }
  }

  // 上传接口要 `sys:file:upload`。没权限要说出来，不能让入口悄悄消失（硬纪律 9）
  const canUpload = perm.canWrite('sys:file:upload')
  return (
    <View className='column body'>
      <View className='edit-avatar'>
        <Avatar name={me.nickname || me.username} src={me.avatar} />
        {busy === 'avatar' ? (
          <Spinner />
        ) : canUpload ? (
          <View id='avatar-pick' className='link' onClick={() => busy === null && void changeAvatar()}>
            {t('更换头像')}
          </View>
        ) : (
          <View className='muted edit-note'>
            {perm.known
              ? t('你没有上传文件的权限，换头像请联系管理员')
              : perm.error
                ? t('没能确认上传权限：{{reason}}', { reason: perm.error })
                : t('正在确认上传权限…')}
          </View>
        )}
      </View>
      <Group>
        <FieldRow label={t('昵称')}>
          <Input id='nickname' inline value={nickname} onChange={setNickname} />
        </FieldRow>
      </Group>
      {error && <GroupNote bad>{error}</GroupNote>}
      <View className='actions'>
        <Button
          id='profile-save'
          busy={busy === 'save'}
          disabled={busy !== null || nickname.trim() === '' || nickname.trim() === me.nickname}
          onClick={() => void save()}
        >
          {t('保存')}
        </Button>
      </View>
    </View>
  )
}
