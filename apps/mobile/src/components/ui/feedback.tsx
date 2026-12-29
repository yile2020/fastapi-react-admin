import { useTranslation } from 'react-i18next'
import { ActivityIndicator, View } from 'react-native'
import { Button } from './button'
import { Text } from './text'
import type { Tone } from './tag'
import { cn } from '@/lib/utils'

const colors = {
  neutral: 'text-foreground',
  primary: 'text-primary-text',
  warning: 'text-warn',
  danger: 'text-action-red',
  success: 'text-ok',
}

export function Banner({
  tone = 'neutral',
  title,
  children,
  testID,
}: {
  tone?: Tone
  title: string
  children?: React.ReactNode
  testID?: string
}) {
  return (
    <View className="rounded-ui-card bg-card gap-ui-sm p-ui-lg" testID={testID}>
      <Text className={cn('text-ui-button font-medium', colors[tone])}>{title}</Text>
      {typeof children === 'string' ? (
        <Text className="text-ui-secondary text-muted-foreground">{children}</Text>
      ) : (
        children
      )}
    </View>
  )
}

export function StateBlock({
  kind,
  title,
  message,
  onRetry,
  children,
  testID,
}: {
  kind: 'loading' | 'empty' | 'error'
  title: string
  message?: string
  onRetry?: () => void
  children?: React.ReactNode
  testID?: string
}) {
  const { t } = useTranslation()
  return (
    <View testID={testID} className="items-center gap-ui-sm p-ui-lg" accessibilityLiveRegion="polite">
      {kind === 'loading' && <ActivityIndicator />}
      <Text className={cn('text-center text-ui-button font-medium', kind === 'error' && 'text-action-red')}>
        {title}
      </Text>
      {message && <Text className="text-muted-foreground text-center text-ui-secondary">{message}</Text>}
      {kind === 'error' && onRetry && (
        <Button variant="secondary" size="sm" onPress={onRetry}>
          {t('重试')}
        </Button>
      )}
      {children}
    </View>
  )
}
