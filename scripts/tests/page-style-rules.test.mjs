import assert from 'node:assert/strict'
import test from 'node:test'

import { pageStyleIssues } from '../page-style-rules.mjs'

const rules = (src, path = 'demo/index.tsx') => pageStyleIssues(path, src).map(x => x.rule)

test('外壳检查覆盖提前返回、三元分支和同文件组件，跳过回调和 null', () => {
  assert.deepEqual(rules('function DemoPage(){ return <div/> }'), ['page-shell-missing'])
  assert.deepEqual(rules(`
    export function DemoPage(){ if (pending) return <Skeleton/>; return <Body/> }
    const Body = () => error ? <Error/> : <PageShell/>
  `), ['page-shell-missing', 'page-shell-missing'])
  assert.deepEqual(rules(`
    function DemoPage(){ if (!ready) return null; return <Body/> }
    function Body(){ return <PageShell>{xs.map(x=>{return <p/>})}</PageShell> }
  `), [])
  const designer = 'function Designer(){return <div/>}\nfunction WorkflowPage(){return <Designer/>}'
  assert.deepEqual(rules('// page-shell-ok: 流程设计器自己分栏\n\n'+designer), ['page-shell-missing'])
  assert.deepEqual(rules(designer), ['page-shell-missing'])
  assert.deepEqual(rules('// page-shell-ok: 流程设计器自己分栏\n' + designer), [])
})

test('外壳、列表、栅格不得覆盖块间距，普通控件保留自己的间距', () => {
  for (const tag of ['PageShell', 'ListBody', 'CardGrid']) {
    assert.deepEqual(rules(`<${tag} className={cn("flex-1", enabled && 'lg:gap-5')}/>`), ['page-gap-override'])
  }
  assert.deepEqual(rules('// gap-4 md:gap-6'), ['page-gap-override'])
  assert.deepEqual(rules('<PageShell className="flex-1"><div className="gap-2"/></PageShell>'), [])
})

test('边框或内边距与大圆角在同一类串才报错，画布例外仅豁免圆角', () => {
  for (const cls of ['rounded-xl border', 'rounded-2xl px-4', 'p-4 rounded-[14px]']) {
    assert.deepEqual(rules(`<div className="${cls}"/>`), ['page-frame-radius'])
  }
  assert.deepEqual(rules('<div className="rounded-lg border"><Avatar className="rounded-xl"/></div>'), [])
  assert.deepEqual(rules('<div className={`rounded-xl ${state} border`}/>'), ['page-frame-radius'])
  const src = '<CardGrid className="gap-2 rounded-xl border"/>'
  for (const file of ['form-designer', 'flow-designer', 'form-preview', 'trial-dialog']) {
    assert.deepEqual(rules(src, 'workflow-definition/' + file + '.tsx'), ['page-gap-override'])
  }
  assert.deepEqual(rules(src, 'workflow/flow-view.tsx'), ['page-gap-override'])
  assert.deepEqual(rules(src, 'dev-sandbox/demos/display.tsx'), [])
})

test('方向圆角和边框宽度兼容变体及前后 important，颜色和边框样式不当成线宽', () => {
  for (const cls of [
    'rounded-t-xl border', 'rounded-tl-[14px] border-2', 'border-2 rounded-xl',
    'md:hover:!rounded-br-2xl focus:!border-4', 'rounded-s-xl! md:px-3!',
    '[&:hover]:rounded-ss-[14px]! lg:border-2!', '!p-2 sm:!rounded-b-xl',
  ]) {
    assert.deepEqual(rules(`<div className="${cls}"/>`), ['page-frame-radius'], cls)
  }
  for (const cls of [
    'rounded-t-lg border-2', 'rounded-full border', 'rounded-bl-xl border-0',
    'rounded-xl border-primary', '!rounded-t-xl border-red-500!', 'rounded-xl border-dashed',
    'rounded-xl hover:border-[#fff]', 'rounded-xl border-[color:var(--line)]',
  ]) {
    assert.deepEqual(rules(`<div className="${cls}"/>`), [], cls)
  }
})
