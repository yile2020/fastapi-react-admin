import Taro from '@tarojs/taro'

import type { UploadBody } from '@admin/api'

export async function pickImage(): Promise<UploadBody> {
  const { tempFilePaths } = await Taro.chooseImage({ count: 1 })
  if (!tempFilePaths[0]) throw new Error('没有选中文件')
  return { filePath: tempFilePaths[0], name: 'file' }
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i

/** 先落到用户目录再打开：图片走看图，其它走 `openDocument`（只认 office / pdf） */
export async function openFile(data: ArrayBuffer, name: string): Promise<void> {
  const ext = /\.[A-Za-z0-9]+$/.exec(name)?.[0] ?? ''
  const filePath = `${Taro.env.USER_DATA_PATH}/open${ext}`
  Taro.getFileSystemManager().writeFileSync(filePath, data)
  if (IMAGE.test(name)) await Taro.previewImage({ urls: [filePath] })
  else await Taro.openDocument({ filePath, showMenu: true })
}
