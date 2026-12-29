import * as React from 'react'
import { Portal } from '@rn-primitives/portal'
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { mobileTokens } from '@/styles/mobile-tokens'
import { Text } from './text'
import { Button } from './button'

// 每个 portal 必须有独立名称。提交时遮罩和 Android 返回键都不允许退出。
export function Sheet({
  open = true,
  title,
  hint,
  footer,
  onClose,
  busy,
  variant = 'bottom',
  children,
  testID,
}: {
  open?: boolean
  title?: string
  hint?: string
  footer?: React.ReactNode
  onClose: () => void
  busy?: boolean
  variant?: 'full' | 'bottom'
  children?: React.ReactNode
  testID?: string
}) {
  const insets = useSafeAreaInsets()
  const name = `sheet-${React.useId()}`

  React.useEffect(() => {
    if (!open) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) onClose()
      return true
    })
    return () => sub.remove()
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <Portal name={name}>
      {variant === 'full' ? (
        <View
          className="bg-background absolute inset-0 z-40"
          style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
          testID={testID}
        >
          {children}
        </View>
      ) : (
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          className="absolute inset-0 z-40 justify-end"
          testID={testID}
        >
          <Pressable
            className="absolute inset-0 bg-scrim"
            onPress={() => {
              if (!busy) onClose()
            }}
          />
          <View
            className="bg-card shrink rounded-t-ui-sheet px-ui-lg pt-ui-lg"
            style={{ paddingBottom: Math.max(insets.bottom, mobileTokens.space.lg) }}
          >
            {title || hint || footer ? (
              <ScrollView
                className="shrink"
                keyboardShouldPersistTaps="handled"
                contentContainerClassName="gap-ui-md"
              >
                {title && (
                  <Text accessibilityRole="header" className="text-ui-title font-semibold">
                    {title}
                  </Text>
                )}
                {hint && <Text className="text-ui-secondary text-muted-foreground">{hint}</Text>}
                {children}
              </ScrollView>
            ) : (
              children
            )}
            {footer}
          </View>
        </KeyboardAvoidingView>
      )}
    </Portal>
  )
}

export function ConfirmSheet({
  confirmText,
  tone = 'default',
  busy,
  disabled,
  onConfirm,
  confirmTestID,
  ...props
}: Omit<React.ComponentProps<typeof Sheet>, 'variant' | 'footer'> & {
  tone?: 'default' | 'danger'
  confirmText: string
  disabled?: boolean
  onConfirm: () => void
  confirmTestID?: string
}) {
  const { t } = useTranslation()
  return (
    <Sheet
      {...props}
      busy={busy}
      footer={
        <View className="flex-row gap-ui-md pt-ui-md">
          <Button
            className="flex-1"
            variant="secondary"
            disabled={busy}
            onPress={props.onClose}
            testID={props.testID ? `${props.testID}-cancel` : undefined}
          >
            {t('返回')}
          </Button>
          <Button
            className="flex-1"
            variant={tone === 'danger' ? 'danger' : 'primary'}
            busy={busy}
            disabled={disabled}
            onPress={onConfirm}
            testID={confirmTestID ?? (props.testID ? `${props.testID}-confirm` : undefined)}
          >
            {confirmText}
          </Button>
        </View>
      }
    />
  )
}
