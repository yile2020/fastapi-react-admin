import Taro from '@tarojs/taro'

/** 自定义导航栏的页面从屏幕最顶上开始画，要自己让出状态栏 */
export const topInset = () => Taro.getWindowInfo().statusBarHeight ?? 0
