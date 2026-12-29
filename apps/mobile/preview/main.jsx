import './preview.css'
import { PortalHost } from '@rn-primitives/portal'
import { i18next } from '@admin/i18n'
import { BellIcon, FileCheckIcon, IdCardIcon, SearchIcon, XIcon } from 'lucide-react-native'
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { initReactI18next } from 'react-i18next'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { Uniwind } from 'uniwind'

import { ApprovalCard } from '@/components/approval-card'
import { AttachmentRow } from '@/components/attachment-list'
import { Progress, ReadonlyField } from '@/components/workflow'
import { ActionBar } from '@/components/ui/action-bar'
import { Avatar } from '@/components/ui/avatar'
import { Button, IconButton } from '@/components/ui/button'
import { Banner, StateBlock } from '@/components/ui/feedback'
import { CheckRow, Group, ListRow, SearchField } from '@/components/ui/grouped'
import { Icon } from '@/components/ui/icon'
import { Input, Textarea } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { ConfirmSheet, Sheet } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Segmented } from '@/components/ui/tabs'
import { Tag } from '@/components/ui/tag'
import { Text } from '@/components/ui/text'
import { toast, Toaster } from '@/components/ui/toast'

const query = new URLSearchParams(location.search)
const flag = (key) => query.get(key) === 'true'
const option = (key, values, fallback) => (values.includes(query.get(key)) ? query.get(key) : fallback)
const integer = (key, fallback, limit) =>
  Math.min(limit, Math.max(1, Math.floor(Number(query.get(key))) || fallback))
const en = flag('en') || query.get('language') === 'English'
const tr = (zh, english) => (en ? english : zh)
const lang = tr('zh-CN', 'en-US')
const name = query.get('name') || 'Button'
const label = query.get('label') ?? tr('完成采购', 'Complete purchase')
const description = query.get('description') ?? ''
const disabled = flag('disabled')
const maxLength = integer('maxLength', 32, 4096)
const tone = option('tone', ['neutral', 'primary', 'success', 'warning', 'danger'], 'neutral')
const mode = option('mode', ['普通审批', '业务办理', '仅更多'], '普通审批')
const icon = { search: SearchIcon, close: XIcon, 'file-check': FileCheckIcon }[query.get('icon')] ?? BellIcon
const moreLabel = tr('更多操作', 'More actions')
const approved = tr('同意', 'Approve')
const rejected = tr('驳回', 'Reject')
const purchase = tr('办公用品采购', 'Office supplies')
const done = tr('操作成功', 'Action completed')

document.documentElement.lang = lang
Uniwind.setTheme(flag('dark') ? 'dark' : 'light')
// 示例文案由外框传入，组件内部仅需要这几个翻译，避免把整个后台词典放进预览。
i18next.use(initReactI18next).init({
  lng: lang,
  fallbackLng: false,
  resources: {
    'en-US': {
      translation: {
        返回: 'Back',
        关闭: 'Close',
        更多: 'More',
        更多操作: 'More actions',
        重试: 'Retry',
        已通过: 'Approved',
        审批中: 'In review',
        已驳回: 'Rejected',
        加急: 'Urgent',
      },
    },
    'zh-CN': { translation: {} },
  },
})

function Preview() {
  const [value, setValue] = useState(query.get('value') ?? '')
  const [checked, setChecked] = useState(flag('checked'))
  const [open, show] = useState(name === 'Sheet' || name === 'ConfirmSheet')
  const [more, setMore] = useState(false)
  const [loading, wait] = useState(false)
  const busy = flag('busy') || loading
  function trigger() {
    wait(true)
    setTimeout(() => {
      wait(false)
      show(false)
      toast.success(done)
    }, 800)
  }
  const details = <ListRow icon={FileCheckIcon} title={purchase} value="¥ 1,280" />
  const input = { value, onChange: setValue, placeholder: label, maxLength, disabled, invalid: flag('invalid') }
  const inform = () => toast.info(label)
  function example() {
    switch (name) {
      case 'Button':
        return (
          <Button
            variant={option('variant', ['primary', 'secondary', 'reject', 'danger'], 'primary')}
            size={option('size', ['md', 'sm'], 'md')}
            disabled={disabled}
            busy={busy}
            onPress={trigger}
          >
            {label}
          </Button>
        )
      case 'IconButton':
        return <IconButton label={label} icon={icon} disabled={disabled} onPress={inform} />
      case 'Input':
      case 'Textarea': {
        const Control = name === 'Input' ? Input : Textarea
        return (
          <>
            <Control {...input} />
            <Text className="text-right text-ui-caption text-muted-foreground">
              {value.length} / {maxLength}
            </Text>
          </>
        )
      }
      case 'SearchField':
        return <SearchField value={value} onChange={setValue} placeholder={label} disabled={disabled} />
      case 'CheckRow':
        return (
          <Group className="mx-0">
            <CheckRow
              title={label}
              checked={checked}
              multiple={flag('multiple')}
              disabled={disabled}
              onPress={() => setChecked(!checked)}
            />
          </Group>
        )
      case 'Tag':
        return (
          <Group className="mx-0">
            <ListRow title={purchase} value={<Tag tone={tone}>{label}</Tag>} />
          </Group>
        )
      case 'Avatar':
        return <Avatar name={label} size={integer('size', 44, 128)} />
      case 'Divider':
      case 'Separator':
        return (
          <Group className="mx-0">
            {details}
            <Separator />
            <ListRow title={label} />
          </Group>
        )
      case 'Skeleton':
        return <Skeleton lines={integer('lines', 3, 12)} />
      case 'ListRow':
        return (
          <Group className="mx-0">
            <ListRow
              title={label}
              description={description}
              value={value}
              icon={BellIcon}
              arrow={flag('arrow')}
              disabled={disabled}
              danger={flag('danger')}
              onPress={inform}
            />
          </Group>
        )
      case 'Group':
        return (
          <Group className="mx-0" title={label} footer={query.get('footer')}>
            {details}
            <ListRow
              first={false}
              title={tr('申请人', 'Requested by')}
              icon={IdCardIcon}
              value={tr('员工乙', 'Employee B')}
            />
          </Group>
        )
      case 'Segmented':
        return (
          <Segmented
            value={value || 'todo'}
            onChange={setValue}
            options={[
              { value: 'todo', label: tr('待办', 'Pending'), count: 3 },
              { value: 'done', label: tr('已办', 'Done') },
              { value: 'cc', label: tr('抄送', 'CC') },
            ]}
          />
        )
      case 'ActionBar':
      case 'Sheet':
      case 'ConfirmSheet':
        return (
          <>
            <Group className="mx-0">{details}</Group>
            {name !== 'ActionBar' && !open && (
              <Button variant="secondary" onPress={() => show(true)}>
                {tr('重新打开', 'Open again')}
              </Button>
            )}
          </>
        )
      case 'Banner':
        return (
          <Banner tone={tone} title={label}>
            {description}
          </Banner>
        )
      case 'Toast':
        return (
          <Button
            onPress={() =>
              toast[option('tone', ['info', 'message', 'warning', 'success', 'error'], 'message')](label, {
                description,
              })
            }
          >
            {label}
          </Button>
        )
      case 'StateBlock':
        return (
          <StateBlock
            title={label}
            message={description}
            kind={option('kind', ['empty', 'loading', 'error'], 'empty')}
            onRetry={trigger}
          />
        )
      case 'ApprovalCard':
        return (
          <ApprovalCard
            row={{
              id: 'demo',
              title: label,
              summary: description,
              status: 'approved',
              initiator_id: 'demo',
              initiator_name: tr('员工乙', 'Employee B'),
              definition_name: purchase,
              created_time: '',
              finished_time: null,
            }}
            tab="done"
            index={0}
            count={1}
            onPress={inform}
          />
        )
      case 'ReadonlyField':
        return (
          <Group className="mx-0">
            <View className="p-ui-lg gap-ui-xs">
              <Text className="text-ui-secondary text-muted-foreground">{label}</Text>
              <ReadonlyField field={{ id: 'demo', label, type: 'text' }} files={{}} value={value} />
            </View>
          </Group>
        )
      case 'Progress':
        return (
          <Progress
            items={[
              { key: 'start', kind: 'start', state: 'done', title: tr('发起申请', 'Submitted') },
              { key: 'review', kind: 'approval', state: 'current', title: label, note: description },
            ]}
          />
        )
      case 'AttachmentRow':
        return (
          <Group className="mx-0">
            <AttachmentRow
              onPress={inform}
              file={{ type: 'document', ext: 'pdf', original_name: label, size: 4096 }}
              state={busy ? { phase: 'downloading', ratio: 0.5 } : undefined}
            />
          </Group>
        )
      default:
        return <StateBlock kind="error" title={tr('未知组件', 'Unknown component')} />
    }
  }
  return (
    <View
      className="bg-background flex-1"
      style={{ width: '100%', maxWidth: query.get('width') === '320' ? 320 : 390 }}
    >
      <View className="flex-1 gap-ui-xl p-ui-lg">
        <View className="flex-row items-center gap-ui-md">
          <View className="size-ui-touch rounded-ui-button bg-primary-soft items-center justify-center">
            <Icon as={FileCheckIcon} className="text-primary-text size-ui-xl" />
          </View>
          <View className="flex-1 gap-ui-xs">
            <Text className="text-ui-title font-semibold">{tr('采购申请', 'Purchase request')}</Text>
            <Text className="text-ui-caption text-muted-foreground font-mono">PO-0123</Text>
          </View>
        </View>
        <View className="gap-ui-sm">{example()}</View>
        <Text className="text-ui-caption text-muted-foreground">
          {tr('网页预览，以真机为准', 'Web preview. Verify on device.')}
        </Text>
      </View>
      {name === 'ActionBar' && (
        <ActionBar more={flag('more') || mode === '仅更多' ? { onPress: () => setMore(true) } : undefined}>
          {mode === '普通审批' && (
            <Button
              className="flex-1"
              variant="reject"
              disabled={busy || disabled}
              onPress={() => toast.info(rejected)}
            >
              {rejected}
            </Button>
          )}
          {mode !== '仅更多' && (
            <Button className="flex-1" busy={busy} disabled={disabled} onPress={trigger}>
              {mode === '普通审批' ? approved : label}
            </Button>
          )}
        </ActionBar>
      )}
      {open && name === 'ConfirmSheet' && (
        <ConfirmSheet
          title={label}
          hint={description}
          confirmText={label}
          tone={tone === 'danger' ? 'danger' : 'default'}
          busy={busy}
          disabled={disabled}
          onClose={() => show(false)}
          onConfirm={trigger}
        >
          <Textarea value={value} onChange={setValue} placeholder={tr('审批意见', 'Comments')} />
        </ConfirmSheet>
      )}
      {(more || (open && name === 'Sheet')) && (
        <Sheet
          title={more ? moreLabel : label}
          hint={description}
          busy={busy}
          onClose={() => {
            setMore(false)
            show(false)
          }}
        >
          <ListRow
            title={tr('转交', 'Transfer')}
            arrow
            onPress={() => {
              setMore(false)
              show(false)
              toast.success(done)
            }}
          />
        </Sheet>
      )}
      <PortalHost />
      <Toaster />
    </View>
  )
}
createRoot(document.getElementById('root')).render(
  <SafeAreaProvider>
    <Preview />
  </SafeAreaProvider>,
)
