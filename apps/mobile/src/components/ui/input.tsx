import { TextInput } from 'react-native'
import { useCSSVariable } from 'uniwind'
import { cn } from '@/lib/utils'
import { mobileTokens } from '@/styles/mobile-tokens'

export type InputProps = Omit<React.ComponentProps<typeof TextInput>, 'onChange'> & {
  onChange?: (value: string) => void
  disabled?: boolean
  invalid?: boolean
  inline?: boolean
}

export function Input({
  className,
  onChange,
  onChangeText,
  disabled,
  editable,
  invalid,
  inline,
  ...props
}: InputProps) {
  const muted = useCSSVariable('--color-muted-foreground')
  const locked = disabled || editable === false
  return (
    <TextInput
      {...props}
      editable={!locked}
      onChangeText={onChange ?? onChangeText}
      placeholderTextColor={typeof muted === 'string' ? muted : undefined}
      className={cn(
        'text-ui-body text-foreground min-h-ui-input min-w-0 py-ui-sm',
        inline ? 'flex-1' : 'bg-card border-input-line rounded-ui-input border px-ui-md',
        invalid && 'border-action-red border',
        locked && 'opacity-50',
        className,
      )}
    />
  )
}

export function Textarea({ style, ...props }: InputProps) {
  return (
    <Input
      {...props}
      multiline
      textAlignVertical="top"
      style={[{ minHeight: mobileTokens.height.input * 2 }, style]}
    />
  )
}
