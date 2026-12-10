import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"

const searchSchema = z.object({
  /** 一次性确认令牌（`cf_` 开头，见 dispatcher 的注释：前缀是为了不被当成数字解析） */
  token: z.string().optional(),
})

/** MCP 发起的写操作回网页确认。不进侧边栏：只从外部系统给的链接进来（`MCP_WEB_BASE_URL/mcp/confirm?token=…`） */
export const Route = createFileRoute("/_auth/mcp/confirm")({
  validateSearch: searchSchema,
  // 🔴 只要登录（#521）：确认接口不再要权限码，令牌只给被代表的那个人用、执行时照样按他的权限判。
  // 原来要 `ai:chat:use`（网页对话的权限码），没有它的人收到的确认链接打不开，#514 删对话之后谁都没有它
  staticData: { title: "确认 AI 操作", parent: "/mcp/tool-log", icon: "mdi:connection" },
  component: () => null,
})
