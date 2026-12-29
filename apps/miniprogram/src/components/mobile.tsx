import { Input as TaroInput, Text, Textarea as TaroTextarea, View } from '@tarojs/components'
import { Children, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PressRow } from './grouped'
import { Badge, Btn, Chevron, Icon, Sheet } from './ui'

export { Group } from './grouped'
export { Sheet } from './ui'

export function Button(props: Omit<ComponentProps<typeof Btn>, 'variant'> & {
  variant?: 'primary' | 'secondary' | 'reject' | 'danger'
}) {
  return <Btn {...props} />
}

type FieldProps = {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  maxLength?: number
}

function fieldProps({ value, onChange, placeholder, disabled, invalid, maxLength }: FieldProps) {
  return {
    value, placeholder, disabled, maxlength: maxLength, placeholderClass: 'placeholder',
    className: ['mobile-field', invalid && 'field-invalid', disabled && 'field-disabled'].filter(Boolean).join(' '),
    onInput: (e: { detail: { value: string } }) => onChange(e.detail.value),
  }
}

export function Input(props: FieldProps) {
  const field = fieldProps(props)
  return <TaroInput {...field} className={'input ' + field.className} />
}

export function Textarea(props: FieldProps) {
  const field = fieldProps(props)
  return <TaroTextarea {...field} className={'textarea ' + field.className} />
}

const tones = { neutral: 'muted', primary: 'primary', success: 'ok', warning: 'warn', danger: 'bad' } as const
export function Tag({ tone = 'neutral', children }: PropsWithChildren<{ tone?: keyof typeof tones }>) {
  return <Badge tone={tones[tone]}>{children}</Badge>
}

type RowProps = {
  title: string
  description?: string
  value?: ReactNode
  icon?: string
  arrow?: boolean
  danger?: boolean
  disabled?: boolean
  onClick?: () => void
}

export function ListRow({ title, description, value, icon, arrow, danger, ...press }: RowProps) {
  return (
    <PressRow {...press}>
      {icon && <Icon name={icon} className='row-icon' />}
      <View className='row-main'>
        <View className={danger ? 'danger-text' : ''}>{title}</View>
        {description && <View className='row-sub'>{description}</View>}
      </View>
      {value && <View className='row-value'>{value}</View>}
      {arrow && <Chevron />}
    </PressRow>
  )
}

export function ActionBar({ more, children }: PropsWithChildren<{ more?: () => void }>) {
  const { t } = useTranslation()
  const alone = Children.toArray(children).length === 0
  if (!more && alone) return null
  return (
    <View className='bottom-bar'>
      <View className='column bottom-bar-body wf-bar'>
        {more && (alone ? (
          <Button id='wf-more' variant='secondary' onClick={more}>{t('更多操作')}</Button>
        ) : (
          <View id='wf-more' className='wf-more' hoverClass='btn-pressed' onClick={more}>
            <Icon name='ellipsis' className='fg' />
            <Text>{t('更多')}</Text>
          </View>
        ))}
        {children}
      </View>
    </View>
  )
}

type Confirmation = {
  tone?: 'default' | 'danger'
  confirmText: string
  busy?: boolean
  disabled?: boolean
  onConfirm: () => void
  onClose: () => void
}

export function ConfirmActions({ confirmText, tone, busy, disabled, onClose, onConfirm }: Confirmation) {
  const { t } = useTranslation()
  return (
    <View className='sheet-actions'>
      <Button id='wf-return' variant='secondary' disabled={busy} onClick={onClose}>{t('返回')}</Button>
      <Button id='wf-submit' variant={tone === 'danger' ? 'danger' : 'primary'} busy={busy} disabled={disabled} onClick={onConfirm}>
        {confirmText}
      </Button>
    </View>
  )
}

export function ConfirmSheet({ title, hint, children, ...actions }: ComponentProps<typeof Sheet> & Confirmation) {
  return (
    <Sheet title={title} hint={hint} busy={actions.busy} onClose={actions.onClose}>
      {children}
      <ConfirmActions {...actions} />
    </Sheet>
  )
}
