import { View } from 'react-native'
import { Text } from './text'
import { cn } from '@/lib/utils'

const tones = {
  neutral: ['bg-muted', 'text-muted-foreground'],
  primary: ['bg-primary-soft', 'text-primary-text'],
  success: ['bg-ok/10', 'text-ok'],
  warning: ['bg-warn/10', 'text-warn'],
  danger: ['bg-action-red/10', 'text-action-red'],
}
export type Tone = keyof typeof tones

export function Tag({
  tone = 'neutral',
  children,
  testID,
}: {
  tone?: Tone
  children: React.ReactNode
  testID?: string
}) {
  const [bg, fg] = tones[tone]
  return (
    <View className={cn('rounded-ui-tag px-ui-sm py-ui-xs shrink', bg)} testID={testID}>
      <Text className={cn('text-ui-caption font-medium', fg)} numberOfLines={2}>
        {children}
      </Text>
    </View>
  )
}
