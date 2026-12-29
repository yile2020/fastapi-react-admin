import { history } from '@tarojs/router'

/** H5 的 hash 路由。block 会恢复原位置，放弃时解除阻拦并重放原导航。 */
export function watchLeave(_message: string, ask: (resume: () => void) => void) {
  const unblock = history.block(transition => {
    if (transition.action === 'POP') ask(() => transition.retry())
    else {
      unblock()
      transition.retry()
    }
  })
  return unblock
}

// H5 的 getCurrentPages 每次都会复制页面对象。同一地址重新入栈也会得到新的 key。
export function currentPageKey() {
  return history.location.key
}
