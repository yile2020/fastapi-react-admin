/** 整个页面共享一个选择/上传入口，选择器切后台导致的字段重挂不能解除占用。 */
export function uploadGate(update: (count: number) => void) {
  let count = 0
  return (delta: 1 | -1) => {
    if (delta === 1 && count > 0) return false
    count = Math.max(0, count + delta)
    update(count)
    return true
  }
}
