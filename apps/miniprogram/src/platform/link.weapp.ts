import Taro from '@tarojs/taro'

/** 小程序打不开任意网页，只能复制；电话可以直接拨 */
export const openLink = (href: string) => {
  if (/^tel:/i.test(href)) void Taro.makePhoneCall({ phoneNumber: href.slice(4) }).catch(() => {})
  else void Taro.setClipboardData({ data: href.replace(/^mailto:/i, '') })
}

export const previewImage = (url: string) => void Taro.previewImage({ urls: [url] })
