import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

function parseBase(input) {
  // URL 会自动修复缺斜杠、反斜杠和空白，还会丢掉空的账号或查询串。
  if (!/^https:\/\/[^/]+/i.test(input) || /[\s\\?#]/.test(input) || input.split('/')[2].includes('@')) {
    return
  }
  if (!URL.canParse(input)) return
  const url = new URL(input)
  const host = url.hostname
  const labels = host.split('.')
  if (isIP(host) || labels.length < 2 || host.length > 253 || labels.at(-1) === 'localhost') return
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return
  return url.href.replace(/\/+$/, '')
}

export function releaseConfig(env) {
  const errors = []
  const appid = env.WEAPP_APPID
  const base = parseBase((env.TARO_APP_API_BASE ?? '').trim())
  if (!appid) errors.push('缺少 WEAPP_APPID')
  else if (appid === 'touristappid') errors.push('WEAPP_APPID 不能用游客号')
  else if (!/^wx[0-9a-fA-F]{16}$/.test(appid)) errors.push('WEAPP_APPID 须为 wx 加 16 位十六进制字符')
  if (!env.TARO_APP_API_BASE?.trim()) errors.push('缺少 TARO_APP_API_BASE')
  else if (!base) errors.push('TARO_APP_API_BASE 须为完整的 HTTPS 域名地址，不能用本机、IP、单段主机名、账号密码、查询串或片段')
  if (errors.length) throw new Error(errors.join('\n'))
  return { appid, base }
}

export function checkBundle(dir, { appid, base }) {
  const project = readJson(path.join(dir, 'project.config.json'))
  if (project.appid !== appid || project.setting?.urlCheck !== true || project.miniprogramRoot !== './') {
    throw new Error('请检查产物 project.config.json 的 appid、urlCheck 和 miniprogramRoot')
  }
  readJson(path.join(dir, 'app.json'))
  let bytes = 0
  let found = false
  // 当前没有分包，按全部产物的未压缩字节数计算。
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = readFileSync(path.join(entry.parentPath, entry.name))
    bytes += file.length
    const content = file.toString()
    if (/touristappid|\b127(?:\.\d{1,3}){3}\b|\blocalhost\b|\b0\.0\.0\.0\b|\[::1\]/i.test(content)) {
      throw new Error(entry.name + ' 含本机地址或游客号')
    }
    if (entry.name.endsWith('.js') && (content.includes(JSON.stringify(base)) || content.includes(`'${base}'`))) {
      found = true
    }
  }
  if (!found) throw new Error('产物 JS 中未找到配置的 TARO_APP_API_BASE')
  if (bytes > 2 * 1024 * 1024) throw new Error('主包 ' + bytes + ' 字节，超过 2 MB 上限')
  return bytes
}

function compile(dir, base) {
  const require = createRequire(import.meta.url)
  const env = { ...process.env, TARO_APP_API_BASE: base, WEAPP_STAGE: path.basename(dir) }
  // Taro 也认识 TARO_APP_ID。编译器不需要正式 AppID。
  delete env.WEAPP_APPID
  delete env.TARO_APP_ID
  execFileSync(process.execPath, [require.resolve('@tarojs/cli/bin/taro'), 'build', '--type', 'weapp'], {
    cwd: root,
    env,
    stdio: 'inherit',
  })
}

export function release(parent, env, build = compile) {
  const output = path.join(parent, 'weapp')
  rmSync(output, { recursive: true, force: true })
  const config = releaseConfig(env)
  const { version } = readJson(path.join(root, '../web/package.json'))
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(path.join(parent, '.building-'))
  try {
    build(stage, config.base)
    const file = path.join(stage, 'project.config.json')
    const project = readJson(file)
    project.appid = config.appid
    writeFileSync(file, JSON.stringify(project, null, 2) + '\n')
    const bytes = checkBundle(stage, config)
    renameSync(stage, output)
    return { ...config, bytes, version }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    const { appid, base, bytes, version } = release(path.join(root, 'release'), process.env)
    console.log(`AppID …${appid.slice(-4)} | ${new URL(base).host} | v${version} | ${bytes} 字节 | apps/miniprogram/release/weapp`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
