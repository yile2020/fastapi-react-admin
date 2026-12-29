import { Button, Image, Input, PageContainer, Text, View } from '@tarojs/components'
import { type PropsWithChildren, type ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'


const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

/** 图标名见 `scripts/gen-icons.mjs`；颜色用 `className` 给 */
export const Icon = ({ name, className }: { name: string; className?: string }) => (
  <View className={cx('icon', `icon-${name}`, className)} />
)

export const Chevron = () => <Icon name='chevron-right' className='chevron' />
export const Spinner = () => <View className='spinner' />
export const Dot = () => <View className='dot' />

/** 有图出图，没图或图坏了出首字 */
export function Avatar({ name, src, small, size }: { name: string; src?: string | null; small?: boolean; size?: number }) {
  // 记的是「哪个地址坏了」，换了地址自动重新试
  const [broken, setBroken] = useState<string | null>(null)
  const cls = cx('avatar', small && 'avatar-sm')
  const style = size ? { width: size + 'px', height: size + 'px', lineHeight: size + 'px' } : undefined
  if (src && broken !== src) return <Image style={style} className={cls} mode='aspectFill' src={src} onError={() => setBroken(src)} />
  return <View style={style} className={cls}>{(name.trim().slice(0, 1) || '?').toUpperCase()}</View>
}

type Tone = 'primary' | 'ok' | 'bad' | 'warn' | 'muted'
export const Badge = ({ tone = 'muted', children }: PropsWithChildren<{ tone?: Tone }>) => (
  <Text className={`badge tone-${tone}`}>{children}</Text>
)

/** 数字角标，0 不显示 */
export const Count = ({ n }: { n: number }) => (n > 0 ? <Text className='count'>{n > 99 ? '99+' : n}</Text> : null)

export function Btn({
  id,
  variant = 'primary',
  size = 'md',
  disabled,
  busy,
  onClick,
  children,
}: PropsWithChildren<{
  id?: string
  size?: 'md' | 'sm'
  variant?: 'primary' | 'secondary' | 'outline' | 'reject' | 'danger'
  disabled?: boolean
  busy?: boolean
  onClick: () => void
}>) {
  const off = disabled || busy
  const kind = variant === 'secondary' ? 'outline' : variant
  return (
    <Button
      id={id}
      className={cx('btn', 'btn-' + kind, size === 'sm' && 'btn-sm', busy ? 'btn-busy' : disabled && 'btn-disabled')}
      disabled={off}
      hoverClass={off ? 'none' : 'btn-pressed'}
      onClick={() => !off && onClick()}
    >
      {busy && <Spinner />}
      <Text className='btn-label'>{children}</Text>
    </Button>
  )
}

/** 失败要占住位置，不能和「没有数据」长得一样（硬纪律 9） */
export function ErrorBlock({ title, message, onRetry }: { title: string; message?: string; onRetry?: () => void }) {
  const { t } = useTranslation()
  return (
    <View className='error-block'>
      <Icon name='circle-alert' className='bad' />
      <View className='error-text'>
        <View className='error-title'>{title}</View>
        {message && <View className='error-message'>{message}</View>}
      </View>
      {onRetry && (
        <View className='link' hoverClass='pressed' onClick={onRetry}>
          {t('重试')}
        </View>
      )}
    </View>
  )
}

export const Empty = ({ icon, title, hint }: { icon: string; title: string; hint?: string }) => (
  <View className='empty'>
    <Icon name={icon} className='empty-icon' />
    <View>{title}</View>
    {hint && <View className='empty-hint'>{hint}</View>}
  </View>
)

export const Skeletons = ({ n = 3 }: { n?: number }) => (
  <>
    {Array.from({ length: n }, (_, i) => (
      <View key={i} className='skeleton' />
    ))}
  </>
)

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; count?: number }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <View className='segmented'>
      {options.map((o) => (
        <View key={o.value} id={`tab-${o.value}`} className={cx('segment', o.value === value && 'segment-on')} onClick={() => onChange(o.value)}>
          {o.label}
          <Count n={o.count ?? 0} />
        </View>
      ))}
    </View>
  )
}

export function SearchField({ id, disabled, value, placeholder, onChange, maxLength }: { maxLength?: number; id?: string; disabled?: boolean; value: string; placeholder: string; onChange: (v: string) => void }) {
  return (
    <View className='search'>
      <Icon name='search' />
      <Input
        id={id}
        maxlength={maxLength}
        disabled={disabled}
        className='input'
        placeholder={placeholder}
        placeholderClass='placeholder'
        value={value}
        onInput={(e) => onChange(e.detail.value)}
      />
    </View>
  )
}

/** 底部弹出的面板。`busy` 时点遮罩不关 */
export function Sheet({ title, hint, busy, onClose, children, showClose = true }: PropsWithChildren<{
  title: string
  hint?: string
  busy?: boolean
  onClose: () => void
  showClose?: boolean
}>) {
  const { t } = useTranslation()
  const [backKey, resetBack] = useState(0)
  // H5 只拦可取消的同文档返回，不写额外历史记录或干扰正式提交后的路由跳转。
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    const back = (event: Event & { navigationType?: string; destination?: { sameDocument?: boolean }; userInitiated?: boolean }) => {
      if (event.navigationType !== 'traverse' || !event.cancelable || !event.destination?.sameDocument || !event.userInitiated) return
      event.preventDefault()
      if (!busy) onClose()
    }
    navigation?.addEventListener('navigate', back)
    return () => navigation?.removeEventListener('navigate', back)
  }, [busy, onClose])
  return (
    <View id='sheet-mask' className='sheet-mask' catchMove onClick={() => !busy && onClose()}>
      {process.env.TARO_ENV === 'weapp' && (
        <PageContainer key={backKey} show overlay={false} duration={0}
          onAfterLeave={() => busy ? resetBack(key => key + 1) : onClose()} />
      )}
      <View id='sheet' className='sheet column' onClick={(e) => e.stopPropagation()}>
        <View className='sheet-head'>
          <View className='sheet-title'>{title}</View>
          {showClose && (
            <View id='sheet-close' aria-role='button' aria-label={t('关闭')} aria-disabled={busy}
              className={busy ? 'sheet-close muted' : 'sheet-close'} hoverClass={busy ? 'none' : 'pressed'} onClick={() => !busy && onClose()}>
              <Icon name='x' />
            </View>
          )}
        </View>
        {hint && <View className='sheet-hint'>{hint}</View>}
        {children}
      </View>
    </View>
  )
}

/** 翻页列表的底部：翻页失败挂在这里，前面加载好的照常显示 */
export function ListFooter({
  q,
}: {
  q: { isFetchNextPageError: boolean; isFetchingNextPage: boolean; hasNextPage: boolean; fetchNextPage: () => unknown; data?: { pages: unknown[] } }
}): ReactNode {
  const { t } = useTranslation()
  if (q.isFetchNextPageError)
    return (
      <View className='list-footer link' onClick={() => void q.fetchNextPage()}>
        {t('加载更多失败')} · {t('重试')}
      </View>
    )
  if (q.isFetchingNextPage)
    return (
      <View className='list-footer'>
        <Spinner />
      </View>
    )
  // 只有一页也说一声：单据少的时候下面是空的，不说会以为还在加载
  if (!q.hasNextPage) return <View className='list-footer'>{t('没有更多了')}</View>
  return null
}
