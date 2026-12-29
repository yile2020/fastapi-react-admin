import { Text, View } from '@tarojs/components'
import type { PropsWithChildren } from 'react'

import { BRAND } from '@/lib/brand'
import { topInset } from '@/platform/insets'


/** 品牌头：淡紫渐变落到页面底色，收着榫卯标记和名字。形状同 `apps/mobile/src/components/brand-top.tsx` */
export function BrandTop({ hero, children }: PropsWithChildren<{ hero?: boolean }>) {
  return (
    <View className={hero ? 'brand-top brand-hero' : 'brand-top'} style={{ paddingTop: `${topInset() + 12}px` }}>
      <View className='column brand-top-body'>
        <View className='brand-line'>
          <View className='tenon' />
          <Text className='mono'>{BRAND.wordmark}</Text>
        </View>
        {children}
      </View>
    </View>
  )
}
