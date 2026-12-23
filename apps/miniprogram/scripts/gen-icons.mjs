/**
 * 从 lucide 生成 `src/components/icons.css`（遮罩图标，颜色跟着 CSS 走）。加图标：往 ICONS 里加名字，再跑
 *   node apps/miniprogram/scripts/gen-icons.mjs
 * 图标源用移动端装的那份 lucide，两端是同一套图形
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const ICONS = [
  'bell', 'check', 'check-check', 'chevron-left', 'chevron-right', 'circle-alert', 'download', 'ellipsis', 'file-check',
  'id-card', 'image-off', 'inbox', 'key-round', 'lock', 'mail', 'megaphone', 'megaphone-off', 'paperclip', 'pin', 'plus', 'search',
  'send', 'settings', 'trash-2', 'user-round-x', 'users', 'x',
]

const here = import.meta.dirname
const lucide = path.dirname(createRequire(path.join(here, '../../mobile/package.json')).resolve('lucide-react-native'))
const iconsDir = path.join(lucide.slice(0, lucide.lastIndexOf('dist')), 'dist/esm/icons')

/** lucide 每个图标是 `[["path", { d, key }], …]`，直接从源码里取这个数组 */
export function svg(name, stroke = '%23000') {
  const src = readFileSync(path.join(iconsDir, `${name}.mjs`), 'utf8')
  const nodes = new Function(`return ${/createLucideIcon\("[^"]+", (\[[\s\S]*?\])\);/.exec(src)[1]}`)()
  const body = nodes
    .map(([tag, attrs]) => {
      const a = Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => ` ${k}='${v}'`).join('')
      return `<${tag}${a}/>`
    })
    .join('')
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='${stroke}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>${body}</svg>`
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rules = ICONS.map((name) => {
    const url = `url("data:image/svg+xml,${svg(name).replaceAll('<', '%3C').replaceAll('>', '%3E')}") center / contain no-repeat`
    return `.icon-${name} {\n  -webkit-mask: ${url};\n  mask: ${url};\n}\n`
  })
  writeFileSync(
    path.join(here, '../src/components/icons.css'),
    `/* 由 scripts/gen-icons.mjs 生成，不要手改。图形取自 lucide（ISC） */\n${rules.join('')}`,
  )
}
