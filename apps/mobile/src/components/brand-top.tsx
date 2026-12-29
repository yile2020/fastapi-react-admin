import { LinearGradient } from 'expo-linear-gradient'
import * as React from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useUniwind } from 'uniwind'
import { mobileTokens } from '@/styles/mobile-tokens'

import { TenonMark } from '@/components/tenon-mark'
import { Text } from '@/components/ui/text'
import { BRAND } from '@/lib/brand'

/**
 * 品牌头 —— 顶部一块淡紫渐变，收着榫卯标记 + wordmark，下面接屏内容。
 *
 * 这是选定风格（iOS 分组 · V2「品牌头」）里唯一的品牌表达：**不铺满、不饱和**，
 * 只是把页面顶端往品牌色偏一点点，让人看出「这是我们的产品」而不是系统设置。
 *
 * 🔴 渐变的落点必须是**页面底色本身**（`--color-background`），不是白色 ——
 * 不然渐变结束处会有一道可见的接缝。所以两个色标都从令牌取。
 *
 * ⚠️ 深色下不加紫（`from` 直接给页面底色）：iOS 深色分组的页面是纯黑，
 * 在纯黑上叠一层紫会显脏，而且分组块本身已经把层级说清楚了。
 */
export function BrandTop({ children }: { children?: React.ReactNode }) {
  const insets = useSafeAreaInsets()
  const { theme } = useUniwind()
  const { background, brandTint, brandMark } = theme === 'dark' ? mobileTokens.dark : mobileTokens.light
  const { space } = mobileTokens

  return (
    <LinearGradient
      colors={[brandTint, background]}
      style={{ paddingTop: insets.top + space.sm, paddingBottom: space.md, paddingHorizontal: space.lg, gap: space.md }}
    >
      <View className="flex-row items-center gap-ui-sm">
        <TenonMark size={space.lg} color={brandMark} />
        <Text className="text-muted-foreground font-mono text-ui-caption">{BRAND.wordmark}</Text>
      </View>
      {children}
    </LinearGradient>
  )
}
