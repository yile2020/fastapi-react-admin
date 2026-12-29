import { Input as TaroInput, Text, Textarea as TaroTextarea, View } from '@tarojs/components'
import { Children, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PressRow } from './grouped'
import { Badge, Btn, Chevron, Empty, ErrorBlock, Icon, Sheet, Skeletons, Spinner } from './ui'

export { Group } from './grouped'
export { Avatar, SearchField, Segmented, Sheet } from './ui'
export { toast } from '@/lib/nav'

export function Button(props: Omit<ComponentProps<typeof Btn>, 'variant'> & {
  variant?: 'primary' | 'secondary' | 'reject' | 'danger'
}) {
  return <Btn {...props} />
}

type FieldProps = {
  id?: string
  inline?: boolean
  password?: boolean
  fixed?: boolean
  onConfirm?: () => void
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  maxLength?: number
}

function fieldProps({ id, inline, value, onChange, placeholder, disabled, invalid, maxLength }: FieldProps) {
  return {
    id, value, placeholder, disabled, maxlength: maxLength, placeholderClass: 'placeholder',
    className: [!inline && 'mobile-field', invalid && 'field-invalid', disabled && 'field-disabled'].filter(Boolean).join(' '),
    onInput: (e: { detail: { value: string } }) => onChange(e.detail.value),
  }
}

export function Input(props: FieldProps) {
  const field = fieldProps(props)
  return <TaroInput {...field} password={props.password} onConfirm={props.onConfirm} className={'input ' + field.className} />
}

export function Textarea(props: FieldProps) {
  const field = fieldProps(props)
  return <TaroTextarea {...field} fixed={props.fixed} className={'textarea ' + field.className} />
}

const tones = { neutral: 'muted', primary: 'primary', success: 'ok', warning: 'warn', danger: 'bad' } as const
export function Tag({ tone = 'neutral', children }: PropsWithChildren<{ tone?: keyof typeof tones }>) {
  return <Badge tone={tones[tone]}>{children}</Badge>
}

type RowProps = {
  id?: string
  strong?: boolean
  title: string
  description?: string
  value?: ReactNode
  icon?: string
  arrow?: boolean
  danger?: boolean
  disabled?: boolean
  onClick?: () => void
}

export function ListRow({ strong, title, description, value, icon, arrow, danger, ...press }: RowProps) {
  return (
    <PressRow {...press}>
      {icon && <Icon name={icon} className='row-icon' />}
      <View className='row-main'>
        <View className={danger ? 'danger-text' : ''}>{title}</View>
        {description && <View className='row-sub'>{description}</View>}
      </View>
      {value && <View className={strong ? 'row-value row-value-strong' : 'row-value'}>{value}</View>}
      {arrow && <Chevron />}
    </PressRow>
  )
}

export function ActionBar({ more, children, className = '' }: PropsWithChildren<{ more?: () => void; className?: string }>) {
  const { t } = useTranslation()
  const alone = Children.toArray(children).length === 0
  if (!more && alone) return null
  return (
    <View className='bottom-bar'>
      <View className={'column bottom-bar-body wf-bar ' + className}>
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
  cancelText?: string
  busy?: boolean
  disabled?: boolean
  onConfirm: () => void
  onClose: () => void
}

export function ConfirmActions({ confirmText, cancelText, tone, busy, disabled, onClose, onConfirm }: Confirmation) {
  const { t } = useTranslation()
  return (
    <View className='sheet-actions'>
      <Button id='wf-return' variant='secondary' disabled={busy} onClick={onClose}>{cancelText ?? t('返回')}</Button>
      <Button id='wf-submit' variant={tone === 'danger' ? 'danger' : 'primary'} busy={busy} disabled={disabled} onClick={onConfirm}>
        {confirmText}
      </Button>
    </View>
  )
}

export function ConfirmSheet({ title, hint, children, ...actions }: ComponentProps<typeof Sheet> & Confirmation) {
  return (
    <Sheet title={title} showClose={false} hint={hint} busy={actions.busy} onClose={actions.onClose}>
      {children}
      <ConfirmActions {...actions} />
    </Sheet>
  )
}

type ClickProps = { id?: string; disabled?: boolean; onClick: () => void }

export function IconButton({ id, icon, label, disabled, onClick }: ClickProps & { icon: string; label: string }) {
  return (
    <View
      id={id}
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

export function CheckRow({ title, checked, multiple, description, value, busy, ...click }: Partial<ClickProps> & {
  description?: string
  value?: string
  busy?: boolean
  title: string
  checked: boolean
  multiple?: boolean
}) {
  const shape = multiple ? 'check-select check-multiple' : 'check-select'
  return (
    <PressRow {...click}>
      <View className='row-main'>
        <View>{title}</View>
        {description && <View className='row-sub'>{description}</View>}
      </View>
      {value && <Text className='row-value mono'>{value}</Text>}
      {busy ? <Spinner /> : <View
        aria-role={multiple ? 'checkbox' : 'radio'}
        aria-checked={checked}
        aria-label={title}
        className={checked ? shape + ' check-selected' : shape}
      >
        {checked && (multiple ? <Icon name='check' /> : <View className='check-center' />)}
      </View>}
    </PressRow>
  )
}

export const Separator = () => <View className='mobile-separator' />
export const Skeleton = ({ lines = 3 }: { lines?: number }) => <Skeletons n={lines} />

export function Banner({ tone = 'neutral', title, children, id, className = '' }: PropsWithChildren<{
  title?: string
  id?: string
  className?: string
  tone?: keyof typeof tones
}>) {
  return (
    <View id={id} className={'mobile-banner tone-' + tones[tone] + ' ' + className}>
      {title && <View className='mobile-banner-title'>{title}</View>}
      {children}
    </View>
  )
}

export function StateBlock({ kind, title, message, onRetry, icon = 'inbox' }: {
  icon?: string
  kind: 'empty' | 'error' | 'loading'
  title: string
  message?: string
  onRetry?: () => void
}) {
  if (kind === 'error') return <ErrorBlock title={title} message={message} onRetry={onRetry} />
  if (kind === 'loading') return <View aria-label={title}><Skeleton /></View>
  return <Empty icon={icon} title={title} hint={message} />
}
