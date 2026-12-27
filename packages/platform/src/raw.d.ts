/**
 * 测试里用 Vite 的 `?raw` 读仓库里的 SQL 种子（`pages/_shared/dict-color.test.ts`：种子里的字典色名前端是否都认）。
 * tsc 解析不到这种 import；真正处理它的是 Vite（vitest 也走 Vite）。
 * 只按扩展名逐个声明（`*.sql?raw` · `*.py?raw`），不写通配：apps/web 带着 vite/client（声明了通配的 `*?raw`），模式名不同才互不冲突。
 */
declare module '*.sql?raw' {
  const content: string
  export default content
}

/** 同上，读后端的 enum 源码（`pages/notification/category.test.ts`：通知分类前后端是否一一对应） */
declare module '*.py?raw' {
  const content: string
  export default content
}

/** 沙箱复制实际参与编译的示例。 */
declare module '*.tsx?raw' {
  const content: string
  export default content
}
