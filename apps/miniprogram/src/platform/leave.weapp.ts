import Taro from '@tarojs/taro'

/** 微信接管侧滑和系统返回。旧基础库仍可使用页面自己的返回确认。 */
export function watchLeave(message: string) {
  if (!Taro.canIUse('enableAlertBeforeUnload') || !Taro.canIUse('disableAlertBeforeUnload')) return
  try {
    Taro.enableAlertBeforeUnload({ message })
  } catch {
    return
  }
  return () => {
    try {
      Taro.disableAlertBeforeUnload({})
    } catch {
      // 页面已销毁或基础库不支持，不能因此阻断导航。
    }
  }
}

export function currentPageKey() {
  const pages = Taro.getCurrentPages()
  return pages[pages.length - 1]
}
