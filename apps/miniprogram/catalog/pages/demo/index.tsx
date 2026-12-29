import { View } from '@tarojs/components'
import { useEffect, useState } from 'react'

import {
  ActionBar, Avatar, Banner, Button, CheckRow, ConfirmSheet, Group, IconButton, Input, ListRow,
  SearchField, Segmented, Separator, Sheet, Skeleton, StateBlock, Tag, Textarea, toast,
} from '@/components/mobile'
import { ApprovalCard, AttachmentRow, Progress, ReadonlyField } from '@/components/mobile-workflow'
import { Icon } from '@/components/ui'

type Example = {
  name: string
  label: string
  en: boolean
  dark: boolean
  variant: 'primary' | 'secondary' | 'reject' | 'danger'
  size: 'md' | 'sm'
  tone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger'
  busy: boolean
  disabled: boolean
  invalid: boolean
  maxLength: number
  value: string
  arrow: boolean
  danger: boolean
  description: string
  footer: string
  more: boolean
  mode: string
  icon: string
  checked: boolean
  multiple: boolean
  avatarSize: number
  lines: number
  kind: 'error' | 'empty' | 'loading'
}

export default function CatalogPage() {
  const query = new URLSearchParams(window.location.search)
  const props = Object.fromEntries(query)
  const flag = (name: string) => query.get(name) === 'true'
  const variant = props.variant
  const tone = props.tone
  return (
    <ExamplePage
      icon={props.icon === 'close' ? 'x' : props.icon || 'bell'} checked={flag('checked')} multiple={flag('multiple')}
      avatarSize={Math.min(128, Math.max(24, Number(props.size) || 44))}
      lines={Math.min(8, Math.max(1, Number(props.lines) || 3))}
      kind={props.kind === 'error' || props.kind === 'loading' ? props.kind : 'empty'}
      name={props.name} label={props.label} value={props.value} description={props.description} footer={props.footer}
      mode={props.mode} more={flag('more')} en={flag('en')} dark={flag('dark')} arrow={flag('arrow')}
      busy={flag('busy')} disabled={flag('disabled')} invalid={flag('invalid')} danger={flag('danger')}
      maxLength={Number(props.maxLength) || 128} size={props.size === 'sm' ? 'sm' : 'md'}
      variant={variant === 'danger' || variant === 'secondary' || variant === 'reject' ? variant : 'primary'}
      tone={tone === 'danger' || tone === 'success' || tone === 'warning' || tone === 'primary' ? tone : 'neutral'}
    />
  )
}

function ExamplePage(v: Example) {
  const [value, setValue] = useState(v.value || '')
  const [checked, check] = useState(v.checked)
  const panel = v.name === 'ConfirmSheet' || v.name === 'Sheet'
  const [open, show] = useState(panel)
  const [more, options] = useState(false)
  const [notice, feedback] = useState('')
  const [loading, wait] = useState(false)
  const tr = (zh: string, en: string) => v.en ? en : zh
  const done = tr('操作完成', 'Done')
  useEffect(() => {
    if (!loading) return
    const timer = setTimeout(() => { wait(false); show(false); feedback(done) }, 900)
    return () => clearTimeout(timer)
  }, [loading, done])
  const { label, disabled } = v
  const busy = v.busy || loading
  const purchase = tr('办公用品采购', 'Office supplies')
  const approve = tr('同意', 'Approve')
  const reject = tr('驳回', 'Reject')
  const action = v.mode === '普通审批' ? approve : label
  const row = <ListRow title={purchase} icon='file-check' value='¥ 1,280' />
  const trigger = () => { feedback(''); wait(true) }
  const summary = <Group>{row}</Group>
  const Control = v.name === 'Input' ? Input : Textarea
  return (
    <View className={v.dark ? 'page demo mobile-dark' : 'page demo mobile-light'}>
      <View className='demo-head'>
        <View className='demo-icon'><Icon name='file-check' /></View>
        <View>
          <View className='demo-title'>{tr('采购申请', 'Purchase request')}</View>
          <View className='demo-id mono'>PO-0123</View>
        </View>
      </View>
      <View className='demo-content'>
        {v.name === 'Button' && <View className='demo-inline'>
          <Button variant={v.variant} size={v.size} disabled={disabled} busy={busy} onClick={trigger}>{label}</Button>
        </View>}
        {v.name === 'IconButton' && <View className='demo-inline'>
          <IconButton icon={v.icon} label={label} disabled={disabled} onClick={() => feedback(label)} />
        </View>}
        {(v.name === 'Input' || v.name === 'Textarea') && <View className='demo-field'>
          <Control value={value} onChange={setValue} placeholder={label} invalid={v.invalid} disabled={disabled} maxLength={v.maxLength} />
          <View className='demo-count'>{value.length} / {v.maxLength}</View>
        </View>}
        {v.name === 'SearchField' && <SearchField placeholder={label} value={value} disabled={disabled} onChange={setValue} />}
        {v.name === 'CheckRow' && <Group>
          <CheckRow title={label} checked={checked} multiple={v.multiple} disabled={disabled} onClick={() => check(!checked)} />
        </Group>}
        {v.name === 'Avatar' && <View className='demo-field'><Avatar name={label} size={v.avatarSize} /></View>}
        {v.name === 'Separator' && <View className='card'>
          <View>{purchase}</View><Separator /><View>¥ 1,280</View>
        </View>}
        {v.name === 'Skeleton' && <Skeleton lines={v.lines} />}
        {v.name === 'Segmented' && <Segmented value={value || 'todo'} onChange={setValue} options={[
          { value: 'todo', label: tr('待办', 'Pending'), count: 3 },
          { value: 'done', label: tr('已办', 'Done') },
          { value: 'cc', label: 'CC' },
        ]} />}
        {v.name === 'Banner' && <Banner title={label} tone={v.tone}>{v.description}</Banner>}
        {v.name === 'Toast' && <View className='demo-inline'>
          <Button onClick={() => toast(label)}>{label}</Button>
        </View>}
        {v.name === 'StateBlock' && <StateBlock kind={v.kind} title={label} message={v.description} onRetry={trigger} />}
        {v.name === 'ApprovalCard' && <Group>
          <ApprovalCard row={{
            id: 'demo', title: label, summary: v.description, status: 'approved',
            initiator_id: 'demo', initiator_name: tr('员工乙', 'Employee B'), definition_name: purchase,
            created_time: '', finished_time: null,
          }} tab='done' onClick={() => feedback(label)} />
        </Group>}
        {v.name === 'ReadonlyField' && <View className='card'>
          <ReadonlyField field={{ id: 'note', type: 'text', label }}>{value}</ReadonlyField>
        </View>}
        {v.name === 'Progress' && <Progress items={[
          { key: 'start', kind: 'start', state: 'done', title: tr('发起申请', 'Submitted') },
          { key: 'review', kind: 'approval', state: 'current', title: label, note: v.description },
        ]} />}
        {v.name === 'AttachmentRow' && <View className='card'>
          <AttachmentRow file={{ id: 'demo', original_name: label, size: 4096 }} busy={busy} onClick={trigger} />
        </View>}
        {v.name === 'Tag' && <Group><ListRow title={purchase} value={<Tag tone={v.tone}>{label}</Tag>} /></Group>}
        {v.name === 'ListRow' && <Group>
          <ListRow title={label} icon='bell' description={v.description} value={v.value} arrow={v.arrow} danger={v.danger} disabled={disabled}
            onClick={() => feedback(label)} />
        </Group>}
        {v.name === 'Group' && <Group title={label} footer={v.footer}>
          {row}
          <ListRow title={tr('申请人', 'Requested by')} icon='id-card' value={tr('员工乙', 'Employee B')} />
        </Group>}
        {(v.name === 'ActionBar' || panel) && summary}
        {notice && <View className='demo-notice'>{notice}</View>}
        {panel && !open && <View className='demo-inline'>
          <Button variant='secondary' onClick={() => show(true)}>{tr('重新打开', 'Open again')}</Button>
        </View>}
      </View>
      {v.name === 'ActionBar' && <ActionBar more={v.more || v.mode === '仅更多' ? () => options(true) : undefined}>
        {v.mode === '普通审批' && <Button disabled={busy || disabled} variant='reject' onClick={() => feedback(reject)}>{reject}</Button>}
        {v.mode !== '仅更多' && <Button disabled={disabled} busy={busy} onClick={trigger}>{action}</Button>}
      </ActionBar>}
      {open && v.name === 'ConfirmSheet' && <ConfirmSheet title={label} hint={v.description} tone={v.tone === 'danger' ? 'danger' : 'default'}
        confirmText={label} busy={busy} disabled={disabled} onConfirm={trigger} onClose={() => show(false)}>
        <View className='demo-opinion'><Textarea value={value} onChange={setValue} placeholder={tr('审批意见', 'Comments')} /></View>
      </ConfirmSheet>}
      {(more || (open && v.name === 'Sheet')) && <Sheet title={more ? tr('更多操作', 'More actions') : label}
        hint={more ? undefined : v.description} busy={!more && busy} onClose={() => { options(false); show(false) }}>
        <ListRow title={tr('转交', 'Transfer')} arrow disabled={!more && busy} onClick={() => { show(false); options(false); feedback(done) }} />
      </Sheet>}
    </View>
  )
}
