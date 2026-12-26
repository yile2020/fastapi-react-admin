import { expect, test, type Page } from "@playwright/test"

// 登录页的演示账号和联系链接（#560）。和 login.spec.ts 一样从没登录的状态走。
// 默认那条打真实接口（E2E 的 api 没配这几项）；配好的几种用 page.route 造响应 ——
// 这几项只从环境变量读，跑着的 api 改不了。后端行为在 `test_login_hints.py`。

const HINTS = "**/api/v1/auth/login-hints"
const EMPTY = { demo_username: "", demo_password: "", contact_url: "", contact_url_en: "" }
const CONTACT = "https://example.com/contact"

async function mockHints(page: Page, data: Partial<typeof EMPTY>) {
  await page.route(HINTS, (route) =>
    route.fulfill({ json: { code: 200, msg: "ok", data: { ...EMPTY, ...data } } })
  )
}

async function openSignIn(page: Page) {
  const hints = page.waitForResponse(HINTS)
  await page.goto("/sign-in")
  return await hints
}

test.describe("登录页提示", () => {
  test("默认不显示，接口里没有账号信息", async ({ page }) => {
    const res = await openSignIn(page)
    expect((await res.json()).data).toEqual(EMPTY)
    await expect(page.getByTestId("submit")).toBeEnabled()
    await expect(page.getByTestId("login-hints")).toHaveCount(0)
  })

  test("配了演示账号：点「填入」切回密码登录并填好，能登进去", async ({ page }) => {
    // 用种子账号当「演示账号」，这样填完能真的登录
    await mockHints(page, { demo_username: "admin", demo_password: "123456", contact_url: CONTACT })
    await openSignIn(page)
    await expect(page.getByTestId("login-hints")).toContainText("公开演示，数据会被清空，请不要放真实信息")
    await expect(page.getByTestId("demo-username")).toHaveText("admin")
    await expect(page.getByTestId("demo-password")).toHaveText("123456")

    const link = page.getByTestId("login-contact")
    await expect(link).toHaveAttribute("href", CONTACT)
    await expect(link).toHaveAttribute("target", "_blank")
    await expect(link).toHaveAttribute("rel", "noopener noreferrer")

    // 开发服务器会预填账号密码，先清掉，不然「填入」什么都不做也是绿的
    await page.getByTestId("username").fill("")
    await page.getByTestId("password").fill("")
    await page.getByTestId("method-phone").click()
    await expect(page.getByTestId("username")).toBeHidden()

    await page.getByTestId("demo-fill").click()
    await expect(page.getByTestId("username")).toHaveValue("admin")
    await expect(page.getByTestId("password")).toHaveValue("123456")
    await page.getByTestId("submit").click()
    await expect(page).toHaveURL(/\/dashboard/)
  })

  test("只配联系链接：单独一行；英文界面换成英文地址", async ({ page }) => {
    await mockHints(page, { contact_url: CONTACT, contact_url_en: `${CONTACT}-en` })
    await openSignIn(page)
    await expect(page.getByTestId("login-contact")).toHaveAttribute("href", CONTACT)
    await expect(page.getByTestId("demo-fill")).toHaveCount(0)

    await page.getByTestId("language-menu").click()
    await page.getByTestId("lang-en-US").click()
    await expect(page.getByTestId("login-contact")).toHaveAttribute("href", `${CONTACT}-en`)
    await expect(page.getByTestId("login-contact")).toContainText("Contact us")
  })

  test("取不到时不显示，登录照常可用", async ({ page }) => {
    await page.route(HINTS, (route) => route.fulfill({ status: 502, body: "bad gateway" }))
    await openSignIn(page)
    await page.getByTestId("username").fill("admin")
    await page.getByTestId("password").fill("123456")
    await expect(page.getByTestId("login-hints")).toHaveCount(0)
    await page.getByTestId("submit").click()
    await expect(page).toHaveURL(/\/dashboard/)
  })
})
