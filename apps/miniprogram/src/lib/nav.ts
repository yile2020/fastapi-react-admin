import Taro from '@tarojs/taro'

export const HOME = '/pages/index/index'

/** 雪花 ID 原样当字符串传（硬纪律 6） */
export const go = (page: string, params: Record<string, string> = {}) => {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  void Taro.navigateTo({ url: `/pages/${page}/index${qs ? `?${qs}` : ''}` })
}

/** 直接打开链接 / 刷新之后栈里只有这一页，退不回去就回首页 */
export const goBack = () => {
  if (Taro.getCurrentPages().length > 1) void Taro.navigateBack()
  else void Taro.switchTab({ url: HOME })
}

export const toast = (title: string) => void Taro.showToast({ title, icon: 'none', duration: 2500 })

export const confirmDialog = async (o: { title: string; content: string; confirmText: string; cancelText: string }) =>
  (await Taro.showModal({ ...o, confirmColor: '#ff3b30' })).confirm
