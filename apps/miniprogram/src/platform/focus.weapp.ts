import Taro from '@tarojs/taro'

/** 小程序没有 `visibilitychange`，切回前台要自己告诉 react-query */
export const watchFocus = (onChange: (focused: boolean) => void) => {
  Taro.onAppShow(() => onChange(true))
  Taro.onAppHide(() => onChange(false))
}
