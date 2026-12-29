import * as React from 'react'
import { Text } from './text'
import { mobileTokens } from '@/styles/mobile-tokens'
import { cn } from '@/lib/utils';
import * as AvatarPrimitive from '@rn-primitives/avatar';

function AvatarRoot({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root>) {
  return (
    <AvatarPrimitive.Root
      className={cn('relative flex size-8 shrink-0 overflow-hidden rounded-ui-round', className)}
      {...props}
    />
  );
}

function AvatarImage({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  return <AvatarPrimitive.Image className={cn('aspect-square size-full', className)} {...props} />;
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      className={cn(
        'bg-muted flex size-full flex-row items-center justify-center rounded-ui-round',
        className
      )}
      {...props}
    />
  );
}

export function Avatar({
  name,
  src,
  size = mobileTokens.height.touch,
  testID,
}: {
  name: string
  src?: string | null
  size?: number
  testID?: string
}) {
  const initial = (name.trim().slice(0, 1) || '?').toUpperCase()
  // 按地址记「加载成功」：换了地址就回到未加载，不会拿上一张图的状态冒充新图
  const [loadedSrc, setLoadedSrc] = React.useState<string | null>(null)
  const loaded = !!src && loadedSrc === src
  /*
   * ⚠️ `source` 要按地址记住：原语的 layout effect 依赖 `[props.source]`，每次换新对象都会先置 `error`
   * 再置 `loading`（读 `@rn-primitives/avatar` 源码）。上面的 `setLoadedSrc` 正好在 `onLoad` 之后多触发一次
   * 渲染 → 原语从 `loaded` 退回 `loading`；地址坏掉时父屏每敲一个字都会重挂 `<Image>` 再请求一遍、首字闪一下
   */
  const source = React.useMemo(() => (src ? { uri: src } : undefined), [src])
  return (
    <AvatarRoot alt={name} style={{ width: size, height: size }} testID={testID}>
      {src && source ? (
        <AvatarImage
          // 🔴 `key` 不能省：原语里 `onLoadingStatusChange` 被 `useCallback` 按 `onLoad` 缓存住，
          // 地址变了而组件不重挂的话，回调里的 `src` 还是上一张的（读源码得出，没单独验过）
          key={src}
          source={source}
          onLoadingStatusChange={(s) => setLoadedSrc(s === 'loaded' ? src : null)}
          testID={testID ? `${testID}-${loaded ? 'loaded' : 'image'}` : undefined}
        />
      ) : null}
      <AvatarFallback className="bg-primary-soft" testID={testID ? `${testID}-fallback` : undefined}>
        <Text className="text-primary-text font-semibold" style={{ fontSize: size > mobileTokens.height.button ? mobileTokens.font.title : mobileTokens.font.button }}>
          {initial}
        </Text>
      </AvatarFallback>
    </AvatarRoot>
  )
}
