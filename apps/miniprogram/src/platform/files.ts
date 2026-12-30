import Taro from '@tarojs/taro'

import { PHOTO_LIMIT, photoFormat, photoName, type UploadBody } from '@admin/api'
import { t } from '@admin/i18n'

export async function pickImage(): Promise<UploadBody> {
  const { tempFiles } = await Taro.chooseImage({ count: 1 })
  const picked = tempFiles[0] as { originalFileObj?: File } | undefined
  if (!picked?.originalFileObj) throw new Error(t('没有选中文件'))
  const form = new FormData()
  form.append('file', picked.originalFileObj)
  return form
}

/** 选中的一个文件。上传要在 `upload` 的回调里做：小程序那份会先放一份临时拷贝，传完就删 */
export type PickedFile = {
  name: string
  upload: <T>(send: (body: UploadBody, compressed: boolean) => Promise<T>, current: () => boolean) => Promise<T | undefined>
}

/** 选文件，可多选；取消返回空数组 */
export const pickFiles = (image: boolean) =>
  new Promise<PickedFile[]>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    if (image) input.accept = 'image/png,image/jpeg,image/webp,image/gif'
    input.oncancel = () => resolve([])
    input.onchange = () =>
      resolve(
        [...(input.files ?? [])].map((file) => ({
          name: file.name,
          upload: async (send, current) => {
            let name = file.name
            if (image) {
              const format = photoFormat(new Uint8Array(await file.slice(0, 12).arrayBuffer()))
              if (!format) throw new Error(t('仅支持 PNG、JPEG、WebP 和 GIF 图片'))
              if (file.size > PHOTO_LIMIT) throw new Error(t('图片超过 5 MB，请选择较小的图片'))
              name = photoName(name, format)
            }
            if (!current()) return
            const form = new FormData()
            form.append('file', file, name)
            return send(form, false)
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
