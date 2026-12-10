import { expect, test } from "../fixtures/base"

/**
 * MCP 写操作确认页（`/mcp/confirm?token=…`）。
 *
 * 🔴 点了「确认执行」就切去别的页签，结果回来时页签是隐藏的：`<Activity>` 会销毁隐藏页签的 effect，
 * 原来那个「卸载了就不 setState」的 `alive` ref 在 cleanup 里被置 false，组件却还挂着 ——
 * 流结束后结论和 `running=false` 都被跳过，切回来按钮永远灰着、什么结果都不显示（硬纪律 9）。
 * 接口全部用 `page.route` 顶掉：要的是「响应正好在页签隐藏时到」这个时序，真后端给不了。
 */
const TOKEN = "e2e-confirm-token"
const PENDING = `**/api/v1/mcp/confirm/${TOKEN}`
const CONFIRM = "**/api/v1/mcp/confirm"

test("确认之后切走，结果在后台回来，切回来看得到", async ({ authedPage: page }) => {
  await page.route(PENDING, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        code: 200,
        msg: "ok",
        data: { tool: "dept_update", preview: "把「E2E」改名", channel: "mcp:e2e", expires_in: 300 },
      }),
    })
  )
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let received!: () => void
  const arrived = new Promise<void>((resolve) => (received = resolve))
  await page.route(CONFIRM, async (route) => {
    received()
    await released
    const event = { type: "tool_result", call_id: "c1", name: "dept_update", ok: true, summary: "E2E 已改名", perm: null, duration_ms: 1 }
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify({ type: "done", message_id: null })}\n\n`,
    })
  })

  await page.goto("/dashboard")
  await expect(page.getByTestId("user-menu")).toBeVisible()
  await page.goto(`/mcp/confirm?token=${TOKEN}`)
  const confirmTab = page.locator('[data-tab="/_auth/mcp/confirm"]')
  await expect(confirmTab.getByTestId("ai-confirm-preview")).toContainText("E2E")

  await confirmTab.getByRole("button", { name: "确认执行" }).click()
  await arrived
  await page.getByTestId("tab-/_auth/dashboard").click()
  await expect(confirmTab).toHaveAttribute("data-visible", "false")

  const finished = page.waitForEvent("requestfinished", (r) => r.url().endsWith("/api/v1/mcp/confirm"))
  release()
  await finished

  await page.getByTestId("tab-/_auth/mcp/confirm").click()
  await expect(confirmTab.getByTestId("ai-confirm-result")).toContainText("E2E 已改名")
})
