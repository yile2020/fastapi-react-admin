import Taro from '@tarojs/taro'

import type { UploadBody } from '@admin/api'
import { t } from '@admin/i18n'

import { isPickCancelled } from '@/lib/error-text'

import type { PickedFile } from './files'

export async function pickImage(): Promise<UploadBody> {
  const { tempFilePaths } = await Taro.chooseImage({ count: 1 })
  if (!tempFilePaths[0]) throw new Error('没有选中文件')
  return { filePath: tempFilePaths[0], name: 'file' }
}

type Local = { path: string; name: string }

/** 类型上写着返回 Promise，Taro 4.3.3 其实没包这个接口，只能用回调 */
const fromChat = () =>
  new Promise<Local[]>((resolve, reject) => {
    void Taro.chooseMessageFile({ count: 9, type: 'all', success: (r) => resolve(r.tempFiles), fail: reject })
  })

const fromAlbum = async (): Promise<Local[]> =>
  (await Taro.chooseImage({ count: 9 })).tempFilePaths.map((path) => ({ path, name: path.split('/').pop()! }))

/**
 * 选文件：小程序够不到手机里的文件，只能从聊天记录里挑，或者拍照 / 选图。取消返回空数组。
 *
 * 🔴 后端按**文件名的扩展名**判类型，而 `wx.uploadFile` 不能指定文件名、用的是临时路径的末段 ——
 * 先拷成原来的名字再传，审批人看到的才是「报价单.pdf」
 */
export async function pickFiles(): Promise<PickedFile[]> {
  let picked: Local[]
  try {
    const from = await Taro.showActionSheet({ itemList: [t('从聊天记录选文件'), t('拍照或从相册选')] })
    picked = await (from.tapIndex === 0 ? fromChat() : fromAlbum())
  } catch (err) {
    if (isPickCancelled(err)) return []
    throw err
  }
  return picked.map(({ path, name }) => ({
    name,
    upload: async (send) => {
      const fs = Taro.getFileSystemManager()
      const filePath = `${Taro.env.USER_DATA_PATH}/${name.replace(/[\\/]/g, '_')}`
      fs.copyFileSync(path, filePath)
      try {
        return await send({ filePath, name: 'file' })
      } finally {
        fs.unlinkSync(filePath)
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
