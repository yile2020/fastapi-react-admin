/** 根浮层和键盘上边界都用 dp。不能减两次 IME，也不能沿用面板初次打开时的高度。 */
export function keyboardInset(frameHeight: number, keyboardTop?: number) {
  if (keyboardTop === undefined || keyboardTop <= 0) return 0
  return Math.max(0, frameHeight - keyboardTop)
}
