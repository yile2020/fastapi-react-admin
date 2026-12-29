import { Text, View } from '@tarojs/components'
import { useReachBottom } from '@tarojs/taro'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Avatar, Group, SearchField, Segmented, Skeleton, StateBlock, Tag } from '@/components/mobile'
import { PressRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { Chevron, ListFooter } from '@/components/ui'
import { api } from '@/lib/api'
import { useDebounced } from '@/lib/debounce'
import { go } from '@/lib/nav'
import { nextPageParam, uniqueItems } from '@/lib/paging'
import { useRefresh } from '@/lib/refresh'

import './index.css'

export default function UsersPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('用户')}>
      <Users />
    </Screen>
  )
}

function Users() {
  const { t } = useTranslation()
  const [keyword, setKeyword] = useState('')
  const [status, setStatus] = useState<'all' | 'on' | 'off'>('all')
  const username = useDebounced(keyword).trim()
  const q = useInfiniteQuery({
    queryKey: ['users', 'list', username, status],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api.GET('/api/v1/sys/users', {
        params: {
          query: {
            page: pageParam,
            size: 20,
            username: username || undefined,
            status: status === 'all' ? undefined : status === 'on' ? 1 : 0,
          },
        },
      }),
    getNextPageParam: nextPageParam,
    // 换条件时先留着上一次的结果，不闪成骨架屏
    placeholderData: (prev) => prev,
  })
  useRefresh(q)
  useReachBottom(() => {
    // 占位的是上一套条件的数据，这时翻页会把两套结果串起来
    if (q.hasNextPage && !q.isFetchingNextPage && !q.isPlaceholderData) void q.fetchNextPage()
  })

  const items = q.data && uniqueItems(q.data.pages, (u) => String(u.id))
  const filtering = username !== '' || status !== 'all'

  return (
    <View className='column body'>
      <SearchField id='users-search' value={keyword} placeholder={t('搜索用户名')} onChange={setKeyword} />
      <Segmented
        value={status}
        onChange={setStatus}
        options={[
          { value: 'all', label: t('全部') },
          { value: 'on', label: t('启用') },
          { value: 'off', label: t('停用') },
        ]}
      />
      {!items ? (
        q.isError ? (
          <StateBlock kind='error' title={t('用户拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
        ) : (
          <Skeleton lines={5} />
        )
      ) : items.length === 0 ? (
        <StateBlock kind='empty'
          icon='users'
          title={filtering ? t('没有匹配的用户') : t('还没有用户')}
          message={filtering ? t('换个关键词，或把筛选切回「全部」') : undefined}
        />
      ) : (
        <>
          <View className='users-total'>{t('共 {{n}} 人', { n: q.data.pages[0].total })}</View>
          <Group>
            {items.map((u) => {
              const name = u.nickname || u.username
              return (
                <PressRow key={String(u.id)} id={`user-${u.id}`} onClick={() => go('user', { id: String(u.id) })}>
                  <Avatar small name={name} src={u.avatar} />
                  <View className='item'>
                    <View className='item-line'>
                      <Text className='users-name ellipsis'>{name}</Text>
                      {u.status === 0 && <Tag>{t('停用')}</Tag>}
                    </View>
                    <View className='row-sub ellipsis'>
                      {[`@${u.username}`, u.dept?.name, u.roles.map((r) => r.name).join('、')].filter(Boolean).join(' · ')}
                    </View>
                  </View>
                  <Chevron />
                </PressRow>
              )
            })}
          </Group>
        </>
      )}
      {!!items?.length && <ListFooter q={q} />}
    </View>
  )
}
