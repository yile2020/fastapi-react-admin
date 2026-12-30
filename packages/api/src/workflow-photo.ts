/** 审批图片的客户端预检。服务端可调整上限，上传失败仍以它的提示为准。 */
export const PHOTO_LIMIT = 5 * 1024 * 1024
export const PHOTO_EDGES = [4096, 2560] as const

/** 只读文件头。选择器提供的文件名、MIME 和系统实际交付的格式可能不同。 */
export function photoFormat(bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (header.startsWith('\xff\xd8\xff')) return 'jpeg'
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif'
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'webp'
  return null
}

export function photoName(name: string, format: NonNullable<ReturnType<typeof photoFormat>>) {
  const ext = name.split('.').pop()?.toLowerCase()
  if (name.includes('.') && (ext === format || (format === 'jpeg' && ext === 'jpg'))) return name
  return (name.replace(/\.[^.]*$/, '') || 'image') + '.' + (format === 'jpeg' ? 'jpg' : format)
}
