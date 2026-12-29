import { Image, Input, Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SESSION_END_MESSAGE, shouldReloadCaptcha } from '@admin/api'

import { BrandTop } from '@/components/brand-top'
import { FieldRow, Group, GroupNote } from '@/components/grouped'
import { SessionPending } from '@/components/screen'
import { Btn, Spinner } from '@/components/ui'
import { api, errorText } from '@/lib/api'
import { HOME } from '@/lib/nav'
import { finishLogin, useSession } from '@/lib/session'

import './index.css'

/** 只认本应用的页面路径。微信给的参数没解过码，H5 给的已经解过 */
function backTo(raw: string | undefined): string {
  const url = raw?.startsWith('%2F') ? decodeURIComponent(raw) : raw
  return url?.startsWith('/pages/') && !url.startsWith('/pages/login/') ? url : HOME
}

export default function LoginPage() {
  const session = useSession()
  const { params } = useRouter()

  const authed = session.status === 'authed'
  const back = backTo(params.back)
  useEffect(() => {
    if (authed) void Taro.reLaunch({ url: back })
  }, [authed, back])

  return (
    <View className='page'>
      {session.status === 'anonymous' ? (
        <LoginForm notice={session.endReason && SESSION_END_MESSAGE[session.endReason]} />
      ) : (
        <>
          <BrandTop />
          <SessionPending />
        </>
      )}
    </View>
  )
}

/** `off` 只留给服务端明确关掉验证码；取不到一律是 `error`，不能把输入框藏掉（硬纪律 9） */
type Captcha =
  | { kind: 'loading' }
  | { kind: 'off' }
  | { kind: 'ready'; uuid: string; image: string }
  | { kind: 'error'; message: string }

function LoginForm({ notice }: { notice: string | null }) {
  const { t } = useTranslation()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [captcha, setCaptcha] = useState<Captcha>({ kind: 'loading' })
  /** 二次验证的第二步。`setup` = 被要求开启但还没绑定，手机上扫不了自己屏幕的码，引导去网页端 */
  const [mfa, setMfa] = useState<{ token: string; setup: boolean } | null>(null)
  const [otp, setOtp] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 取验证码有限流（5 次 / 30 秒），并发的只发一次（硬纪律 10）
  const inFlight = useRef(false)

  const loadCaptcha = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const data = await api.GET('/api/v1/auth/captcha')
      setCaptcha(
        data.is_enabled
          ? { kind: 'ready', uuid: data.uuid, image: `data:image/jpeg;base64,${data.image}` }
          : { kind: 'off' },
      )
      setCode('')
    } catch (err) {
      setCaptcha({ kind: 'error', message: errorText(err) })
    } finally {
      inFlight.current = false
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(loadCaptcha)
  }, [loadCaptcha])

  const canSubmit =
    username.trim() !== '' &&
    password !== '' &&
    captcha.kind !== 'loading' &&
    (captcha.kind !== 'ready' || code.trim() !== '') &&
    !busy

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errorText(err))
      if (!mfa && captcha.kind !== 'off' && shouldReloadCaptcha(err)) void loadCaptcha()
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    // 键盘上的「完成」也走这里，按钮灰着时不能绕过去
    if (!canSubmit) return
    await attempt(async () => {
      const result = await api.POST('/api/v1/auth/login', {
        body: {
          username: username.trim(),
          password,
          uuid: captcha.kind === 'ready' ? captcha.uuid : null,
          captcha: code || null,
          // 🔴 不要改成 'mobile'：那一端同一账号只留 1 个会话，登小程序会把手机 App 踢下线（#447）。
          // 小程序自己的 `miniprogram` 端要先在后端加，加好之前两端都报 web（不限会话数）
          client: 'web',
        },
      })
      if ('mfa_required' in result) setMfa({ token: result.mfa_token, setup: result.mfa_setup })
      else await finishLogin(result.access_token)
    })
  }

  const submitOtp = async () => {
    if (!mfa || otp.trim().length < 6 || busy) return
    await attempt(async () => {
      const result = await api.POST('/api/v1/auth/mfa/verify', { body: { mfa_token: mfa.token, otp: otp.trim() } })
      await finishLogin(result.access_token)
    })
  }

  /** 挑战令牌和图形验证码都是一次性的，退回第一步要重新来 */
  const leaveMfa = () => {
    setMfa(null)
    setOtp('')
    setError(null)
    void loadCaptcha()
  }

  return (
    <>
      <BrandTop hero>
        <Text className='big-title'>{t('登录')}</Text>
      </BrandTop>

      <View className='column body'>
        {mfa?.setup ? (
          <>
            <GroupNote>
              {t('管理员要求这个账号开启二次验证。请先在电脑上用网页登录一次，按提示用认证器扫码绑定；之后在这里输入认证器上的动态码即可登录。')}
            </GroupNote>
            <View className='actions'>
              <Btn variant='outline' onClick={leaveMfa}>
                {t('返回')}
              </Btn>
            </View>
          </>
        ) : mfa ? (
          <>
            <Group>
              <FieldRow label={t('动态码')}>
                <Input
                  id='otp'
                  className='input'
                  placeholder='123456'
                  placeholderClass='placeholder'
                  value={otp}
                  onInput={(e) => setOtp(e.detail.value)}
                  onConfirm={() => void submitOtp()}
                />
              </FieldRow>
            </Group>
            <GroupNote>{t('这个账号开启了二次验证。输入认证器上的 6 位动态码；手机不在身边时可以用一个恢复码。')}</GroupNote>
            {error && <GroupNote bad>{error}</GroupNote>}
            <View className='actions'>
              <Btn id='otp-submit' busy={busy} disabled={otp.trim().length < 6} onClick={() => void submitOtp()}>
                {t('验证')}
              </Btn>
            </View>
            <View className='login-back'>
              <Text className='link' onClick={leaveMfa}>
                {t('返回重新登录')}
              </Text>
            </View>
          </>
        ) : (
          <>
            {notice && <View className='login-notice'>{t(notice)}</View>}
            <Group>
              <FieldRow label={t('用户名')}>
                <Input
                  id='username'
                  className='input'
                  placeholder={t('请输入用户名')}
                  placeholderClass='placeholder'
                  value={username}
                  onInput={(e) => setUsername(e.detail.value)}
                />
              </FieldRow>
              <FieldRow label={t('密码')}>
                <Input
                  id='password'
                  className='input'
                  password
                  placeholder={t('请输入密码')}
                  placeholderClass='placeholder'
                  value={password}
                  onInput={(e) => setPassword(e.detail.value)}
                  onConfirm={() => void submit()}
                />
              </FieldRow>
              {captcha.kind === 'loading' && (
                <FieldRow label={t('验证码')}>
                  <Spinner />
                </FieldRow>
              )}
              {captcha.kind === 'error' && (
                <FieldRow label={t('验证码')}>
                  <Text className='captcha-error'>{captcha.message}</Text>
                  <Text className='link' onClick={() => void loadCaptcha()}>
                    {t('重试')}
                  </Text>
                </FieldRow>
              )}
              {captcha.kind === 'ready' && (
                <FieldRow label={t('验证码')}>
                  <Input id='captcha' className='input' placeholder={t('请输入验证码')} placeholderClass='placeholder' value={code} onInput={(e) => setCode(e.detail.value)} onConfirm={() => void submit()} />
                  <View className='captcha-tap' onClick={() => void loadCaptcha()}>
                    <Image className='captcha' src={captcha.image} />
                  </View>
                </FieldRow>
              )}
            </Group>
            {error && <GroupNote bad>{error}</GroupNote>}
            <View className='actions'>
              <Btn id='login' busy={busy} disabled={!canSubmit} onClick={() => void submit()}>
                {busy ? t('登录中') : t('登录')}
              </Btn>
            </View>
          </>
        )}
      </View>
    </>
  )
}
