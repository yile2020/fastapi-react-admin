/** 浏览器里 react-query 自己听 `visibilitychange`，不用接。形状同 `focus.weapp.ts` */
export const watchFocus: (onChange: (focused: boolean) => void) => void = () => {}
