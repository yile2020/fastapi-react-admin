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

/** 选中的一个文件。上传要在 `upload` 的回调里做：小程序那份会先放一份临时拷贝，传完就删 */
export type PickedFile = { name: string; upload: <T>(send: (body: UploadBody) => Promise<T>) => Promise<T> }

/** 选文件，可多选；取消返回空数组 */
export const pickFiles = () =>
  new Promise<PickedFile[]>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.oncancel = () => resolve([])
    input.onchange = () =>
      resolve(
        [...(input.files ?? [])].map((file) => ({
          name: file.name,
          upload: (send) => {
            const form = new FormData()
            form.append('file', file)
            return send(form)
          },
        })),
      )
    input.click()
  })

/** 浏览器里直接交给下载 */
export async function openFile(data: ArrayBuffer, name: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([data]))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
