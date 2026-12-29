import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { checkBundle, release, releaseConfig } from '../scripts/release-weapp.mjs'

const appid = 'wx0000000000000000'
const base = 'https://api.example.invalid/v1'
const env = { WEAPP_APPID: appid, TARO_APP_API_BASE: '  ' + base + '/// ' }
const config = { appid, base }

test('缺少两项时一次报全', () => {
  assert.throws(() => releaseConfig({}), /缺少 WEAPP_APPID\n缺少 TARO_APP_API_BASE/)
})

test('拒绝游客号、位数错误和非十六进制 AppID', () => {
  for (const value of ['touristappid', 'wx123', appid + '0', 'wx000000000000000g', 'xx0000000000000000']) {
    assert.throws(() => releaseConfig({ ...env, WEAPP_APPID: value }), /WEAPP_APPID/)
  }
})

test('只接受完整 HTTPS 域名，去掉首尾空格和末尾斜杠', () => {
  assert.deepEqual(releaseConfig(env), config)
  for (const value of [
    '', 'http://example.invalid', 'https:example.invalid', 'https:///example.invalid',
    'https://localhost', 'https://api.localhost', 'https://intranet', 'https://127.0.0.1',
    'https://127.1', 'https://[::1]', 'https://[2001:db8::1]', 'https://8.8.8.8',
    'https://' + [10, 0, 0, 1].join('.'), 'https://bad..invalid', 'https://-api.invalid',
    'https://user@example.invalid', 'https://@example.invalid', base + '?', base + '?a=b', base + '#x',
  ]) {
    assert.throws(() => releaseConfig({ ...env, TARO_APP_API_BASE: value }), /TARO_APP_API_BASE/, value)
  }
})

function temp(t) {
  const dir = mkdtempSync(path.join(import.meta.dirname, '.release-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function build(dir, api) {
  writeFileSync(path.join(dir, 'project.config.json'), readFileSync(new URL('../project.config.json', import.meta.url), 'utf8')
    .replace('dist/weapp/', './'))
  writeFileSync(path.join(dir, 'app.json'), '{}')
  writeFileSync(path.join(dir, 'app.js'), 'const base = ' + JSON.stringify(api))
}

test('先成功再误配，移除旧包且不编译，编译或验包失败也不留半包', (t) => {
  const dir = temp(t)
  release(dir, env, build)
  const output = path.join(dir, 'weapp')
  assert.ok(existsSync(output))
  checkBundle(output, config)
  assert.throws(() => release(dir, {}, () => assert.fail()), /WEAPP_APPID/)
  assert.deepEqual(readdirSync(dir), [])
  assert.throws(() => release(dir, env, () => { throw new Error('编译失败') }), /编译失败/)
  assert.throws(() => release(dir, env, (stage) => build(stage, base + '2')), /未找到/)
  assert.deepEqual(readdirSync(dir), [])
})

test('拒绝错误 AppID、关闭域名检查、本机地址、游客号和超限主包', (t) => {
  const dir = temp(t)
  release(dir, env, build)
  const output = path.join(dir, 'weapp')
  const check = () => checkBundle(output, config)
  const file = path.join(output, 'project.config.json')
  const original = readFileSync(file, 'utf8')
  for (const changed of [original.replace(appid, 'wx1111111111111111'), original.replace('true', 'false')]) {
    writeFileSync(file, changed)
    assert.throws(check, /project.config.json/)
  }
  writeFileSync(file, original)
  const padding = path.join(output, 'extra.js')
  for (const bad of ['touristappid', 'http://127.0.0.1:8088', 'https://localhost']) {
    writeFileSync(padding, bad)
    assert.throws(check, /本机地址或游客号/)
  }
  rmSync(padding)
  const remaining = 2 * 1024 * 1024 - check()
  writeFileSync(padding, Buffer.alloc(remaining))
  assert.equal(check(), 2097152)
  writeFileSync(padding, Buffer.alloc(remaining + 1))
  assert.throws(check, /2097153 字节，超过 2 MB/)
})
