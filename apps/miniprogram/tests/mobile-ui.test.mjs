import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const pages = resolve(import.meta.dirname, '../src/pages')

test('页面复用移动端按钮、字号、圆角和主题颜色', () => {
  for (const file of readdirSync(pages, { recursive: true })) {
    if (!file.endsWith('.css')) continue
    const css = readFileSync(join(pages, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, selector, rules] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const location = file + ' ' + selector.trim()
      assert.doesNotMatch(selector, /\.btn\b|(?:^|[\s,>])(?:taro-)?button\b/, location)
      assert.doesNotMatch(rules, /#[\da-f]{3,8}\b|(?:rgb|hsl)a?\(/i, location)
      for (const [, prop, raw] of rules.matchAll(/(font-size|border-radius)\s*:\s*([^;}]+)/g)) {
        const prefix = prop === 'font-size' ? 'font' : 'radius'
        assert.match(raw.trim(), new RegExp('^var\\(--' + prefix + '-[a-z-]+\\)$'), location)
      }
    }
  }
})
