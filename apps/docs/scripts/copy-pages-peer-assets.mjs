// Retain the other mount's lazy dependencies without replacing the active index.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function copyPeerAssets(mode, peer, dist) {
  const root = mode === 'root'
  if (!root && mode !== 'transition') throw new Error(`Unknown Pages mode: ${mode}`)
  const target = root ? join(dist, 'fastapi-react-admin') : dist
  const index = root ? 'pagefind' : 'pagefind-root'
  for (const dir of ['_astro', index]) copyDirectory(join(peer, dir), join(target, dir))
  if (root) {
    for (const file of ['favicon.svg', 'og.png']) copyTree(join(peer, file), join(target, file))
  }
}

function copyTree(source, target) {
  if (existsSync(target)) {
    // Content-addressed assets may be shared. A differing file is a build failure.
    if (!readFileSync(source).equals(readFileSync(target))) {
      throw new Error(`Pages asset collision: ${target}`)
    }
    return
  }
  copyFileSync(source, target)
}

function copyDirectory(source, target) {
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const src = join(source, entry.name)
    const dst = join(target, entry.name)
    if (entry.isDirectory()) copyDirectory(src, dst)
    else copyTree(src, dst)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  copyPeerAssets(process.argv[2], process.argv[3], process.argv[4] ?? 'apps/docs/dist')
}
