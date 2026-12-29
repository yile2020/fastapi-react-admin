import { useEffect, useRef, useState } from 'react'

import { b, s, type Demo, type Knob, type KnobSet, type KnobValues } from '../kit'

const select = (label: string, ...options: string[]): Knob => ({ kind: 'select', label, default: options[0]!, options })
const bool = (label: string, initial = false): Knob => ({ kind: 'bool', label, default: initial })
const text = (label: string, initial = ''): Knob => ({ kind: 'text', label, default: initial })
const state = { disabled: bool('禁用'), busy: bool('提交中') }
const device = {
  width: select('屏幕宽度', '390', '320'),
  dark: bool('深色模式'),
  language: select('语言', '中文', 'English'),
  platform: select('示例代码', '小程序', 'App'),
}

function Phone({ example }: { example: KnobValues }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [missing, setMissing] = useState(false)
  const ready = useRef(false)
  useEffect(() => {
    const send = () => frame.current?.contentWindow?.postMessage({ type: 'mobile-demo', example }, location.origin)
    const timeout = window.setTimeout(() => setMissing(!ready.current), 8000)
    function receive(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow || e.origin !== location.origin || e.data?.type !== 'mobile-ready') return
      window.clearTimeout(timeout)
      ready.current = true
      setMissing(false)
      send()
    }
    window.addEventListener('message', receive)
    send()
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
  }, [example])
  return (
    <div className="w-full overflow-auto">
      <div className="mx-auto w-fit rounded-[30px] border bg-foreground p-1.5 shadow-sm">
        <iframe
          ref={frame}
          title="小程序 H5 交互预览"
          src="/mobile-sandbox/index.html"
          width={Number(example.width)}
          height={440}
          className="block max-w-none rounded-[24px] border-0"
        />
      </div>
      {missing && <p className="mt-2 text-center text-sm text-muted-foreground">预览未响应，请检查手机端目录是否已构建并部署。</p>}
    </div>
  )
}

type Copy = [string, string]
type MobileDemo = {
  name: string
  zh: string
  summary: string
  use: string
  avoid: string
  knobs: KnobSet
  copy: Record<string, Copy>
}

function resolve({ name, copy }: MobileDemo, v: KnobValues): KnobValues {
  const en = v.language === 'English'
  const values: KnobValues = { ...v, name, en }
  for (const [key, pair] of Object.entries(copy)) {
    values[key] = v[key] || pair[en ? 1 : 0]
  }
  if (name === 'ConfirmSheet' && v.tone === 'danger' && !v.label) values.label = en ? 'Cancel purchase' : '取消采购'
  return values
}

function snippet(v: KnobValues) {
  const click = v.platform === 'App' ? 'onPress' : 'onClick'
  const prop = (...keys: string[]) => keys.map((key) => {
    const value = v[key]
    if (!value) return ''
    if (typeof value === 'boolean') return ' ' + key
    return ' ' + key + '={' + JSON.stringify(value) + '}'
  }).join('')
  const label = '{' + JSON.stringify(v.label) + '}'
  const action = prop('disabled', 'busy') + ' ' + click + '={submit}'
  const row = '<ListRow title=' + (v.en ? '"Office supplies"' : '"办公用品采购"') + ' icon="file-check" value="¥ 1,280" />'
  switch (v.name) {
    case 'Button':
      return '<Button' + prop('variant', 'size') + action + '>' + label + '</Button>'
    case 'Input':
      return '<Input value={value} onChange={setValue} placeholder=' + label + prop('maxLength', 'disabled', 'invalid') + ' />'
    case 'Tag':
      return '<Tag' + prop('tone') + '>' + label + '</Tag>'
    case 'ListRow':
      return '<ListRow title=' + label + ' icon="bell"' + prop('description', 'value', 'arrow', 'danger', 'disabled') + ' ' + click + '={open} />'
    case 'Group':
      return '<Group title=' + label + prop('footer') + '>\n  ' + row + '\n  <ListRow icon="id-card" title="' + (v.en ? 'Requested by" value="Employee B' : '申请人" value="员工乙') + '" />\n</Group>'
    case 'ActionBar': {
      const mode = s(v, 'mode')
      const more = b(v, 'more') || mode === '仅更多' ? ' more={openMore}' : ''
      if (mode === '仅更多') return '<ActionBar' + more + ' />'
      const ordinary = mode === '普通审批'
      const reject = ordinary ? '  <Button variant="reject"' + (v.busy || v.disabled ? ' disabled' : '') + ' ' + click + '={reject}>' + (v.en ? 'Reject' : '驳回') + '</Button>\n' : ''
      return '<ActionBar' + more + '>\n' + reject + '  <Button' + action + '>' + (ordinary ? v.en ? 'Approve' : '同意' : label) + '</Button>\n</ActionBar>'
    }
    default:
      return '<ConfirmSheet title=' + label + ' hint={' + JSON.stringify(v.description) + '}\n  confirmText=' + label + prop('tone', 'busy', 'disabled') + '\n  onConfirm={submit} onClose={close}>\n  <Textarea value={opinion} onChange={setOpinion} placeholder="' + (v.en ? 'Comments' : '审批意见') + '" />\n</ConfirmSheet>'
  }
}

const purchase: Copy = ['完成采购', 'Complete purchase']
const entries: MobileDemo[] = [
  {
    name: 'Button', zh: '按钮', summary: '主按钮至少高 48，小按钮至少高 32。提交中保留文案和宽度。',
    use: '触发明确的动作，如完成采购。', avoid: '同一区域只放一个主按钮，危险填充色留给最终确认。',
    knobs: { label: text('按钮文字'), variant: select('样式', 'primary', 'secondary', 'reject', 'danger'), size: select('尺寸', 'md', 'sm'), ...state },
    copy: { label: purchase },
  },
  {
    name: 'Input', zh: '输入框', summary: '单行输入，支持字数限制、禁用和错误状态。',
    use: '填写编号、姓名等短文本。', avoid: '长段审批意见使用多行输入。',
    knobs: { label: text('占位文字'), value: text('初始值'), maxLength: { kind: 'int', label: '最大字数', default: 32, min: 1, max: 128 }, invalid: bool('校验失败'), disabled: state.disabled },
    copy: { label: ['输入采购编号', 'Enter purchase ID'] },
  },
  {
    name: 'Tag', zh: '标签', summary: '用文字和颜色说明一条记录的状态。',
    use: '显示审批状态或业务状态。', avoid: '标签没有点击动作，需要操作时使用按钮。',
    knobs: { label: text('标签文字'), tone: select('语义', 'primary', 'neutral', 'success', 'warning', 'danger') },
    copy: { label: ['审批中', 'In review'] },
  },
  {
    name: 'ListRow', zh: '列表行', summary: '最小高度 52，支持图标、说明、当前值和箭头。',
    use: '显示一项设置或详情入口。', avoid: '静态信息不要带跳转箭头。',
    knobs: { label: text('标题'), description: text('说明'), value: text('右侧文字'), arrow: bool('箭头', true), danger: bool('危险操作'), disabled: state.disabled },
    copy: { label: ['审批提醒', 'Reminders'], description: ['有新进度时通知我', 'Notify me of updates'], value: ['已开启', 'On'] },
  },
  {
    name: 'Group', zh: '分组卡片', summary: '把有关联的列表行放在同一张卡片里，标题与行内容左对齐。',
    use: '组织申请信息或一组相关设置。', avoid: '不同主题的操作拆成多组。',
    knobs: { label: text('分组标题'), footer: text('底部说明') },
    copy: { label: ['基本信息', 'Details'], footer: ['金额已含税', 'Tax included'] },
  },
  {
    name: 'ActionBar', zh: '底部操作栏', summary: '主要动作在右侧，次要动作收进更多。只剩更多时自动铺满。',
    use: '固定页面的提交和办理入口。', avoid: '动作权限和顺序由页面决定，操作栏只负责排版。',
    knobs: { mode: select('布局', '普通审批', '业务办理', '仅更多'), label: text('业务按钮名'), more: bool('显示更多', true), ...state },
    copy: { label: purchase },
  },
  {
    name: 'ConfirmSheet', zh: '确认面板', summary: '左右等宽，返回保留输入，右侧写具体动作。',
    use: '提交前核对操作结果或填写意见。', avoid: '不需要再次确认时直接使用按钮。',
    knobs: { label: text('动作名称'), description: text('提示'), tone: select('类型', 'default', 'danger'), ...state },
    copy: { label: purchase, description: ['请核对采购编号和金额。', 'Check the purchase ID and amount.'] },
  },
]

export const MOBILE_DEMOS: Demo[] = entries.map((entry) => ({
  ...entry,
  id: 'mobile-' + entry.name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase(),
  group: 'phone',
  source: 'apps/miniprogram/src/components/mobile.tsx',
  knobs: { ...device, ...entry.knobs },
  render: (v) => <Phone example={resolve(entry, v)} />,
  code: (v) => snippet(resolve(entry, v)),
}))
