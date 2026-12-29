import { Text, View } from '@tarojs/components'
import { useTranslation } from 'react-i18next'

import { Skeleton, StateBlock } from '@/components/mobile'
import { BrandTop } from '@/components/brand-top'
import { GroupHeader, GroupNote } from '@/components/grouped'
import { Screen } from '@/components/screen'
import { useTabBar } from '@/components/tab-bar'
import { Count, Icon } from '@/components/ui'
import { go } from '@/lib/nav'
import { useUnread } from '@/lib/notices'
import { usePerm } from '@/lib/perm'
import { useRefresh } from '@/lib/refresh'
import { isWorkflowMissing, useWorkflowCounts } from '@/lib/workflow'

import './index.css'

export default function AppsPage() {
  return (
    <Screen>
      <Apps />
    </Screen>
  )
}

/** 只放真能进的。加模块：往这里加一格，要权限的写上后端 `RequestPermission` 里那个码 */
type App = { page: string; label: string; icon: string; color: string; perm?: string; workflow?: true }

const COMMON: App[] = [
  { page: 'workflow', label: '审批', icon: 'file-check', color: 'orange', workflow: true },
  { page: 'workflow-start', label: '发起审批', icon: 'send', color: 'rose', workflow: true },
  { page: 'notifications', label: '通知', icon: 'bell', color: 'sky' },
  { page: 'profile-info', label: '个人资料', icon: 'id-card', color: 'violet' },
  { page: 'settings', label: '设置', icon: 'settings', color: 'slate' },
]
const ADMIN: App[] = [{ page: 'users', label: '用户', icon: 'users', color: 'green', perm: 'sys:user:list' }]

function Apps() {
  const { t } = useTranslation()
  const perm = usePerm()
  const unread = useUnread()
  const counts = useWorkflowCounts()
  useTabBar()
  useRefresh(perm, unread, counts)

  const noWorkflow = isWorkflowMissing(counts.error)
  const admin = ADMIN.filter((a) => perm.can(a.perm!))
  const badge = (page: string) => (page === 'workflow' ? counts.data?.todo : page === 'notifications' ? unread.data?.total : 0) ?? 0

  const grid = (apps: App[]) => (
    <View className='apps'>
      {apps.map((a) => (
        <View key={a.page} id={`app-${a.page}`} className='app' hoverClass='pressed' onClick={() => go(a.page)}>
          <View className={`app-icon app-${a.color}`}>
            <Icon name={a.icon} />
            <View className='app-count'>
              <Count n={badge(a.page)} />
            </View>
          </View>
          <Text className='app-label'>{t(a.label)}</Text>
        </View>
      ))}
    </View>
  )

  return (
    <>
      <BrandTop>
        <Text className='big-title'>{t('应用')}</Text>
      </BrandTop>
      <View className='column body'>
        <GroupHeader>{t('常用')}</GroupHeader>
        {grid(COMMON.filter((a) => !a.workflow || !noWorkflow))}

        {/* 三种「空」分开：没问上 / 还在问 / 问到了但没授权 */}
        {!perm.known && perm.error ? (
          <View className='apps-gap'>
            <StateBlock kind='error' title={t('权限没问上')} message={perm.error} onRetry={() => void perm.refetch()} />
          </View>
        ) : !perm.known ? (
          <View className='apps-gap'>
            <Skeleton lines={1} />
          </View>
        ) : admin.length > 0 ? (
          <>
            <GroupHeader>{t('系统管理')}</GroupHeader>
            {grid(admin)}
          </>
        ) : (
          <GroupNote>{t('你的账号还没有被分配这些模块的权限，找管理员在「角色」里勾上。')}</GroupNote>
        )}
      </View>
    </>
  )
}
