import { Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { type PropsWithChildren, useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { goBack } from '@/lib/nav'
import { boot, useSession } from '@/lib/session'
import { topInset } from '@/platform/insets'

import { BrandTop } from './brand-top'
import { ErrorBlock, Icon, Spinner } from './ui'


/** 推在页签之上的页面都用它：返回 + 居中标题。右上角不放按钮，那里是微信的胶囊 */
export const NavBar = ({ title, onBack = goBack }: { title: string; onBack?: () => void }) => (
  <View className='nav' style={{ paddingTop: `${topInset()}px` }}>
    <View id='nav-back' className='nav-back' hoverClass='pressed' onClick={onBack}>
      <Icon name='chevron-left' className='nav-icon' />
    </View>
    <Text className='nav-title'>{title}</Text>
  </View>
)

/**
 * 所有要登录的页面的外壳：没登录就去登录页，登录完回到这一页；启动时没连上给重试。
 * `title` 不传 = 页签页，自己画品牌头
 */
export function Screen({ title, children, onBack }: PropsWithChildren<{ title?: string; onBack?: () => void }>) {
  const session = useSession()
  const { path, params } = useRouter()

  const anonymous = session.status === 'anonymous'
  useEffect(() => {
    if (!anonymous) return
    // H5 会往 params 里塞自己的时间戳，只带页面自己的参数回来
    const own = Object.entries(params).filter(([k, v]) => v !== undefined && !/stamp/i.test(k))
    const qs = own.map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&')
    const back = `/${path.replace(/^\//, '').split('?')[0]}${qs ? `?${qs}` : ''}`
    void Taro.reLaunch({ url: `/pages/login/index?back=${encodeURIComponent(back)}` })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在变成未登录的那一下跳，路由参数的引用每次都变
  }, [anonymous])

  if (session.status !== 'authed') {
    return (
      <View className='page'>
        {title ? <NavBar title={title} /> : <BrandTop />}
        <SessionPending />
      </View>
    )
  }
  return (
    <View className='page'>
      {title && <NavBar title={title} onBack={onBack} />}
      {children}
    </View>
  )
}

/** 会话还没有结论时的样子，登录页也用 */
export function SessionPending() {
  const { t } = useTranslation()
  const session = useSession()
  if (session.status === 'error') {
    return (
      <View className='column body'>
        <ErrorBlock title={t('启动时没能连上服务器')} message={session.message} onRetry={() => void boot()} />
      </View>
    )
  }
  return (
    <View className='pending'>
      <Spinner />
    </View>
  )
}
