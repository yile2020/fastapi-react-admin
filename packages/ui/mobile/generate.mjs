import { readFileSync, writeFileSync } from 'node:fs'

const read = (url) => readFileSync(url, 'utf8')
const here = (path) => new URL(path, import.meta.url)
const { light, dark, ...sizes } = JSON.parse(read(here('tokens.json')))
const check = process.argv.includes('--check')
const header = '由 packages/ui/mobile/generate.mjs 生成，修改 tokens.json 后重新生成。'

// 两个端都用实际 px / dp，窄屏也不缩小字号和触摸区。Taro 保留大写 PX。
function output(path, contents) {
  const url = here('../../../apps/' + path)
  if (!check) return writeFileSync(url, contents)
  if (read(url) !== contents) {
    console.error(path + ' 已过期，请运行 node packages/ui/mobile/generate.mjs')
    process.exitCode = 1
  }
}

const kebab = key => key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
const declarations = (values, prefix = '', unit = '') => Object.entries(values)
  .map(([key, value]) => '  --' + prefix + kebab(key) + ': ' + value + unit + ';').join('\n')
const dimensions = Object.entries(sizes).map(([name, values]) => declarations(values, name + '-', 'PX')).join('\n')
if (Object.keys(light).sort().join() !== Object.keys(dark).sort().join()) throw Error('深浅主题缺少对应颜色')

output('mobile/src/styles/mobile-tokens.ts',
  '// ' + header + '\nexport const mobileTokens = ' + JSON.stringify({ ...sizes, light, dark }, null, 2) + ' as const\n')
// Uniwind 按 Tailwind 命名空间生成 text-ui-body、px-ui-lg、min-h-ui-button 等工具类。
// rnr 的表面色沿用同一份分组语义，原生导航和安全区计算读取上面的 TS 产物。
const appColors = colors => declarations({
  ...colors,
  cardForeground: colors.foreground,
  secondary: colors.muted,
  secondaryForeground: colors.foreground,
  accent: colors.muted,
  accentForeground: colors.foreground,
  input: colors.inputLine,
  ring: colors.primary,
}, 'color-').replace(/^/gm, '    ')
output('mobile/src/styles/mobile-tokens.css', `/* ${header} */
@theme {
${declarations(sizes.font, 'text-ui-', 'px')}
${declarations(sizes.space, 'spacing-ui-', 'px')}
${declarations(sizes.height, 'spacing-ui-', 'px')}
${declarations(sizes.radius, 'radius-ui-', 'px')}
}

@layer theme {
  :root {
    @variant light {
${appColors(light)}
    }
    @variant dark {
${appColors(dark)}
    }
  }
}
`)
// 对应 App 标签的 bg-ok/10、bg-warn/10、bg-action-red/10，WXSS 不依赖 color-mix。
function miniColors(colors) {
  const soft = Object.fromEntries(['ok', 'warn', 'actionRed'].map(key => {
    const rgb = colors[key].slice(1).match(/../g).map(pair => parseInt(pair, 16))
    return [key + 'Soft', 'rgba(' + rgb.join(', ') + ', 0.1)']
  }))
  return declarations({ ...colors, ...soft })
}
output('miniprogram/src/mobile-tokens.css', `/* ${header} */
page,
body {
${dimensions}
${miniColors(light)}
}
@media (prefers-color-scheme: dark) {
  page,
  body {
${miniColors(dark).replace(/^/gm, '  ')}
    color-scheme: dark;
  }
}
.mobile-light {
${miniColors(light)}
  color-scheme: light;
}
.mobile-dark {
${miniColors(dark)}
  color-scheme: dark;
}
`)
