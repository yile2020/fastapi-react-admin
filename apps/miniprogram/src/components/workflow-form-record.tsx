import { useQuery } from '@tanstack/react-query'
import { ScrollView, View } from '@tarojs/components'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '@/lib/api'
import { Empty, ErrorBlock, SearchField, Sheet, Spinner } from './ui'

function useRecords(query: { ids: string } | { keyword: string }, enabled: boolean) {
  return useQuery({
    queryKey: ['workflow', 'directory', 'records', query],
    queryFn: () => api.GET('/api/v1/sys/workflow/directory/records', { params: { query } }),
    // 身份切换后即使立刻重挂、还命中上一轮缓存，也要等本次权限核对完成。
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
    enabled,
  })
}

export function RecordField({ value, onChange }: { value: unknown; onChange?: (v: unknown) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const id = typeof value === 'string' ? value : ''
  const picked = useRecords({ ids: id }, !!id)
  const search = useRecords({ keyword: keyword.trim() }, open)
  const label = !id
    ? onChange
      ? t('选择本人已通过的申请')
      : '—'
    : picked.isError
      ? t('关联记录读取失败')
      : picked.isPending || picked.isFetching
        ? '…'
        : (picked.data?.find((r) => r.id === id)?.title ?? t('记录不可用'))
  return (
    <>
      <View className='control'>
        <View className='control-text' onClick={() => onChange && setOpen(true)}>
          {label}
        </View>
        {picked.isError && (
          <View className='control-action' onClick={() => void picked.refetch()}>
            {t('重试')}
          </View>
        )}
        {!!id && onChange && (
          <View className='control-action' onClick={() => onChange(null)}>
            {t('清空')}
          </View>
        )}
      </View>
      {open && (
        <Sheet title={t('关联记录')} onClose={() => setOpen(false)}>
          <View className='picker-search'>
            <SearchField id='record-search' value={keyword} placeholder={t('搜索本人已通过的申请')} onChange={setKeyword} />
          </View>
          <ScrollView scrollY className='picker-list'>
            {search.isPending || search.isFetching ? (
              <Spinner />
            ) : search.isError ? (
              <ErrorBlock title={t('关联记录读取失败')} message={search.error.message} onRetry={() => void search.refetch()} />
            ) : !search.data?.length ? (
              <Empty icon='search' title={t('没有匹配的记录')} />
            ) : (
              search.data.map((r) => (
                <View
                  key={r.id}
                  className='picker-row'
                  hoverClass='pressed'
                  onClick={() => {
                    onChange?.(r.id)
                    setOpen(false)
                  }}
                >
                  <View className='item'>
                    {r.title} · {r.id}
                  </View>
                </View>
              ))
            )}
          </ScrollView>
        </Sheet>
      )}
    </>
  )
}
