import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// 自定义字号默认会被当成文字颜色，合并后只剩最后一个 text-*。
const isMobile = (value: string) => value.startsWith('ui-')
const merge = extendTailwindMerge({
  extend: { theme: { text: [isMobile], radius: [isMobile], spacing: [isMobile] } },
})

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs))
}
