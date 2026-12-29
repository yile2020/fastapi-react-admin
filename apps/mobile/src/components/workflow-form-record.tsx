import { Sheet } from '@/components/ui/sheet'
import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native'

import { Button } from '@/components/ui/button'
import { SearchField } from '@/components/ui/grouped'
import { Text } from '@/components/ui/text'
import { api } from '@/lib/api'

function useRecords(query: { ids: string } | { keyword: string }, enabled: boolean, readOnly = false) {
  const scope = useId()
  return useQuery({
    queryKey: ['workflow', 'directory', 'records', scope, query],
    queryFn: ({ signal }) => api.GET('/api/v1/sys/workflow/directory/records', { params: { query }, signal }),
    // 身份切换后即使立刻重挂、还命中上一轮缓存，也要等本次权限核对完成。
    gcTime: 0,
    staleTime: readOnly ? Infinity : 0,
    refetchOnMount: 'always',
    retry: false,
    enabled,
  })
}

export function RecordField({ value, onChange }: { value: unknown; onChange?: (v: unknown) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : ''
  const picked = useRecords({ ids: id }, !!id, !onChange)
  const search = useRecords({ keyword: keyword.trim() }, open)
  const label = !id
    ? onChange
      ? t('选择本人已通过的申请')
      : value
        ? t('关联记录不可用')
        : '—'
    : picked.isError
      ? t('关联记录读取失败')
      : picked.isPending || picked.isFetching
        ? '…'
        : (picked.data?.find((r) => r.id === id)?.title || t('关联记录不可用'))
  return (
    <View className="gap-ui-xs">
      <View className="flex-row items-center gap-ui-sm">
        <Pressable className="min-h-ui-input flex-1 justify-center" disabled={!onChange} onPress={() => setOpen(true)}>
          <Text className={onChange ? 'text-primary-text' : ''}>{label}</Text>
        </Pressable>
        {picked.isError && (
          <Button size="sm" variant="secondary" onPress={() => void picked.refetch()}>
            {t('重试')}
          </Button>
        )}
        {!!id && onChange && (
          <Button size="sm" variant="secondary" onPress={() => onChange(null)}>
            {t('清空')}
          </Button>
        )}
      </View>
      {open && (
        <Sheet open variant="full" onClose={() => setOpen(false)}>
          <View className="flex-1 gap-ui-md p-ui-lg">
            <View className="flex-row items-center gap-ui-md">
              <SearchField className="flex-1" value={keyword} onChange={setKeyword} placeholder={t('搜索本人已通过的申请')} />
              <Button variant="secondary" onPress={() => setOpen(false)}>
                {t('取消')}
              </Button>
            </View>
            {search.isPending || search.isFetching ? (
              <ActivityIndicator />
            ) : search.isError ? (
              <Button variant="secondary" onPress={() => void search.refetch()}>
                <Text>
                  {t('关联记录读取失败')} · {t('重试')}
                </Text>
              </Button>
            ) : (
              <ScrollView keyboardShouldPersistTaps="handled">
                {!search.data?.length && <Text>{t('没有匹配的记录')}</Text>}
                {search.data?.map((r) => (
                  <Pressable
                    key={r.id}
                    className="border-b border-border py-ui-md"
                    onPress={() => {
                      onChange?.(r.id)
                      setOpen(false)
                    }}
                  >
                    <Text>{r.title}</Text>
                    <Text className="text-ui-caption text-muted-foreground">{r.id}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </Sheet>
      )}
    </View>
  )
}
