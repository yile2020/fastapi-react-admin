import { expect, test } from "../fixtures/base"

/**
 * #515：MCP 凭据并进「应用管理」。一个只开了开放接口的应用，在行操作「MCP」里开通 MCP，
 * 令牌只在弹窗里出现一次；列表的「接入方式」里两种都在，开放接口原样保留。
 * 网关鉴权、令牌失效、两种凭据不串用由后端 `test_mcp_open_app.py` 打真实接口断言；这里只验界面这条路
 */
test("应用管理：行操作「MCP」开通 → 令牌只显示一次 → 接入方式两种都在", async ({ authedPage: page, api }) => {
  const code = `E2E_MCP_${Date.now().toString(36).toUpperCase()}`
  const app = (await api.post("/api/v1/open-apps", { code, name: "E2E MCP 接入", scopes: ["user:read"] })) as {
    id: string
  }
  try {
    await page.goto("/open/app")
    const tab = page.locator('[data-tab="/_auth/open/app"]')
    await expect(tab.getByTestId(`open-app-access-${code}`)).toContainText("开放接口")
    await expect(tab.getByTestId(`open-app-access-${code}`)).not.toContainText("MCP")

    await tab.getByTestId(`row-actions-${code}`).click()
    await page.getByTestId(`mcp-${code}`).click()
    const sheet = page.getByTestId("open-app-mcp-sheet")
    await sheet.getByTestId("open-app-mcp-act-as").fill("test")
    await sheet.getByTestId("open-app-mcp-submit").click()

    // 弹窗里两格（令牌 · 接口地址）共用这个 testid，第一格是令牌
    const token = page.getByTestId("mcp-token-value").first()
    await expect(token).toContainText("fra_mcp_")
    const plain = (await token.innerText()).trim()
    await page.getByRole("button", { name: "我已保存" }).click()
    await expect(token).toBeHidden()

    const access = tab.getByTestId(`open-app-access-${code}`)
    await expect(access).toContainText("MCP")
    await expect(access).toContainText("开放接口")
    // 明文令牌不在列表里（只有前几位的辨认串）
    await expect(tab).not.toContainText(plain)

    const detail = (await api.get(`/api/v1/open-apps/${app.id}`)) as {
      open_api_enabled: boolean
      mcp_enabled: boolean
      mcp_client_id: string
      mcp_act_as: string[]
    }
    expect(detail.open_api_enabled).toBe(true)
    expect(detail.mcp_enabled).toBe(true)
    // 没填标识：取应用编码的小写（表单上的占位提示就是它）
    expect(detail.mcp_client_id).toBe(code.toLowerCase())
    expect(detail.mcp_act_as).toEqual(["test"])
  } finally {
    await api.del(`/api/v1/open-apps/${app.id}`).catch(() => undefined)
  }
})
