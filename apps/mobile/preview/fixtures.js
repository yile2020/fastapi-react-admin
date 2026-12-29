// 预览使用内存样例，不连接服务器、文件系统或用户目录。
export const STATUS_TEXT = { approved: '已通过', running: '审批中', rejected: '已驳回' }
export const useDirectoryUsers = () => ({ data: [] })
export const useDirectoryUsersByIds = useDirectoryUsers
export const useDirectoryDepts = useDirectoryUsers
export const useFileDetails = () => []
export const formatBytes = (size) => `${size / 1024} KB`
export const isViewableImage = () => false
export function downloadAttachment() {
  throw new Error('Preview only')
}
export const openWithSystem = downloadAttachment
