import { Text, View } from '@tarojs/components'
import type { PropsWithChildren, ReactNode } from 'react'

import { Chevron, Icon } from './ui'


/** iOS 分组列表，形状和尺寸同 `apps/mobile/src/components/grouped.tsx` */
export const GroupHeader = ({ children, extra }: PropsWithChildren<{ extra?: ReactNode }>) => (
  <View className='group-header'>
    <Text>{children}</Text>
    {extra}
  </View>
)

export function Group({ title, footer, children }: PropsWithChildren<{ title?: ReactNode; footer?: ReactNode }>) {
  return (
    <>
      {title && <GroupHeader>{title}</GroupHeader>}
      <View className='group'>{children}</View>
      {footer && <GroupNote>{footer}</GroupNote>}
    </>
  )
}

export const GroupNote = ({ children, bad }: PropsWithChildren<{ bad?: boolean }>) => (
  <View className={bad ? 'group-note bad' : 'group-note'}>{children}</View>
)

/** 表单的一行：左标签右输入 */
export const FieldRow = ({ label, children }: PropsWithChildren<{ label: string }>) => (
  <View className='row row-field'>
    <Text className='row-label'>{label}</Text>
    {children}
  </View>
)

/** 只读的一行：左标签右值，空值画「—」 */
export const ValueRow = ({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) => (
  <View className='row'>
    <Text className='row-label'>{label}</Text>
    <View className={mono ? 'row-value row-value-long mono' : 'row-value row-value-long'}>{value?.trim() ? value : '—'}</View>
  </View>
)

type PressProps = { id?: string; disabled?: boolean; onClick?: () => void }

/** 可点的一行。`View` 没有 disabled，禁用时不挂点击、也没有按下效果 */
export function PressRow({ id, disabled, onClick, onLongPress, children }: PropsWithChildren<PressProps & { onLongPress?: () => void }>) {
  return (
    <View
      id={id}
      className={disabled ? 'row row-disabled' : 'row'}
      hoverClass={disabled || (!onClick && !onLongPress) ? 'none' : 'row-active'}
      onClick={disabled ? undefined : onClick}
      onLongPress={onLongPress}
    >
      {children}
    </View>
  )
}

/** 最常见的入口行：图标 · 文字 · 右侧的值 · 箭头。图标永远单色，状态写在值上 */
export function LinkRow({ icon, label, value, strong, ...press }: PressProps & { icon?: string; label: string; value?: ReactNode; strong?: boolean }) {
  return (
    <PressRow {...press}>
      {icon && <Icon name={icon} className='row-icon' />}
      <Text className='row-main'>{label}</Text>
      {value && <View className={strong ? 'row-value row-value-strong' : 'row-value'}>{value}</View>}
      <Chevron />
    </PressRow>
  )
}

/** 单选的一行，选中打勾 */
export function CheckRow({ label, hint, checked, busy, extra, ...press }: PressProps & { label: string; hint?: string; checked: boolean; busy?: boolean; extra?: string }) {
  return (
    <PressRow {...press}>
      <View className='row-main'>
        <View>{label}</View>
        {hint && <View className='row-sub'>{hint}</View>}
      </View>
      {extra && <Text className='row-value mono'>{extra}</Text>}
      {busy ? <View className='spinner' /> : checked ? <Icon name='check' className='on' /> : null}
    </PressRow>
  )
}

/** 破坏性动作：居中红字，不带图标 */
export const DangerRow = ({ label, ...press }: PressProps & { label: string }) => (
  <PressRow {...press}>
    <View className='row-danger'>{label}</View>
  </PressRow>
)
