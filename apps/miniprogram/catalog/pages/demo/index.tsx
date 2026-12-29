import { View } from '@tarojs/components'
import { useEffect, useState } from 'react'

import { ActionBar, Button, ConfirmSheet, Group, Input, ListRow, Sheet, Tag, Textarea } from '@/components/mobile'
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
}

export default function CatalogPage() {
  const query = new URLSearchParams(window.location.search)
  const props = Object.fromEntries(query)
  const flag = (name: string) => query.get(name) === 'true'
  const variant = props.variant
  const tone = props.tone
  return (
    <ExamplePage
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
  const [open, show] = useState(v.name === 'ConfirmSheet')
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
        {v.name === 'Input' && <View className='demo-field'>
          <Input value={value} onChange={setValue} placeholder={label} invalid={v.invalid} disabled={disabled} maxLength={v.maxLength} />
          <View className='demo-count'>{value.length} / {v.maxLength}</View>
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
        {(v.name === 'ActionBar' || v.name === 'ConfirmSheet') && summary}
        {notice && <View className='demo-notice'>{notice}</View>}
        {v.name === 'ConfirmSheet' && !open && <View className='demo-inline'>
          <Button variant='secondary' onClick={() => show(true)}>{tr('重新打开', 'Open again')}</Button>
        </View>}
      </View>
      {v.name === 'ActionBar' && <ActionBar more={v.more || v.mode === '仅更多' ? () => options(true) : undefined}>
        {v.mode === '普通审批' && <Button disabled={busy || disabled} variant='reject' onClick={() => feedback(reject)}>{reject}</Button>}
        {v.mode !== '仅更多' && <Button disabled={disabled} busy={busy} onClick={trigger}>{action}</Button>}
      </ActionBar>}
      {open && <ConfirmSheet title={label} hint={v.description} tone={v.tone === 'danger' ? 'danger' : 'default'}
        confirmText={label} busy={busy} disabled={disabled} onConfirm={trigger} onClose={() => show(false)}>
        <View className='demo-opinion'><Textarea value={value} onChange={setValue} placeholder={tr('审批意见', 'Comments')} /></View>
      </ConfirmSheet>}
      {more && <Sheet title={tr('更多操作', 'More actions')} onClose={() => options(false)}>
        <ListRow title={tr('转交', 'Transfer')} arrow onClick={() => { options(false); feedback(done) }} />
      </Sheet>}
    </View>
  )
}
