import { useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import {
  ChevronRightIcon,
  KeyRoundIcon,
  SettingsIcon,
  SmartphoneIcon,
} from 'lucide-react-native'
import * as React from 'react'
import { Pressable, RefreshControl, ScrollView, View } from 'react-native'

import { BrandTop } from '@/components/brand-top'
import { Chevron, ListRow, Group } from '@/components/ui/grouped'
import { Banner } from '@/components/ui/feedback'
import { ConfirmSheet } from '@/components/ui/sheet'
import { Text } from '@/components/ui/text'
import { Avatar } from '@/components/ui/avatar'
import { useSession } from '@/lib/session'

const DevCatalog = __DEV__ ? React.lazy(() => import('@/dev/component-catalog')) : null

export default function ProfileScreen() {
  const { t } = useTranslation()
  const { user, reload, logout } = useSession()
  const router = useRouter()
  const [refreshing, setRefreshing] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  /*
   * 🔴 退出登录**要确认**。这一行原来是 `onPress={() => void logout()}` ——
   * 点到就走，而它在个人中心最底部、正是拇指划到底时容易蹭到的位置。
   * 移动端在 `ui/sheet.tsx` 之前**没有任何确认框**，所以这类
   * 破坏性动作一律是「点了就发生」。
   */
  const [confirmingLogout, setConfirmingLogout] = React.useState(false)

  async function onRefresh() {
    setRefreshing(true)
    setError(null)
    try {
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshing(false)
    }
  }

  if (!user) return null

  return (
    <ScrollView
      className="bg-background flex-1"
      contentContainerClassName="pb-10"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
    >
      <BrandTop>
        <Pressable onPress={() => router.push('/profile/info')} testID="profile-header" className="flex-row items-center gap-ui-md pt-ui-xs">
          <Avatar name={user.nickname || user.username} src={user.avatar} size={56} testID="profile-avatar" />
          <View className="flex-1 gap-ui-xs">
            <Text className="text-ui-button font-semibold" testID="profile-nickname">
              {user.nickname || user.username}
            </Text>
            <Text className="text-muted-foreground font-mono text-ui-caption">
              @{user.username} · {t(accountKind(user))}
            </Text>
          </View>
          <Chevron icon={ChevronRightIcon} />
        </Pressable>
      </BrandTop>

      {error ? (
        <View className="px-ui-lg pt-ui-lg">
          <Banner tone="danger" title={t('刷新失败')}>{error}</Banner>
        </View>
      ) : null}

      {/*
        「我的」首屏只放入口：资料从顶部卡片进 `profile/info.tsx`，编辑在资料页右上角（同微信）。
        原来这里直接铺着部门 / 角色 / 邮箱 / 时区 / 账号 ID —— 账号 ID 是雪花 ID，对用户毫无用处。
      */}
      <Group title={t('安全')}>
        <ListRow title={t('手机号')} icon={SmartphoneIcon} testID="profile-phone" arrow
          onPress={() => router.push('/profile/phone')}
          value={<Text className={user.phone && !user.phone_verified_time ? 'text-ui-secondary text-warn' : 'text-ui-secondary text-muted-foreground'}>
            {!user.phone ? t('未绑定') : user.phone_verified_time ? t('已验证') : t('未验证')}
          </Text>} />
        <ListRow first={false} title={t('修改密码')} icon={KeyRoundIcon} arrow
          onPress={() => router.push('/profile/password')} testID="profile-password" />
      </Group>
      <View className="pt-ui-md gap-ui-md">
        <Group>
          <ListRow title={t('设置')} icon={SettingsIcon} value={t('外观 · 时区 · 服务器')} arrow
            onPress={() => router.push('/settings')} testID="profile-settings" />
        </Group>
        <Group>
          <ListRow danger title={t('退出登录')} onPress={() => setConfirmingLogout(true)} testID="profile-logout" />
        </Group>
      </View>

      {DevCatalog && <React.Suspense fallback={null}><DevCatalog /></React.Suspense>}
      <ConfirmSheet tone="danger"
        open={confirmingLogout}
        onClose={() => setConfirmingLogout(false)}
        title={t('退出登录')}
        hint={t('下次进来要重新输入账号密码。')}
        confirmText={t('退出')}
        onConfirm={() => {
          setConfirmingLogout(false)
          void logout()
        }}
        testID="logout-confirm"
      />
    </ScrollView>
  )
}

/** ⚠️ 返回 **key**，由调用处 `t()` */
function accountKind(user: { is_superuser: boolean; is_staff: boolean }) {
  return user.is_superuser ? '超级管理员' : user.is_staff ? '后台管理员' : '普通用户'
}
