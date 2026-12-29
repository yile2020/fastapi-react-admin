import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 由 pnpm run build 调用。复用当前 pnpm，避免 Windows 的 cmd 和环境变量赋值语法差异。
const web = resolve(import.meta.dirname, '..')
const cli = process.env.npm_execpath
if (!cli) throw new Error('请用 pnpm run build 构建后台')
const script = /\.[cm]?js$/i.test(cli)
function pnpm(dir, args, env = {}) {
  // 独立版 pnpm 的 npm_execpath 是可执行文件，不能交给 Node 解析。
  execFileSync(script ? process.execPath : cli, script ? [cli, ...args] : args, {
    cwd: resolve(web, dir),
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
}

// 两份预览都直接输出到刚清空的 web/dist，不碰开发预览或并行构建的各端 dist。
console.time('手机组件预览')
pnpm('../miniprogram', ['run', 'build:h5'], { MOBILE_CATALOG: 'web', MOBILE_DEMO: '0' })
// preview 是独立的 pnpm 工作区，网页依赖不进入 Expo。
pnpm('../mobile/preview', ['install', '--frozen-lockfile', '--prefer-offline'])
pnpm('../mobile/preview', ['run', 'build', '--outDir', resolve(web, 'dist/app-sandbox'), '--emptyOutDir'])

for (const [dir, marker] of [
  ['mobile-sandbox', '/mobile-sandbox/'],
  ['app-sandbox', '<title>App · Component preview</title>'],
]) {
  const html = readFileSync(resolve(web, 'dist', dir, 'index.html'), 'utf8')
  if (!html.includes(marker)) throw new Error(`预览入口错误：${dir}`)
}
console.timeEnd('手机组件预览')
