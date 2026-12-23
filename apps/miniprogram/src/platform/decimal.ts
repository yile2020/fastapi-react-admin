/** 不用 `type='digit'`：Taro 在 H5 上把它变成 `<input type=number>`，打到「1.」时浏览器给的值是空的 */
export const decimalInput = { type: 'text' as const, nativeProps: { inputMode: 'decimal' } }
