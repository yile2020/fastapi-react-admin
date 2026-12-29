import { Text, View } from '@tarojs/components'
import { useState } from 'react'

import { api, errorText } from '@/lib/api'
import { toast } from '@/lib/nav'
import type { FileDetail } from '@/lib/notices'
import { openFile } from '@/platform/files'

import { Icon, Spinner } from './ui'

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** 点一下：带着登录态下载，再交给系统打开（H5 是直接下载） */
export function Attachments({ files }: { files: FileDetail[] }) {
  const [opening, setOpening] = useState<string | null>(null)

  const open = async (f: FileDetail) => {
    const id = String(f.id)
    setOpening(id)
    try {
      const res = await api.sendRaw('GET', `/api/v1/sys/files/${id}/download`, undefined, '*/*')
      await openFile(await res.arrayBuffer(), f.original_name)
    } catch (err) {
      toast(errorText(err))
    } finally {
      setOpening(null)
    }
  }

  return (
    <>
      {files.map((f) => (
        <AttachmentRow key={String(f.id)} file={f} busy={opening === String(f.id)}
          disabled={opening !== null} onClick={() => void open(f)} />
      ))}
    </>
  )
}

export function AttachmentRow({ file, busy, disabled, onClick }: {
  file: Pick<FileDetail, 'id' | 'original_name' | 'size'>
  busy?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const off = busy || disabled
  return (
    <View id={'file-' + file.id} className={disabled && !busy ? 'file row-disabled' : 'file'}
      hoverClass={off ? 'none' : 'pressed'} onClick={off ? undefined : onClick}>
      <Icon name='paperclip' />
      <Text className='file-name ellipsis'>{file.original_name}</Text>
      {busy ? <Spinner /> : <Text className='file-size'>{size(file.size)}</Text>}
    </View>
  )
}
