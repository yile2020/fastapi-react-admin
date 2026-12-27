import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const checker = fileURLToPath(new URL('./check-links.mjs', import.meta.url))
const site = process.env.DOCS_SITE ?? 'https://fra.qihanglabs.com'
const base = (process.env.DOCS_BASE ?? '/docs').replace(/\/$/, '')

test('checks document URLs and anchors without treating demo or external links as docs', (t) => {
  const dist = mkdtempSync(join(tmpdir(), 'docs-links-'))
  t.after(() => rmSync(dist, { recursive: true }))
  mkdirSync(join(dist, 'features/databases'), { recursive: true })
  writeFileSync(join(dist, 'index.html'), '<h1 id="start">Docs</h1>')
  writeFileSync(join(dist, 'features/databases/index.html'), '<h1 id="database">Databases</h1>')

  const indexFiles = ['features/databases.md', 'llms.txt', 'sitemap-index.xml']
  for (const path of indexFiles) writeFileSync(join(dist, path), 'fixture')
  const cases = [
    [`${site}${base}/?q=1#start`, 0],
    [`${site}${base}/?q=1#missing`, 1],
    [`${site}${base}${base ? '' : '/'}#bad572`, 1],
    [`${site}${base}/features/databases?q=1#database`, 0],
    [`${base}/features/databases/?q=1#database`, 0],
    [`${base}/features/databases/?q=1#bad572`, 1],
    [`${site}${base}/features/unknown/?q=1`, 1],
    ['https://fra.qihanglabs.com/sign-in', 0],
    ['https://example.org/features/databases/#bad572', 0],
  ]
  for (const path of indexFiles) {
    cases.push([`${site}${base}/${path}?q=1`, 0])
    if (base) cases.push([`${site}/${path}`, 1])
  }
  if (base) {
    cases.push(
      [`${site}${base}?q=1#start`, 0],
      [`${site}/features/databases/`, 1],
      [`${site}/features/databases?q=1#database`, 1],
      ['/features/databases/', 1],
      [`${site}/some-other-application/`, 0],
    )
  }
  if (site === 'https://fra.qihanglabs.com') cases.push(['/sign-in', 0])

  for (const [link, expected] of cases) {
    writeFileSync(join(dist, 'probe.html'), `<a href="${link}">Probe</a>`)
    const result = spawnSync(process.execPath, [checker, dist], {
      env: { ...process.env, DOCS_SITE: site, DOCS_BASE: base },
      encoding: 'utf8',
    })
    assert.equal(result.status, expected, `${link}\n${result.stdout}\n${result.stderr}`)
    if (expected) assert.ok(result.stdout.includes(link), result.stdout)
  }
})
