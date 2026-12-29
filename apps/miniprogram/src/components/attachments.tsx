import { useState } from 'react'

import { api, errorText } from '@/lib/api'
import { toast } from '@/lib/nav'
import type { FileDetail } from '@/lib/notices'
import { openFile } from '@/platform/files'

import { AttachmentRow } from './mobile-workflow'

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
