import { b, n, s, type KnobValues } from '../kit'

// 可编辑文案始终放进 JSX 字符串表达式，保留引号、换行和花括号。
export function appSnippet(v: KnobValues): string {
  const en = b(v, 'en') || v.language === 'English'
  const tr = (zh: string, english: string) => JSON.stringify(en ? english : zh)
  const prop = (key: string) => JSON.stringify(s(v, key))
  const label = prop('label')
  const hint = prop('description')
  const value = prop('value')
  const flag = (key: string) => (b(v, key) ? ' ' + key : '')
  const disabled = flag('disabled')
  const state = disabled + flag('busy')
  const invalid = flag('invalid')
  const input = `value={value} onChange={setValue} placeholder={${label}}`
  const initial = `const [value, setValue] = useState(${value})\n\nreturn `
  const kind = s(v, 'name')
  switch (kind) {
    case 'Button':
      return `<Button variant={${prop('variant')}} size={${prop('size')}}${state} onPress={submit}>\n  {${label}}\n</Button>`
    case 'IconButton': {
      const icon =
        v.icon === 'search'
          ? 'SearchIcon'
          : v.icon === 'close'
            ? 'XIcon'
            : v.icon === 'file-check'
              ? 'FileCheckIcon'
              : 'BellIcon'
      return `<IconButton icon={${icon}} label={${label}}${disabled} onPress={open} />`
    }
    case 'Input':
    case 'Textarea':
      return initial + `<${kind} ${input}\n  maxLength={${n(v, 'maxLength') || 32}}${invalid}${disabled} />`
    case 'SearchField':
      return initial + `<SearchField ${input}${disabled} />`
    case 'CheckRow':
      return `const [checked, setChecked] = useState(${b(v, 'checked')})\n\nreturn <CheckRow title={${label}} checked={checked}${flag('multiple')}${disabled}\n  onPress={() => setChecked(!checked)} />`
    case 'Tag':
      return `<Tag tone={${prop('tone')}}>{${label}}</Tag>`
    case 'Avatar':
      return `<Avatar name={${label}} size={${n(v, 'size') || 44}} />`
    case 'Separator':
    case 'Divider':
      return '<Separator />'
    case 'Skeleton':
      return `<Skeleton lines={${n(v, 'lines') || 3}} />`
    case 'ListRow':
      return `<ListRow title={${label}} icon={BellIcon}\n  description={${hint}} value={${value}}${flag('arrow')}${flag('danger')}${disabled}\n  onPress={open} />`
    case 'Group':
      return `<Group title={${label}} footer={${prop('footer')}}>\n  <ListRow icon={FileCheckIcon} title={${tr('办公用品采购', 'Office supplies')}} value="¥ 1,280" />\n  <ListRow first={false} icon={IdCardIcon} title={${tr('申请人', 'Requested by')}} value={${tr('员工乙', 'Employee B')}} />\n</Group>`
    case 'Segmented':
      return `const [value, setValue] = useState(${v.value ? value : '"todo"'})\n\nreturn <Segmented value={value} onChange={setValue} options={[\n  { value: 'todo', label: ${tr('待办', 'Pending')}, count: 3 },\n  { value: 'done', label: ${tr('已办', 'Done')} },\n  { value: 'cc', label: 'CC' },\n]} />`
    case 'ActionBar': {
      const more = b(v, 'more') || v.mode === '仅更多' ? ' more={{ onPress: openMore }}' : ''
      if (v.mode === '仅更多') return `<ActionBar${more} />`
      const normal = v.mode === '普通审批'
      const reject = normal
        ? `  <Button className="flex-1" variant="reject"${b(v, 'busy') ? ' disabled' : disabled} onPress={reject}>{${tr('驳回', 'Reject')}}</Button>\n`
        : ''
      return `<ActionBar${more}>\n${reject}  <Button className="flex-1"${state} onPress={submit}>{${normal ? tr('同意', 'Approve') : label}}</Button>\n</ActionBar>`
    }
    case 'Sheet':
      return `<Sheet title={${label}} hint={${hint}}${flag('busy')} onClose={close}>\n  <ListRow title={${tr('转交', 'Transfer')}} arrow onPress={transfer} />\n</Sheet>`
    case 'ConfirmSheet':
      return (
        initial +
        `<ConfirmSheet title={${label}} hint={${hint}}\n  tone={${prop('tone')}} confirmText={${label}}${state}\n  onConfirm={submit} onClose={close}>\n  <Textarea value={value} onChange={setValue} placeholder={${tr('审批意见', 'Comments')}} />\n</ConfirmSheet>`
      )
    case 'Banner':
      return `<Banner tone={${prop('tone')}} title={${label}}>{${hint}}</Banner>`
    case 'Toast': {
      const tone = ['info', 'success', 'warning', 'error'].includes(s(v, 'tone')) ? v.tone : 'message'
      return `toast.${tone}(${label}, { description: ${hint} })`
    }
    case 'StateBlock':
      return `<StateBlock kind={${prop('kind')}} title={${label}} message={${hint}}${v.kind === 'error' ? ' onRetry={retry}' : ''} />`
    case 'ApprovalCard':
      return `<ApprovalCard row={{ ...row, title: ${label}, summary: ${hint} }}\n  tab="done" index={index} count={rows.length} onPress={open} />`
    case 'ReadonlyField':
      return `<ReadonlyField field={{ id: 'note', type: 'text', label: ${label} }} value={${value}} files={{}} />`
    case 'Progress':
      return `<Progress items={[\n  { key: 'start', kind: 'start', state: 'done', title: ${tr('发起申请', 'Submitted')} },\n  { key: 'review', kind: 'approval', state: 'current', title: ${label}, note: ${hint} },\n]} />`
    case 'AttachmentRow':
      return `<AttachmentRow file={{ ...file, original_name: ${label} }}${b(v, 'busy') ? " state={{ phase: 'downloading', ratio: 0.5 }}" : ''} onPress={open} />`
    default:
      return ''
  }
}
