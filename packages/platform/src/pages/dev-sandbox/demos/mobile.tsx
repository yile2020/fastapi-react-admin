import { useQuery } from '@tanstack/react-query'

import { Button } from '@admin/ui/components/button'

import { appSnippet } from './app-snippets'
import { b, s, type Demo, type Knob, type KnobSet, type KnobValues } from '../kit'

const select = (label: string, ...options: string[]): Knob => ({ kind: 'select', label, default: options[0]!, options })
const bool = (label: string, initial = false): Knob => ({ kind: 'bool', label, default: initial })
const text = (label: string, initial = ''): Knob => ({ kind: 'text', label, default: initial })
const state = { disabled: bool('禁用'), busy: bool('提交中') }
const device = {
  width: select('屏幕宽度', '390', '320'),
  dark: bool('深色模式'),
  language: select('语言', '中文', 'English'),
}

function Phone({ example, app }: { example: KnobValues; app: boolean }) {
  const root = app ? '/app-sandbox/' : '/mobile-sandbox/'
  const path = root + 'index.html'
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(example)) params.set(key, String(value))
  // 更换参数时重建子窗口，避免返回键只退回旧预览、代码和控件仍停在新值。
  const src = path + '?' + params.toString()
  // 只起 Vite 时，找不到的 HTML 也可能以 200 返回后台入口，不能让 iframe 反复套后台。
  const { data: available, isFetching, refetch } = useQuery({
    queryKey: ['sandbox-preview', path],
    queryFn: async ({ signal }) => {
      const response = await fetch(path, { signal })
      return response.ok && (await response.text()).includes(app ? '<title>App · Component preview</title>' : root)
    },
    retry: false,
    staleTime: 30_000,
  })
  return (
    <div className="w-full overflow-auto">
      <div className="mx-auto w-fit rounded-[30px] border bg-foreground p-1.5 shadow-sm">
        {available ? (
          <iframe
            key={src}
            title={app ? '手机 App 网页预览' : '小程序 H5 交互预览'}
            src={src}
            width={Number(example.width)}
            height={440}
            className="block max-w-none rounded-[24px] border-0"
          />
        ) : (
          <div className="flex h-[440px] flex-col items-center justify-center gap-3 rounded-[24px] bg-background p-6 text-center text-sm" style={{ width: Number(example.width) }}>
            {isFetching ? '正在检查预览…' : <>
              <strong>预览还没构建</strong>
              <span>在仓库根目录运行</span>
              <code className="break-all text-xs">{app ? 'pnpm install --frozen-lockfile && (cd apps/mobile/preview && pnpm install --frozen-lockfile && pnpm build)' : 'pnpm --filter @admin/miniprogram catalog:h5'}</code>
              <span>将 {app ? 'apps/mobile/preview/dist' : 'apps/miniprogram/dist/catalog'} 的内容放到同源 {root}</span>
              <Button variant="outline" onClick={() => void refetch()}>重新检查</Button>
            </>}
          </div>
        )}
      </div>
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
  if (name === 'StateBlock' && v.kind !== 'empty') {
    const error = v.kind === 'error'
    values.label = v.label || (error ? en ? 'Could not load' : '加载失败' : en ? 'Loading' : '加载中')
    values.description = v.description || (error ? en ? 'Try again later.' : '请稍后重试。' : '')
  }
  if (name === 'ConfirmSheet' && v.tone === 'danger' && !v.label) values.label = en ? 'Cancel purchase' : '取消采购'
  return values
}

function snippet(v: KnobValues) {
  const click = 'onClick'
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
    case 'IconButton':
      return '<IconButton icon={' + JSON.stringify(v.icon === 'close' ? 'x' : v.icon) + '} label=' + label + action + ' />'
    case 'Textarea':
      return '<Textarea value={value} onChange={setValue} placeholder=' + label + prop('maxLength', 'disabled', 'invalid') + ' />'
    case 'SearchField':
      return '<SearchField value={value} onChange={setValue} placeholder=' + label + prop('disabled') + ' />'
    case 'CheckRow':
      return 'const [checked, setChecked] = useState(' + b(v, 'checked') + ')\n\nreturn <CheckRow title=' + label + ' checked={checked}' + prop('multiple', 'disabled') + ' onClick={() => setChecked(!checked)} />'
    case 'Avatar':
      return '<Avatar name=' + label + prop('size') + ' />'
    case 'Separator':
      return '<Separator />'
    case 'Skeleton':
      return '<Skeleton' + prop('lines') + ' />'
    case 'Segmented':
      return '<Segmented value={value} onChange={setValue} options={' + JSON.stringify([
        { value: 'todo', label: v.en ? 'Pending' : '待办', count: 3 },
        { value: 'done', label: v.en ? 'Done' : '已办' },
        { value: 'cc', label: 'CC' },
      ], null, 2) + '} />'
    case 'Sheet':
      return '<Sheet title=' + label + ' hint={' + JSON.stringify(v.description) + '}' + prop('busy') + ' onClose={close}>\n  <ListRow title="' + (v.en ? 'Transfer' : '转交') + '" arrow onClick={transfer} />\n</Sheet>'
    case 'Banner':
      return '<Banner title=' + label + prop('tone') + '>{' + JSON.stringify(v.description) + '}</Banner>'
    case 'Toast':
      return 'toast(' + JSON.stringify(v.label) + ')'
    case 'StateBlock':
      return '<StateBlock title=' + label + prop('kind') + ' message={' + JSON.stringify(v.description) + '}' + (v.kind === 'error' ? ' onRetry={retry}' : '') + ' />'
    case 'ApprovalCard':
      return '<ApprovalCard row={{ ...row, title: ' + JSON.stringify(v.label) + ', summary: ' + JSON.stringify(v.description) + ' }} tab="done" onClick={open} />'
    case 'ReadonlyField':
      return '<ReadonlyField field={{ id: "note", type: "text", label: ' + JSON.stringify(v.label) + ' }}>{' + JSON.stringify(v.value) + '}</ReadonlyField>'
    case 'Progress':
      return '<Progress items={' + JSON.stringify([
        { key: 'start', kind: 'start', state: 'done', title: v.en ? 'Submitted' : '发起申请' },
        { key: 'review', kind: 'approval', state: 'current', title: v.label, note: v.description },
      ], null, 2) + '} />'
    case 'AttachmentRow':
      return '<AttachmentRow file={{ ...file, original_name: ' + JSON.stringify(v.label) + ' }}' + prop('busy') + ' onClick={open} />'
    default:
      return '<ConfirmSheet title=' + label + ' hint={' + JSON.stringify(v.description) + '}\n  confirmText=' + label + prop('tone', 'busy', 'disabled') + '\n  onConfirm={submit} onClose={close}>\n  <Textarea value={opinion} onChange={setOpinion} placeholder="' + (v.en ? 'Comments' : '审批意见') + '" />\n</ConfirmSheet>'
  }
}

const purchase: Copy = ['完成采购', 'Complete purchase']
const business = ['ApprovalCard', 'ReadonlyField', 'Progress', 'AttachmentRow']
const caption = text('标题')
const description = text('说明')
const variantTone = select('语义', 'primary', 'neutral', 'success', 'warning', 'danger')
const disabled = state.disabled
const busy = state.busy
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
  {
    name: 'IconButton', zh: '图标按钮', summary: '44 像素点按区，必须提供读屏名称。',
    use: '在紧凑区域放置含义明确的单个动作。', avoid: '业务动作含义不明确时用文字按钮。',
    knobs: { label: text('读屏名称'), icon: select('图标', 'bell', 'search', 'close', 'file-check'), disabled },
    copy: { label: ['提醒我', 'Remind me'] },
  },
  {
    name: 'Textarea', zh: '多行输入', summary: '填写较长的审批意见或采购原因。',
    use: '需要换行的输入内容。', avoid: '短编号使用单行输入。',
    knobs: { label: text('占位文字'), value: text('初始值'), maxLength: { kind: 'int', label: '最大字数', default: 128, min: 1, max: 512 }, invalid: bool('校验失败'), disabled },
    copy: { label: ['填写审批意见', 'Enter comments'] },
  },
  {
    name: 'SearchField', zh: '搜索框', summary: '带放大镜的单行检索入口。',
    use: '按关键字查找选项或人员。', avoid: '表单正文请使用输入框。',
    knobs: { label: text('占位文字'), value: text('关键词'), disabled },
    copy: { label: ['搜索申请人', 'Search requesters'] },
  },
  {
    name: 'CheckRow', zh: '选择行', summary: '圆形表示单选，方形表示多选，整行可点。',
    use: '在有限选项里选择一项或多项。', avoid: '需要进入详情时用列表行。',
    knobs: { label: caption, checked: bool('选中', true), multiple: bool('多选'), disabled },
    copy: { label: ['通知申请人', 'Notify requester'] },
  },
  {
    name: 'Avatar', zh: '头像', summary: '圆形头像，无图时显示名称首字。',
    use: '识别人员。', avoid: '功能分类使用图标。',
    knobs: { label: text('名称'), size: { kind: 'int', label: '直径', min: 24, max: 96, default: 44 } },
    copy: { label: ['员工乙', 'Employee B'] },
  },
  {
    name: 'Separator', zh: '分隔线', summary: '在同组相邻内容之间划分阅读区域。',
    use: '连续展示的两项需要边界时。', avoid: '列表行已带分隔线，避免重复添加。',
    knobs: {}, copy: {},
  },
  {
    name: 'Skeleton', zh: '骨架', summary: '请求结束前的临时占位。',
    use: '结构已知、数据尚未到达时。', avoid: '失败后切换为报错和重试。',
    knobs: { lines: { kind: 'int', label: '数量', min: 1, max: 6, default: 3 } }, copy: {},
  },
  {
    name: 'Segmented', zh: '分段页签', summary: '用短标签切换列表视图，支持数量角标。',
    use: '同一页内互斥的筛选项。', avoid: '多个条件同时筛选使用多选。',
    knobs: { value: select('当前选项', 'todo', 'done', 'cc') }, copy: {},
  },
  {
    name: 'Sheet', zh: '底部面板', summary: '从底部打开临时选项，可关闭。',
    use: '展示次要操作或选择项。', avoid: '危险操作最后一步使用确认面板。',
    knobs: { label: caption, description, busy }, copy: { label: ['更多操作', 'More actions'], description: ['选择办理方式', 'Select an action'] },
  },
  {
    name: 'Banner', zh: '横幅', summary: '在上下文中解释当前状态。',
    use: '持续显示可供参考的提示。', avoid: '临时成功反馈用轻提示。',
    knobs: { label: caption, description, tone: variantTone }, copy: { label: ['已恢复草稿', 'Draft restored'], description: ['可继续填写申请。', 'Continue editing your request.'] },
  },
  {
    name: 'Toast', zh: '轻提示', summary: '点击按钮查看当前平台的短暂反馈。',
    use: '告知已完成的轻量操作。', avoid: '需要用户处理的错误放在页面内。',
    knobs: { label: text('消息') }, copy: { label: ['已保存', 'Saved'] },
  },
  {
    name: 'StateBlock', zh: '页面状态', summary: '区分无结果、加载中和请求失败。',
    use: '一块内容暂时无法显示时。', avoid: '已有内容只在局部显示错误。',
    knobs: { kind: select('状态', 'empty', 'loading', 'error'), label: caption, description },
    copy: { label: ['暂无申请', 'No requests'], description: ['新的申请会显示在这里。', 'New requests will appear here.'] },
  },
  {
    name: 'ApprovalCard', zh: '审批卡片', summary: '按字段展示摘要和审批状态。',
    use: '收件箱的审批记录。', avoid: '核对完整单据请进入详情。',
    knobs: { label: caption, description: text('摘要') },
    copy: { label: ['办公用品采购', 'Office supplies'], description: ['事项：会议投影仪；金额：1280', 'Item: Projector; Amount: 1280'] },
  },
  {
    name: 'ReadonlyField', zh: '只读字段', summary: '短字段左右对齐，长文本单独占一行。',
    use: '回看已提交的申请内容。', avoid: '可编辑字段使用输入组件。',
    knobs: { label: text('字段名'), value: text('内容') },
    copy: { label: ['采购事项', 'Item'], value: ['会议投影仪', 'Projector'] },
  },
  {
    name: 'Progress', zh: '审批进度', summary: '按时间顺序呈现审批节点。',
    use: '查看当前办理环节和历史。', avoid: '单一状态使用标签。',
    knobs: { label: text('当前节点'), description }, copy: { label: ['部门审批', 'Department review'], description: ['待主管处理', 'Awaiting manager'] },
  },
  {
    name: 'AttachmentRow', zh: '附件行', summary: '展示文件名、大小和加载状态。演示不会下载文件。',
    use: '查看或打开单个附件。', avoid: '新增附件使用小按钮。',
    knobs: { label: text('文件名'), busy }, copy: { label: ['采购清单.pdf', 'Purchase list.pdf'] },
  },
]

function demos(app: boolean): Demo[] {
  return entries.map((entry) => ({
    ...entry,
    id: 'mobile-' + entry.name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase(),
    group: business.includes(entry.name) ? 'composite' : ['Button', 'Input', 'Textarea', 'SearchField', 'CheckRow'].includes(entry.name) ? 'form'
      : ['ConfirmSheet', 'Sheet'].includes(entry.name) ? 'overlay'
      : ['ActionBar', 'Segmented'].includes(entry.name) ? 'nav' : 'display',
    source: app ? 'apps/mobile/src/components/' : business.includes(entry.name) ? 'apps/miniprogram/src/components/mobile-workflow.tsx' : 'apps/miniprogram/src/components/mobile.tsx',
    knobs: { ...device, ...entry.knobs },
    render: (v) => <Phone app={app} example={resolve(entry, v)} />,
    code: (v) => (app ? appSnippet : snippet)(resolve(entry, v)),
  }))
}

export const MOBILE_DEMOS = demos(false)
export const APP_DEMOS = demos(true)
