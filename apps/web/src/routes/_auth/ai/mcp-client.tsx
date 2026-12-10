import { createFileRoute, redirect } from "@tanstack/react-router"

/** 旧地址（#522 之前的菜单路径），书签 / 旧标签页还会打开它。#515 起那一页并进了「应用管理」，直接跳过去。2.0 删 */
export const Route = createFileRoute("/_auth/ai/mcp-client")({
  beforeLoad: () => {
    throw redirect({ to: "/open/app", search: {}, replace: true })
  },
  component: () => null,
})
