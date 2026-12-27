import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { copyPeerAssets } from './copy-pages-peer-assets.mjs'

test('keeps both mount-specific indexes and refuses asset collisions', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'pages-peer-'))
  t.after(() => rmSync(temp, { recursive: true }))
  function write(mount, path, text) {
    const dest = join(temp, mount, path)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, text)
  }
  const legacy = join(temp, 'legacy')
  const root = join(temp, 'root')
  write('legacy', '_astro/legacy.js', 'legacy client')
  write('legacy', 'pagefind/pagefind-entry.json', 'legacy index')
  write('legacy', 'favicon.svg', 'legacy icon')
  write('legacy', 'og.png', 'legacy share image')
  write('root', 'og.png', 'root share image')
  write('root', '_astro/root.js', 'root client')
  write('root', 'pagefind-root/pagefind-entry.json', 'root index')

  copyPeerAssets('root', legacy, root)
  copyPeerAssets('root', legacy, root)
  copyPeerAssets('transition', root, legacy)
  assert.equal(readFileSync(join(legacy, 'pagefind/pagefind-entry.json'), 'utf8'), 'legacy index')
  assert.equal(readFileSync(join(legacy, 'pagefind-root/pagefind-entry.json'), 'utf8'), 'root index')
  assert.equal(readFileSync(join(root, 'pagefind-root/pagefind-entry.json'), 'utf8'), 'root index')
  assert.equal(readFileSync(join(root, 'fastapi-react-admin/pagefind/pagefind-entry.json'), 'utf8'), 'legacy index')
  assert.ok(existsSync(join(root, 'fastapi-react-admin/_astro/legacy.js')))
  assert.ok(existsSync(join(legacy, '_astro/root.js')))
  assert.ok(!existsSync(join(root, 'fastapi-react-admin/pagefind-root')))
  assert.ok(!existsSync(join(root, 'fastapi-react-admin/_astro/root.js')))
  assert.equal(readFileSync(join(root, 'og.png'), 'utf8'), 'root share image')
  assert.equal(readFileSync(join(root, 'fastapi-react-admin/og.png'), 'utf8'), 'legacy share image')
  write('root', 'fastapi-react-admin/og.png', 'conflicting share image')
  assert.throws(() => copyPeerAssets('root', legacy, root), /Pages asset collision: .*og\.png/)
  assert.equal(readFileSync(join(root, 'fastapi-react-admin/og.png'), 'utf8'), 'conflicting share image')
  assert.equal(readFileSync(join(root, 'og.png'), 'utf8'), 'root share image')
  write('legacy', '_astro/root.js', 'conflict')
  assert.throws(() => copyPeerAssets('transition', root, legacy), /asset collision/)
  assert.equal(readFileSync(join(legacy, '_astro/root.js'), 'utf8'), 'conflict')
})
