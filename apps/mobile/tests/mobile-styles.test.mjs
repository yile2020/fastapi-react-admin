import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { mobileStyleRule } from '../scripts/mobile-style-rule.mjs'
import { mobileTokens } from '../src/styles/mobile-tokens.ts'
import { cn } from '../src/lib/utils.ts'

const linter = new Linter()
function violations(source) {
  const messages = linter.verify(
    source,
    {
      files: ['**/*.tsx'],
      languageOptions: { parser: tseslint.parser },
      plugins: { mobile: { rules: { 'shared-styles': mobileStyleRule } } },
      rules: { 'mobile/shared-styles': 'error' },
    },
    'screen.tsx',
  )
  for (const message of messages) assert.equal(message.ruleId, 'mobile/shared-styles', message.message)
  return messages.length
}

test('页面样式检查覆盖 JSX、条件类名、模板字符串、原生属性和 StyleSheet', () => {
  for (const source of [
    '<Button className="h-[50px]" />',
    '<Pressable className="size-10" />',
    '<Button className={cn("flex-1", busy && "min-h-14")} />',
    '<Text className={`text-[11px] ${active ? "font-bold" : ""}`} />',
    '<Text className="text-base" />',
    '<View className="rounded-t-xl" />',
    '<View className="dark:bg-slate-800/40" />',
    '<Icon color="#222" />',
    '<Icon color="white" />',
    '<View style={{ backgroundColor: "rgb(0, 0, 0)" }} />',
    'StyleSheet.create({ button: { height: 48, borderRadius: 12 } })',
    'const size = 18; function Demo() { return <Text style={{ fontSize: size }} /> }',
  ])
    assert.ok(violations(source), source)
})

test('共享令牌、发丝线、图标几何和注释不报错', () => {
  assert.equal(
    violations(`
    // h-14 是历史写法
    const row = <Button className="min-h-ui-button rounded-ui-button text-ui-body bg-primary" />
    const group = <View className="rounded-t-ui-card border-l-[3px] h-hairline" />
    const icon = <Icon className="size-4 text-primary-text" color={color} />
    const title = <Text style={{ fontSize: mobileTokens.font.title }} />
  `),
    0,
  )
  assert.equal(
    cn('text-foreground text-ui-body', 'text-ui-caption text-primary-text'),
    'text-ui-caption text-primary-text',
  )
})

function luminance(hex) {
  const channels = hex
    .slice(1)
    .match(/../g)
    .map((pair) => parseInt(pair, 16) / 255)
  const [r, g, b] = channels.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test('两套主题的按钮和辅助文字对比度不低于 4.5', () => {
  for (const theme of [mobileTokens.light, mobileTokens.dark]) {
    for (const [fg, bg] of [
      ['primaryForeground', 'primary'],
      ['primaryForeground', 'actionDanger'],
      ['foreground', 'muted'],
      ['actionRed', 'muted'],
      ['mutedForeground', 'muted'],
      ['mutedForeground', 'background'],
      ['primaryText', 'card'],
    ]) {
      const a = luminance(theme[fg])
      const b = luminance(theme[bg])
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, fg + '/' + bg)
    }
  }
})
