import Taro from '@tarojs/taro'

export const openLink = (href: string) => {
  // `mailto:` / `tel:` 开新窗口会留下一个空白页
  if (/^https?:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
  else window.location.href = href
}

/** 图片大图 */
export const previewImage = (url: string) => void Taro.previewImage({ urls: [url] })
