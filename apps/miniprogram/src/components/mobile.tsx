import { Input as TaroInput, Text, Textarea as TaroTextarea, View } from '@tarojs/components'
import { Children, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PressRow } from './grouped'
import { Badge, Btn, Chevron, Empty, ErrorBlock, Icon, Sheet, Skeletons } from './ui'

export { Group } from './grouped'
export { Avatar, SearchField, Segmented, Sheet } from './ui'
export { toast } from '@/lib/nav'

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

type ClickProps = { disabled?: boolean; onClick: () => void }

export function IconButton({ icon, label, disabled, onClick }: ClickProps & { icon: string; label: string }) {
  return (
    <View
      aria-role='button'
      aria-label={label}
      aria-disabled={disabled}
      className={disabled ? 'icon-button row-disabled' : 'icon-button'}
      hoverClass={disabled ? 'none' : 'btn-pressed'}
      onClick={disabled ? undefined : onClick}
    >
      <Icon name={icon} />
    </View>
  )
}

export function CheckRow({ title, checked, multiple, ...click }: ClickProps & {
  title: string
  checked: boolean
  multiple?: boolean
}) {
  const shape = multiple ? 'check-select check-multiple' : 'check-select'
  return (
    <PressRow {...click}>
      <View className='row-main'>{title}</View>
      <View
        aria-role={multiple ? 'checkbox' : 'radio'}
        aria-checked={checked}
        aria-label={title}
        className={checked ? shape + ' check-selected' : shape}
      >
        {checked && (multiple ? <Icon name='check' /> : <View className='check-center' />)}
      </View>
    </PressRow>
  )
}

export const Separator = () => <View className='mobile-separator' />
export const Skeleton = ({ lines = 3 }: { lines?: number }) => <Skeletons n={lines} />

export function Banner({ tone = 'neutral', title, children }: PropsWithChildren<{
  title: string
  tone?: keyof typeof tones
}>) {
  return (
    <View className={'mobile-banner tone-' + tones[tone]}>
      <View className='mobile-banner-title'>{title}</View>
      {children}
    </View>
  )
}

export function StateBlock({ kind, title, message, onRetry }: {
  kind: 'empty' | 'error' | 'loading'
  title: string
  message?: string
  onRetry?: () => void
}) {
  if (kind === 'error') return <ErrorBlock title={title} message={message} onRetry={onRetry} />
  if (kind === 'loading') return <View aria-label={title}><Skeleton /></View>
  return <Empty icon='inbox' title={title} hint={message} />
}
