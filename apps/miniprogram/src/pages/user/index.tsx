import { View } from '@tarojs/components'
import { useRouter } from '@tarojs/taro'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@admin/api'
import { formatDateTime } from '@admin/i18n'

import { Avatar, Group, Skeleton, StateBlock, Tag } from '@/components/mobile'
import { GroupHeader, ValueRow } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { api } from '@/lib/api'
import { accountKind } from '@/lib/format'

import './index.css'

export default function UserPage() {
  const { t } = useTranslation()
  return (
    <Screen title={t('用户详情')}>
      <User />
    </Screen>
  )
}

/** 只读。删除、改资料这类管理动作留在网页端 */
function User() {
  const { t } = useTranslation()
  const id = useRouter().params.id ?? ''
  const q = useQuery({
    queryKey: ['users', 'detail', id],
    // 🔴 ID 原样当字符串，不要 `Number()`（硬纪律 6）
    queryFn: () => api.GET('/api/v1/sys/users/{pk}', { params: { path: { pk: id } } }),
    enabled: id !== '',
  })
  const u = q.data

  if (!u) {
    if (!q.isError) return <Skeleton lines={2} />
    const gone = q.error instanceof ApiError && q.error.httpStatus === 404
    if (gone || (q.error instanceof ApiError && q.error.isForbidden))
      return (
        <StateBlock kind='empty'
          icon='user-round-x'
          title={gone ? t('这个用户不存在') : t('你没有查看这个用户的权限')}
          message={gone ? t('可能已经被删除了。') : t('需要「用户查询」权限，找管理员分配。')}
        />
      )
    return <StateBlock kind='error' title={t('用户拉取失败')} message={q.error.message} onRetry={() => void q.refetch()} />
  }

  const name = u.nickname || u.username
  return (
    <View className='column body'>
      <View className='user-head'>
        <Avatar name={name} src={u.avatar} />
        <View className='item'>
          <View className='item-line'>
            <View id='user-name' className='user-name ellipsis'>
              {name}
            </View>
            {u.status === 0 && <Tag>{t('停用')}</Tag>}
          </View>
          <View className='row-sub mono'>@{u.username}</View>
        </View>
      </View>
      <GroupHeader>{t('资料')}</GroupHeader>
      <Group>
        <ValueRow label={t('部门')} value={u.dept?.name} />
        <ValueRow label={t('角色')} value={u.roles.map((r) => r.name).join('、')} />
        <ValueRow label={t('手机号')} value={u.phone} />
        <ValueRow label={t('邮箱')} value={u.email} />
        <ValueRow label={t('账号类型')} value={t(accountKind(u))} />
        <ValueRow label={t('加入时间')} value={formatDateTime(u.join_time)} mono />
        <ValueRow label={t('最后登录')} value={u.last_login_time ? formatDateTime(u.last_login_time) : null} mono />
        <ValueRow label={t('账号 ID')} value={String(u.id)} mono />
      </Group>
    </View>
  )
}
