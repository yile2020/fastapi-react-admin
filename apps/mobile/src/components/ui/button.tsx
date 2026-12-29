import type { LucideIcon } from 'lucide-react-native'
import * as React from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { useCSSVariable } from 'uniwind'

import { Icon } from './icon'
import { Text, TextClassContext } from './text'
import { cn } from '@/lib/utils'

const variants = {
  primary: ['bg-primary', 'text-primary-foreground', '--color-primary-foreground'],
  secondary: ['bg-muted', 'text-foreground', '--color-foreground'],
  reject: ['bg-muted', 'text-action-red', '--color-action-red'],
  danger: ['bg-action-danger', 'text-primary-foreground', '--color-primary-foreground'],
} as const

type PressProps = Omit<React.ComponentProps<typeof Pressable>, 'children' | 'style'>
export type ButtonProps = PressProps & {
  variant?: keyof typeof variants
  size?: 'md' | 'sm'
  busy?: boolean
  children: React.ReactNode
}

// 外壳负责触摸区。两侧都预留转圈的位置，开始提交时不挤压或移动文字。
export function Button({
  variant = 'primary',
  size = 'md',
  busy = false,
  disabled,
  className,
  children,
  ...props
}: ButtonProps) {
  const small = size === 'sm'
  const [fill, ink, variable] = variants[variant]
  const spinner = useCSSVariable(variable)
  const off = disabled === true && !busy
  const label = cn(
    'shrink text-center font-medium',
    small ? 'text-ui-small-button' : 'text-ui-button',
    off ? 'text-muted-foreground' : ink,
  )
  return (
    <Pressable
      {...props}
      accessibilityRole="button"
      accessibilityState={{ disabled: off || busy, busy }}
      aria-busy={busy}
      disabled={off || busy}
      className={cn('min-h-ui-touch min-w-ui-touch justify-center', className)}
    >
      {({ pressed }) => (
        <View
          className={cn(
            'flex-row items-center justify-center gap-ui-xs overflow-hidden px-ui-xl',
            small ? 'min-h-ui-small rounded-ui-small' : 'grow min-h-ui-button rounded-ui-button',
            off ? 'bg-muted' : fill,
          )}
        >
          {busy && (
            <ActivityIndicator
              size="small"
              className="absolute left-ui-xs"
              color={typeof spinner === 'string' ? spinner : undefined}
            />
          )}
          <TextClassContext.Provider value={label}>
            {typeof children === 'string' || typeof children === 'number' ? (
              <Text numberOfLines={2}>{children}</Text>
            ) : (
              children
            )}
          </TextClassContext.Provider>
          {pressed && !off && !busy && <View pointerEvents="none" className="absolute inset-0 bg-action-press" />}
        </View>
      )}
    </Pressable>
  )
}

export function IconButton({
  icon,
  label,
  disabled,
  className,
  ...props
}: PressProps & { icon: LucideIcon; label: string }) {
  return (
    <Pressable
      {...props}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      className={cn(
        'size-ui-touch items-center justify-center rounded-ui-button active:bg-action-press',
        disabled && 'opacity-50',
        className,
      )}
    >
      <Icon as={icon} />
    </Pressable>
  )
}
