const path = require('node:path')

const packages = path.resolve(__dirname, '../../../packages')
/** `@admin/api` / `@admin/i18n` 导出的是 TS 源码，Taro 默认不编译 src 以外的文件 */
const demo = process.env.TARO_ENV === 'h5' && process.env.MOBILE_DEMO === '1'
const webCatalog = process.env.TARO_ENV === 'h5' && process.env.MOBILE_CATALOG === 'web'
const catalog = webCatalog || (process.env.TARO_ENV === 'h5' && process.env.MOBILE_CATALOG === '1')
const compile = {
  // @tanstack 发布的是 ES2022（`#私有字段`），低版本微信的 JS 引擎不认，一起转
  include: [(file) => (catalog && file.startsWith(src + path.sep)) || file.startsWith(packages + path.sep) || /[\\/]@tanstack[\\/]/.test(file)],
}
const src = path.resolve(__dirname, '../src')
const webGlobals = path.join(src, 'platform/web-globals.ts')

/**
 * 接口地址，构建期定死。
 * - 小程序：必须是完整地址，生产要用后台登记过的 HTTPS 合法域名
 * - H5：默认空串 = 同源（refresh cookie 是 `SameSite=Lax`，跨站部署浏览器不带）；开发时由下面的 proxy 转给后端
 */
const api = demo ? '/mobile-demo' : process.env.TARO_APP_API_BASE
const isH5 = process.env.TARO_ENV === 'h5'
const stage = process.env.WEAPP_STAGE
const release = process.env.TARO_ENV === 'weapp' && /^\.building-[a-zA-Z0-9]{6}$/.test(stage)
const output = release ? `release/${stage}` : `dist/${process.env.TARO_ENV}`
const DEV_API = 'http://127.0.0.1:8088'

/** 语言包只留这一端用到的条目，见 `locale-loader.js` */
const trimLocales = (chain) =>
  chain.module
    .rule('locales')
    .test((file) => file.startsWith(path.join(packages, 'i18n/src/locales')) && file.endsWith('.json'))
    .type('json')
    .use('trim')
    .loader(path.join(__dirname, 'locale-loader.js'))
    .options({ roots: [src, path.join(packages, 'api/src'), path.join(packages, 'i18n/src')] })

module.exports = {
  projectName: 'fastapi-react-admin',
  date: '2026-12-22',
  designWidth: 750,
  deviceRatio: { 640: 1.17, 750: 1, 828: 0.905 },
  sourceRoot: catalog ? 'catalog' : 'src',
  outputRoot: webCatalog ? '../web/dist/mobile-sandbox' : catalog ? 'dist/catalog' : demo ? 'dist/demo' : output,
  framework: 'react',
  // prebundle 没在 React 19 下验过，先关着
  compiler: { type: 'webpack5', prebundle: { enable: false } },
  cache: { enable: false },
  alias: { '@': src },
  env: { TARO_APP_API_BASE: JSON.stringify(api ?? (isH5 ? '' : DEV_API)) },
  mini: {
    compile,
    // 🔴 不开的话 `--watch` 会去找 React 18 的 `cjs/*.production.min.js`，React 19 里没有这些文件
    debugReact: true,
    webpackChain(chain) {
      trimLocales(chain)
      // 小程序运行时没有这些 web 全局量，而 openapi-fetch 和 @admin/api 直接裸用它们
      const names = ['Headers', 'Request', 'Response', 'FormData', 'AbortController', 'atob', 'queueMicrotask']
      chain
        .plugin('webGlobals')
        .use(require('webpack').ProvidePlugin, [Object.fromEntries(names.map((n) => [n, [webGlobals, n]]))])
    },
  },
  h5: {
    compile,
    webpackChain(chain) {
      trimLocales(chain)
      // 默认每个页面的分块各带一份 Taro 组件（约 110 KB），翻一页下一份
      chain.optimization.merge({
        splitChunks: { cacheGroups: { shared: { name: 'shared', chunks: 'async', minChunks: 2, enforce: true, priority: 1 } } },
      })
    },
    publicPath: catalog ? '/mobile-sandbox/' : demo ? '/mobile-demo/' : '/',
    staticDirectory: 'static',
    router: { mode: 'hash' },
    // 根字号封顶：默认 40 会让电脑浏览器里的字和按钮放大到两倍
    postcss: { pxtransform: { enable: true, config: { baseFontSize: 20, minRootSize: 16, maxRootSize: 23 } } },
    devServer: {
      port: 8890,
      open: false,
      proxy: [{ context: ['/api', '/uploads'], target: DEV_API, changeOrigin: false }],
    },
  },
}
