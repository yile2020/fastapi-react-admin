// GitHub Pages 若把旧链接转到新域但保留项目名前缀，由这些入口接到同一页。
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const legacy = join(dist, 'fastapi-react-admin')
const paths = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(dist, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter((path) => !/^(?:_astro|pagefind|fastapi-react-admin|e2e)\//.test(path))
paths.push('e2e/index.html')

for (const path of paths) {
  const alias = join(legacy, path)
  if (/(^|\/)index\.html$/.test(path)) {
    const target = '/' + path.replace(/index\.html$/, '').split('/').map(encodeURIComponent).join('/')
    mkdirSync(dirname(alias), { recursive: true })
    writeFileSync(alias, `<!doctype html>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg">
<title>Documentation moved</title>
<noscript><meta http-equiv="refresh" content="0; url=${target}"></noscript>
<a href="${target}">打开文档 / Open documentation</a>
<script>location.replace(${JSON.stringify(target)} + location.search + location.hash)</script>
`)
  } else if (/\.(?:md|txt|xml)$/.test(path) || path === 'docs-site.tar.gz') {
    mkdirSync(dirname(alias), { recursive: true })
    copyFileSync(join(dist, path), alias)
  }
}
