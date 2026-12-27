// 空字符串表示站点根路径。构建、正文链接和产物检查使用同一组值。
export const SITE = (process.env.DOCS_SITE ?? 'https://yile2020.github.io').replace(/\/$/, '')
export const BASE = (process.env.DOCS_BASE ?? '/fastapi-react-admin').replace(/\/$/, '')
