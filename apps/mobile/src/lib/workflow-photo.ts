import { File, FileMode, Paths } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'

import { PHOTO_EDGES, PHOTO_LIMIT, photoFormat, photoName } from '@admin/api'
import { t } from '@admin/i18n'

type Photo = { uri: string; name: string; mimeType?: string | null }

// HEIC 的主品牌也可以是通用的 mif1，静态 HEVC 品牌在兼容列表中。
// 跳过次版本号，只按 4 字节对齐读取 ftyp 内的品牌，不能把 AVIF 或后续图像数据当成 HEIC。
function isHeic(bytes: Uint8Array) {
  const brand = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (bytes.length < 16 || brand(4) !== 'ftyp') return false
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)
  if (length < 16 || length % 4) return false
  const major = brand(8)
  if (major !== 'mif1') return major === 'heic' || major === 'heix'
  const end = Math.min(length, bytes.length)
  for (let i = 16; i + 4 <= end; i += 4) {
    const compatible = brand(i)
    if (compatible === 'heic' || compatible === 'heix') return true
  }
  return false
}

function inspect(uri: string) {
  const file = new File(uri)
  const size = file.size
  if (!size) throw new Error(t('图片处理失败，请换一张图片'))
  const handle = file.open(FileMode.ReadOnly)
  try {
    const bytes = handle.readBytes(Math.min(256, size))
    const format = isHeic(bytes) ? 'heic' : photoFormat(bytes)
    // WebP 的 VP8X 扩展头第一个标志字节中 0x02 表示动画。
    const animated = format === 'webp' && String.fromCharCode(...bytes.subarray(12, 16)) === 'VP8X' && !!(bytes[20] & 2)
    return { size, format, animated } as const
  } finally {
    handle.close()
  }
}

export function removePhotoCopy(uri: string) {
  // 两个选择器都返回缓存副本。只处理本应用缓存内的路径，不删除相册或文档提供方的原件。
  try {
    const file = new File(uri)
    if (file.uri.startsWith(Paths.cache.uri.replace(/\/?$/, '/')) && file.exists) file.delete()
  } catch {
    console.warn('Failed to remove temporary photo')
  }
}

async function compress(uri: string, format: SaveFormat.JPEG | SaveFormat.WEBP, current: () => boolean) {
  const context = ImageManipulator.manipulate(uri)
  try {
    // 取原生解码、校正方向后的尺寸。两档共用同一上下文，第二次从未有损编码的像素缩小。
    const source = await context.renderAsync()
    const { width, height } = source
    source.release()
    for (const edge of PHOTO_EDGES) {
      if (!current()) return
      if (Math.max(width, height) > edge) context.resize(width > height ? { width: edge } : { height: edge })
      const image = await context.renderAsync()
      try {
        if (!current()) return
        const saved = await image.saveAsync({ format, compress: 0.8 })
        let keep = false
        try {
          const output = inspect(saved.uri)
          if (output.format !== format) throw new Error()
          if (output.size <= PHOTO_LIMIT) {
            keep = true
            return saved.uri
          }
        } finally {
          if (!keep) removePhotoCopy(saved.uri)
        }
      } finally {
        image.release()
      }
    }
  } catch {
    throw new Error(t('图片处理失败，请换一张图片'))
  } finally {
    context.release()
  }
  throw new Error(t('压缩后仍超过 5 MB'))
}

/** 上传和清理都在同一轮锁里。不要在转换的 catch 中处理上传异常，服务端提示要原样保留。 */
export async function uploadPhoto<T>(photo: Photo, current: () => boolean, send: (file: Photo) => Promise<T>) {
  const { size, format, animated } = inspect(photo.uri)
  if (!format) throw new Error(t('仅支持 PNG、JPEG、WebP 和 GIF 图片'))
  if (format !== 'heic' && size <= PHOTO_LIMIT) {
    const file = await send({ ...photo, name: photoName(photo.name, format), mimeType: 'image/' + format })
    return { file, compressed: false }
  }
  if (format === 'gif') throw new Error(t('GIF 超过 5 MB，无法保留动画'))
  if (animated) throw new Error(t('动画 WebP 超过 5 MB，无法保留动画'))
  const output = format === 'jpeg' || format === 'heic' ? SaveFormat.JPEG : SaveFormat.WEBP
  const uri = await compress(photo.uri, output, current)
  if (!uri) return
  try {
    if (!current()) return
    const file = await send({ uri, name: photoName(photo.name, output), mimeType: 'image/' + output })
    return { file, compressed: true }
  } finally {
    removePhotoCopy(uri)
  }
}
