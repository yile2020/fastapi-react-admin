import * as React from 'react'
import { Portal } from '@rn-primitives/portal'
import { XIcon } from 'lucide-react-native'
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { mobileTokens } from '@/styles/mobile-tokens'
import { Text } from './text'
import { Button, IconButton } from './button'
import { keyboardInset } from './sheet-keyboard'

type FrameProps = { testID?: string; children: React.ReactNode; full: boolean }

// PortalHost 位于根布局。Android 的 keyboardDidShow 返回屏幕坐标，窗口可能已经
// 被 adjustResize 缩小。保持测量层不变，只把仍被覆盖的部分从内容可用范围扣除。
function AndroidFrame({ testID, children, full }: FrameProps) {
  const [height, setHeight] = React.useState(0)
  const [top, setTop] = React.useState(() => Keyboard.metrics()?.screenY)
  React.useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => setTop(event.endCoordinates.screenY))
    const hide = Keyboard.addListener('keyboardDidHide', () => setTop(undefined))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return (
    <View
      className="absolute inset-0 z-40"
      testID={testID}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    >
      <View
        testID={top == null ? undefined : 'sheet-keyboard-visible'}
        className={full ? 'flex-1' : 'flex-1 justify-end'}
        style={{ marginBottom: keyboardInset(height, top) }}
      >
        {children}
      </View>
    </View>
  )
}

function Frame({ full, testID, children }: FrameProps) {
  if (Platform.OS === 'android')
    return (
      <AndroidFrame full={full} testID={testID}>
        {children}
      </AndroidFrame>
    )
  if (full)
    return (
      <View testID={testID} className="absolute inset-0 z-40">
        {children}
      </View>
    )
  return (
    <KeyboardAvoidingView behavior="padding" className="absolute inset-0 z-40 justify-end" testID={testID}>
      {children}
    </KeyboardAvoidingView>
  )
}

export function SheetClose({ onClose, busy }: { onClose: () => void; busy?: boolean }) {
  const { t } = useTranslation()
  return <IconButton icon={XIcon} label={t('关闭')} onPress={onClose} disabled={busy} />
}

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
    if (!open || Platform.OS !== 'android') return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) onClose()
      return true
    })
    return () => sub.remove()
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <Portal name={name}>
      <Frame full={variant === 'full'} testID={testID}>
        {variant === 'full' ? (
          <View className="bg-background flex-1" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
            {children}
          </View>
        ) : (
          <>
            <Pressable
              className="absolute inset-0 bg-scrim"
              onPress={() => {
                if (!busy) onClose()
              }}
            />
            <View
              className="bg-card shrink rounded-t-ui-sheet px-ui-lg pt-ui-lg"
              // shrink 从当前可用高度里扣掉顶部安全区，保留整屏遮罩和底部键盘避让。
              style={{ marginTop: insets.top, paddingBottom: Math.max(insets.bottom, mobileTokens.space.lg) }}
            >
              {title || hint || footer ? (
                <ScrollView
                  className="shrink"
                  keyboardShouldPersistTaps="handled"
                  contentContainerClassName="gap-ui-md"
                >
                  {footer ? title && (
                    <Text accessibilityRole="header" className="text-ui-title font-semibold">
                      {title}
                    </Text>
                  ) : (
                    <View className="flex-row items-center justify-end gap-ui-sm">
                      {title && (
                        <Text accessibilityRole="header" className="flex-1 text-ui-title font-semibold">
                          {title}
                        </Text>
                      )}
                      <SheetClose onClose={onClose} busy={busy} />
                    </View>
                  )}
                  {hint && <Text className="text-ui-secondary text-muted-foreground">{hint}</Text>}
                  {children}
                </ScrollView>
              ) : (
                children
              )}
              {footer}
            </View>
          </>
        )}
      </Frame>
    </Portal>
  )
}

export function ConfirmSheet({
  confirmText,
  cancelText,
  tone = 'default',
  busy,
  disabled,
  onConfirm,
  confirmTestID,
  ...props
}: Omit<React.ComponentProps<typeof Sheet>, 'variant' | 'footer'> & {
  tone?: 'default' | 'danger'
  confirmText: string
  cancelText?: string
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
            {cancelText ?? t('返回')}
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
