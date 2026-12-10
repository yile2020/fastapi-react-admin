import { createFileRoute, redirect } from "@tanstack/react-router"

/**
 * 旧地址：「MCP 凭据」页 #515 并进了能力开放的「应用管理」（MCP 在每个应用的行操作里开通）。
 * 书签 / 旧标签页 / 别处贴的链接还会打开它。2.0 删
 */
export const Route = createFileRoute("/_auth/mcp/client")({
  beforeLoad: () => {
    throw redirect({ to: "/open/app", search: {}, replace: true })
  },
  component: () => null,
})
