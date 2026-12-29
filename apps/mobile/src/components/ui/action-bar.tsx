import { EllipsisIcon } from 'lucide-react-native'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { mobileTokens } from '@/styles/mobile-tokens'
import { Button } from './button'
import { Icon } from './icon'
import { Text } from './text'

export function ActionBar({
  more,
  testID,
  children,
}: {
  testID?: string
  more?: { onPress: () => void; disabled?: boolean; testID?: string }
  children?: React.ReactNode
}) {
  const { t } = useTranslation()
  const { bottom } = useSafeAreaInsets()
  const actions = React.Children.toArray(children)
  if (!more && !actions.length) return null
  return (
    <View testID={testID}
      className="bg-card border-border border-t-hairline flex-row items-stretch gap-ui-md px-ui-lg pt-ui-sm"
      style={{ paddingBottom: Math.max(mobileTokens.space.sm, bottom) }}
    >
      {more &&
        (actions.length ? (
          <Pressable
            {...more}
            accessibilityLabel={t('更多操作')}
            accessibilityRole="button"
            className="w-ui-more min-h-ui-touch items-center justify-center rounded-ui-small active:bg-action-press"
          >
            <Icon as={EllipsisIcon} />
            <Text className="text-ui-caption" numberOfLines={2}>
              {t('更多')}
            </Text>
          </Pressable>
        ) : (
          <Button {...more} variant="secondary" className="flex-1">
            {t('更多操作')}
          </Button>
        ))}
      {actions}
    </View>
  )
}
