import { QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { BellIcon, SearchIcon, XIcon } from 'lucide-react-native'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollView, View } from 'react-native'
import { Uniwind, useUniwind } from 'uniwind'

import { ApprovalCard } from '@/components/approval-card'
import { AttachmentRow } from '@/components/attachment-list'
import { Progress, ReadonlyField } from '@/components/workflow'
import { ActionBar } from '@/components/ui/action-bar'
import { Avatar } from '@/components/ui/avatar'
import { Button, IconButton } from '@/components/ui/button'
import { Banner, StateBlock } from '@/components/ui/feedback'
import { CheckRow, Group, ListRow, SearchField } from '@/components/ui/grouped'
import { Input, Textarea } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { ConfirmSheet, Sheet } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Segmented } from '@/components/ui/tabs'
import { Tag } from '@/components/ui/tag'
import { Text } from '@/components/ui/text'
import { toast } from '@/components/ui/toast'
import { appearanceStore } from '@/lib/appearance'

// 入口由 __DEV__ 控制，放在文件路由树外。所有演示操作只改变本地状态。
export default function ComponentCatalog() {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Group title={t('开发工具')}>
        <ListRow title={t('组件沙箱')} onPress={() => setOpen(true)} arrow testID="dev-ui-catalog-entry" />
      </Group>
      {open && <Catalog onClose={() => setOpen(false)} />}
    </>
  )
}

function Sample({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <View className="gap-ui-md px-ui-lg">
      <Text className="font-mono text-ui-caption text-muted-foreground">{name}</Text>
      {children}
    </View>
  )
}

function Catalog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  // PortalHost 在根查询上下文之外。只读字段仍会挂载停用的目录查询，复用现有 client。
  const client = useQueryClient()
  const { theme } = useUniwind()
  const [value, setValue] = React.useState('')
  const [checked, setChecked] = React.useState(false)
  const [tab, setTab] = React.useState('a')
  const [panel, setPanel] = React.useState<'sheet' | 'default' | 'danger' | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [disabled, setDisabled] = React.useState(false)
  const [long, setLong] = React.useState(false)
  const close = () => setPanel(null)
  const show = () => toast.success(t('操作成功'))
  const label = long ? [t('完成采购'), t('审批意见'), t('发起审批')].join(' · ') : t('完成采购')
  React.useEffect(() => () => Uniwind.setTheme(appearanceStore.current()), [])
  return (
    <>
      <Sheet variant="full" onClose={onClose} testID="dev-ui-catalog-screen">
        <View className="flex-row items-center justify-between px-ui-lg">
          <Text className="text-ui-title font-semibold">{t('组件沙箱')}</Text>
          <IconButton icon={XIcon} label={t('关闭')} onPress={onClose} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-ui-xl py-ui-lg">
          <Sample name="Theme">
            <Segmented
              options={[
                { value: 'light', label: t('浅色') },
                { value: 'dark', label: t('深色') },
              ]}
              value={theme}
              onChange={(v) => Uniwind.setTheme(v === 'light' ? 'light' : 'dark')}
            />
            <CheckRow multiple title="busy" checked={busy} onPress={() => setBusy(!busy)} />
            <CheckRow multiple title="disabled" checked={disabled} onPress={() => setDisabled(!disabled)} />
            <CheckRow multiple title="Long text" checked={long} onPress={() => setLong(!long)} />
          </Sample>
          <Sample name="Button · IconButton">
            {(['primary', 'secondary', 'reject', 'danger'] as const).map((variant) => (
              <View key={variant} className="flex-row items-center gap-ui-md">
                <Button className="flex-1" variant={variant} disabled={disabled} busy={busy} onPress={show}>
                  {long ? label : variant}
                </Button>
                <Button size="sm" variant={variant} disabled={disabled} busy={busy} onPress={show}>
                  {t('保存')}
                </Button>
              </View>
            ))}
            <IconButton icon={SearchIcon} label={t('搜索')} disabled={disabled} onPress={show} />
          </Sample>
          <Sample name="Input · Textarea · SearchField">
            <Input value={value} onChange={setValue} placeholder={t('标题')} disabled={disabled} />
            <Input value={value} onChange={setValue} placeholder={t('请输入')} invalid />
            <Textarea
              value={value}
              onChange={setValue}
              placeholder={t('审批意见')}
              disabled={disabled}
              maxLength={512}
            />
            <SearchField value={value} onChange={setValue} placeholder={t('搜索')} disabled={disabled} />
          </Sample>
          <Group title="Group · ListRow · CheckRow · Separator" footer={label}>
            <ListRow
              title={label}
              description={t('说明')}
              value={t('预览')}
              arrow
              icon={BellIcon}
              disabled={disabled}
              onPress={show}
            />
            <Separator />
            <CheckRow title={label} checked={checked} disabled={disabled} onPress={() => setChecked(!checked)} />
            <CheckRow
              title={t('请选择')}
              multiple
              checked={!checked}
              disabled={disabled}
              onPress={() => setChecked(!checked)}
            />
            <ListRow danger title={t('删除')} onPress={() => setPanel('danger')} disabled={disabled} />
          </Group>
          <Sample name="Tag · Avatar · Skeleton">
            <View className="flex-row flex-wrap gap-ui-sm">
              {(['neutral', 'primary', 'success', 'warning', 'danger'] as const).map((tone) => (
                <Tag key={tone} tone={tone}>
                  {long ? label : tone}
                </Tag>
              ))}
            </View>
            <Avatar name={label} />
            <Skeleton lines={3} />
          </Sample>
          <Sample name="Segmented · Banner · Toast · StateBlock">
            <Segmented
              options={[
                { value: 'a', label, count: 3 },
                { value: 'b', label: t('附件'), disabled },
              ]}
              value={tab}
              onChange={setTab}
            />
            {(['neutral', 'primary', 'success', 'warning', 'danger'] as const).map((tone) => (
              <Banner key={tone} tone={tone} title={tone}>
                {label}
              </Banner>
            ))}
            <View className="flex-row flex-wrap gap-ui-sm">
              {(['message', 'info', 'success', 'warning', 'error'] as const).map((tone) => (
                <Button key={tone} variant="secondary" size="sm" onPress={() => toast[tone](label)}>
                  {tone}
                </Button>
              ))}
            </View>
            <StateBlock kind="empty" title={t('暂无数据')} />
            <StateBlock kind="loading" title={t('加载中…')} />
            <StateBlock kind="error" title={t('加载失败')} message={label} onRetry={show} />
          </Sample>
          <Sample name="ActionBar · Sheet · ConfirmSheet">
            <Button variant="secondary" onPress={() => setPanel('sheet')}>
              Sheet
            </Button>
            <Button variant="reject" onPress={() => setPanel('danger')}>
              {t('删除')}
            </Button>
          </Sample>
          <ActionBar more={{ onPress: () => setPanel('sheet') }} />
          <ActionBar more={{ onPress: () => setPanel('sheet') }}>
            <Button className="flex-1" variant="reject" onPress={() => setPanel('danger')}>
              {t('驳回')}
            </Button>
            <Button className="flex-1" disabled={disabled} busy={busy} onPress={() => setPanel('default')}>
              {label}
            </Button>
          </ActionBar>
          <Sample name="ApprovalCard · ReadonlyField · AttachmentRow · Progress">
            <ApprovalCard
              index={0}
              count={1}
              tab="done"
              onPress={show}
              row={{
                id: 'demo',
                title: label,
                summary: t('审批意见'),
                status: 'approved',
                definition_name: t('审批'),
                initiator_id: 'demo',
                initiator_name: 'Demo',
                created_time: '',
                finished_time: null,
                urgent: true,
              }}
            />
            <QueryClientProvider client={client}>
              <ReadonlyField
                field={{ id: 'demo', label: t('标题'), type: 'text' }}
                value={value || label}
                files={{}}
              />
            </QueryClientProvider>
            <AttachmentRow
              file={{ original_name: label + '.pdf', size: 4096, type: 'document', ext: 'pdf' }}
              state={busy ? { phase: 'downloading', ratio: 0.5 } : undefined}
              onPress={show}
            />
            <Progress
              items={[
                { key: 'start', kind: 'start', title: t('发起审批'), state: 'done' },
                { key: 'next', kind: 'approval', title: label, state: 'current' },
              ]}
            />
          </Sample>
        </ScrollView>
      </Sheet>
      {panel === 'sheet' && (
        <Sheet title={t('更多操作')} hint={label} onClose={close}>
          <ListRow title={label} onPress={() => setPanel('default')} />
        </Sheet>
      )}
      {(panel === 'default' || panel === 'danger') && (
        <ConfirmSheet
          title={label}
          hint={t('说明')}
          tone={panel}
          confirmText={panel === 'danger' ? t('删除') : label}
          disabled={disabled}
          onClose={close}
          onConfirm={() => {
            close()
            show()
          }}
        >
          <Textarea placeholder={t('审批意见')} value={value} onChange={setValue} />
        </ConfirmSheet>
      )}
    </>
  )
}
