import type * as React from 'react'

import { cn } from '@admin/ui/lib/utils'

/** 默认单列约束最小宽度，避免不换行的卡片内容撑开窄屏。 */
export function CardGrid({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('grid grid-cols-1 gap-(--app-block-gap)', className)} {...props} />
}
