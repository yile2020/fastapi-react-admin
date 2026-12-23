const fs = require('node:fs')
const path = require('node:path')

/** 递归列出目录里的源码。生成的 `.d.ts` 和测试里的字面量不算 */
function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'locales' || e.name === 'scripts' ? [] : sources(p)
    return /\.tsx?$/.test(e.name) && !/\.(d|test)\.ts$/.test(e.name) ? [p] : []
  })
}

/**
 * 语言包按端裁剪：全仓三千多条，小程序主包只有 2 MB，只留源码里出现过的。
 *
 * 判据是「这句话作为子串出现在源码里」，**只会多留、不会漏**：`t(LABEL[x])` 这种动态取的，值也写在源码里。
 * 唯一留不住的是服务端数据当 key 用（`t(row.name)`），这个工程里不要那么写
 */
module.exports = function localeLoader(json) {
  const { roots } = this.getOptions()
  for (const r of roots) this.addContextDependency(r)
  const corpus = roots
    .flatMap(sources)
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')
    .replace(/\\(['"`])/g, '$1')
  const kept = Object.entries(JSON.parse(json)).filter(([k]) => corpus.includes(k))
  return JSON.stringify(Object.fromEntries(kept))
}
