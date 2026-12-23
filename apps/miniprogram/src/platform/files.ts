import Taro from '@tarojs/taro'

import type { UploadBody } from '@admin/api'

export async function pickImage(): Promise<UploadBody> {
  const { tempFiles } = await Taro.chooseImage({ count: 1 })
  const picked = tempFiles[0] as { originalFileObj?: File } | undefined
  if (!picked?.originalFileObj) throw new Error('没有选中文件')
  const form = new FormData()
  form.append('file', picked.originalFileObj)
  return form
}

/** 浏览器里直接交给下载 */
export async function openFile(data: ArrayBuffer, name: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([data]))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
