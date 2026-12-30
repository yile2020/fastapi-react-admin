import Taro from '@tarojs/taro'

import { PHOTO_EDGES, PHOTO_LIMIT, photoFormat, photoName, type UploadBody } from '@admin/api'
import { t } from '@admin/i18n'

import { isPickCancelled } from '@/lib/error-text'

import type { PickedFile } from './files'

// 和 chooseMessageFile 一样，不能依赖 Taro 的 Promise 包装。
const fromAlbum = (count: number, sizeType: ('original' | 'compressed')[]) =>
  new Promise<Taro.chooseMedia.ChooseMedia[]>((resolve, reject) => {
    void Taro.chooseMedia({
      count, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType,
      success: r => resolve(r.tempFiles), fail: reject,
    })
  })

export async function pickImage(): Promise<UploadBody> {
  const [picked] = await fromAlbum(1, ['original', 'compressed'])
  if (!picked) throw new Error(t('没有选中文件'))
  return { filePath: picked.tempFilePath, name: 'file' }
}

type Local = { path: string; name: string; size: number }

const fromChat = () =>
  new Promise<Local[]>((resolve, reject) => {
    void Taro.chooseMessageFile({ count: 9, type: 'all', success: (r) => resolve(r.tempFiles), fail: reject })
  })

function formatOf(path: string, size: number) {
  if (!size) return null
  const header = Taro.getFileSystemManager().readFileSync(path, undefined, 0, Math.min(12, size))
  return typeof header === 'string' ? null : photoFormat(new Uint8Array(header))
}

function remove(path: string, kind: 'file' | 'directory' = 'file') {
  try {
    const fs = Taro.getFileSystemManager()
    if (kind === 'directory') fs.rmdirSync(path, true)
    else fs.unlinkSync(path)
  } catch {
    // 清理失败不能覆盖服务端的错误，也不能让成功的上传再发一次。
    console.warn('Failed to remove temporary upload ' + kind)
  }
}

async function preparePhoto(file: Local, current: () => boolean) {
  const { path, name, size } = file
  const format = formatOf(path, size)
  if (!format) throw new Error(t('仅支持 PNG、JPEG、WebP 和 GIF 图片'))
  if (size <= PHOTO_LIMIT) return { path, name: photoName(name, format) }
  if (format === 'gif') throw new Error(t('GIF 超过 5 MB，无法保留动画'))
  if (format !== 'jpeg') throw new Error(t('图片超过 5 MB，请选择较小的图片'))

  try {
    const { width, height } = await Taro.getImageInfo({ src: path })
    for (const edge of PHOTO_EDGES) {
      if (!current()) return
      const resize = width > height ? { compressedWidth: Math.min(width, edge) } : { compressedHeight: Math.min(height, edge) }
      const { tempFilePath } = await Taro.compressImage({ src: path, quality: 80, ...resize })
      if (!tempFilePath || tempFilePath === path) throw new Error()
      let keep = false
      try {
        const resultSize = Taro.getFileSystemManager().statSync(tempFilePath).size
        if (formatOf(tempFilePath, resultSize) !== 'jpeg') throw new Error()
        if (resultSize <= PHOTO_LIMIT) {
          keep = true
          return { path: tempFilePath, name: photoName(name, 'jpeg') }
        }
      } finally {
        if (!keep) remove(tempFilePath)
      }
    }
  } catch {
    throw new Error(t('图片处理失败，请换一张图片'))
  }
  throw new Error(t('压缩后仍超过 5 MB'))
}

let uploadSequence = 0

/** wx.uploadFile 使用路径末段作文件名，后端按扩展名判类型。只清理自己生成的副本和压缩结果。 */
export async function pickFiles(image: boolean): Promise<PickedFile[]> {
  let picked: Local[]
  try {
    const from = await Taro.showActionSheet({ itemList: [t('从聊天记录选文件'), t('拍照或从相册选')] })
    picked = from.tapIndex === 0 ? await fromChat() : (await fromAlbum(9, ['original'])).map(({ tempFilePath, size }) => ({
      path: tempFilePath, name: tempFilePath.split('/').pop()!, size,
    }))
  } catch (err) {
    if (isPickCancelled(err)) return []
    throw err
  }
  return picked.map(file => ({
    name: file.name,
    upload: async (send, current) => {
      const ready = image ? await preparePhoto(file, current) : file
      if (!ready) return
      const compressed = ready.path !== file.path
      try {
        if (!current()) return
        const fs = Taro.getFileSystemManager()
        // 放弃上一单后上传可能还在途。每次独占目录，保留文件名，直到 401 续期重传也结束。
        const dir = `${Taro.env.USER_DATA_PATH}/upload-${Date.now()}-${++uploadSequence}`
        const filePath = `${dir}/${ready.name.replace(/[\\/]/g, '_')}`
        fs.mkdirSync(dir)
        try {
          fs.copyFileSync(ready.path, filePath)
          return await send({ filePath, name: 'file' }, compressed)
        } finally {
          remove(dir, 'directory')
        }
      } finally {
        if (compressed) remove(ready.path)
      }
    },
  }))
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i

/** 先落到用户目录再打开：图片走看图，其它走 `openDocument`（只认 office / pdf） */
export async function openFile(data: ArrayBuffer, name: string): Promise<void> {
  const ext = /\.[A-Za-z0-9]+$/.exec(name)?.[0] ?? ''
  const filePath = `${Taro.env.USER_DATA_PATH}/open${ext}`
  Taro.getFileSystemManager().writeFileSync(filePath, data)
  try {
    if (IMAGE.test(name)) await Taro.previewImage({ urls: [filePath] })
    else await Taro.openDocument({ filePath, showMenu: true })
  } catch {
    throw new Error(t('微信无法打开此文件，请在电脑端查看'))
  }
}
