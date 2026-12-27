import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Button } from '@admin/ui/components/button'
import { Input } from '@admin/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@admin/ui/components/popover'

import { api } from '../../api-client/client'
import { workflowKeys } from './api'

type RecordOption = { id: string; title: string }

// 固定审批目录，不能把定义里的字符串拼成 URL。按 ID 回显同样走受限目录。
function useRecords(filter: { keyword: string } | { ids: string }, enabled: boolean) {
  return useQuery({
    queryKey: [...workflowKeys.all, 'directory', 'records', filter],
    queryFn: () => api.GET<RecordOption[]>('/api/v1/sys/workflow/directory/records?' + new URLSearchParams(filter)),
    enabled,
    retry: false,
    // 身份切换后即使立刻重挂、还命中上一轮缓存，也要等本次权限核对完成。
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
  })
}

export function RecordPicker({ value, onChange }: { value: unknown; onChange?: (value: unknown) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const [keyword, setKeyword] = React.useState('')
  const id = typeof value === 'string' ? value : ''
  const selected = useRecords({ ids: id }, !!id)
  const search = useRecords({ keyword: keyword.trim() }, open)
  const label = !id
    ? t('选择本人已通过的申请')
    : selected.isError
      ? t('关联记录读取失败')
      : selected.isPending || selected.isFetching
        ? '…'
        : (selected.data.find((r) => r.id === id)?.title ?? t('记录不可用'))
  const retry = selected.isError && (
    <Button type="button" variant="link" size="sm" onClick={() => selected.refetch()}>
      {t('重试')}
    </Button>
  )
  if (!onChange)
    return (
      <p className="text-sm">
        {label}
        {retry}
      </p>
    )
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button type="button" variant="outline" className="min-w-0 flex-1 justify-start font-normal" />}>
          <span className="truncate">{label}</span>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 max-w-[90vw] p-2">
          <Input autoFocus value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder={t('搜索本人已通过的申请')} />
          <div className="mt-2 max-h-60 overflow-y-auto text-sm">
            {search.isError ? (
              <Button type="button" variant="link" onClick={() => search.refetch()}>
                {t('关联记录读取失败')} · {t('重试')}
              </Button>
            ) : search.isPending || search.isFetching ? (
              '…'
            ) : search.data.length === 0 ? (
              t('没有匹配的记录')
            ) : (
              search.data.map((record) => (
                <button
                  type="button"
                  key={record.id}
                  className="block w-full rounded-md px-2 py-1.5 text-start hover:bg-muted"
                  onClick={() => {
                    onChange(record.id)
                    setOpen(false)
                  }}
                >
                  <span className="block wrap-anywhere">{record.title}</span>
                  <span className="text-xs text-muted-foreground">{record.id}</span>
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
      {retry}
      {id && (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
          {t('清空')}
        </Button>
      )}
    </div>
  )
}
