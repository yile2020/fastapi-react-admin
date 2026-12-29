import Taro from '@tarojs/taro'

import { t } from '@admin/i18n'

import { toast } from '@/lib/nav'

/** 小程序打不开任意网页，只能复制；电话可以直接拨 */
export const openLink = (href: string) => {
  if (/^tel:/i.test(href)) void Taro.makePhoneCall({ phoneNumber: href.slice(4) }).catch(() => {})
  else void Taro.setClipboardData({ data: href.replace(/^mailto:/i, '') })
}

export const previewImage = (url: string) => void Taro.previewImage({ urls: [url] }).catch(() => toast(t('预览失败')))
