import type { Page } from "@playwright/test"

import { expect, loginPageAs, test } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

const layout = "/profile?section=layout"
const shell = '[data-slot="content-scroll"]'
const visibleTab = '[data-tab][data-visible="true"]'

test.use({ locale: "zh-CN" })

async function expectPadding(page: Page, value: number) {
  for (const edge of ["top", "right", "bottom", "left"]) {
    await expect(page.locator(shell)).toHaveCSS(`padding-${edge}`, `${value}px`)
  }
}

async function customPadding(page: Page, value: number) {
  const option = page.getByRole("radio", { name: "自定义", exact: true })
  if (!(await option.isChecked())) await option.press("Space")
  const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })
  await input.fill(String(value))
  await expectPadding(page, value)
  await input.press("Enter")
}

test("页面边距即时生效，保持自定义模式并在刷新后恢复", async ({ authedPage: page }) => {
  await page.goto(layout)
  await expectPadding(page, 8)
  const compact = page.getByRole("radio", { name: "紧凑 8 px" })
  await compact.focus()
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("radio", { name: "适中 12 px" })).toBeChecked()
  await expectPadding(page, 12)
  await page.keyboard.press("ArrowRight")
  await expectPadding(page, 16)
  await page.keyboard.press("ArrowRight")
  const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })
  for (const value of [4, 10, 12, 24]) {
    await input.fill(String(value))
    await expect(input).toBeFocused()
    await expectPadding(page, value)
    await input.press("Enter")
  }
  for (const value of ["", "7", "2", "26", "4.5"]) {
    await input.fill(value)
    await input.press("Enter")
    await expect(input).toHaveAttribute("aria-invalid", "true")
    await expectPadding(page, 24)
  }
  await input.fill("10")
  await input.press("Enter")
  await page.goto("/system/user")
  await expectPadding(page, 10)
  await page.goto(layout)
  await page.reload()
  await expect(input).toHaveValue("10")
  await page.getByRole("button", { name: "重置页面边距" }).click()
  await expect(input).toBeHidden()
  await expectPadding(page, 8)
})

test("逐键输入和一次性填入非法小数都保留上次确认的边距", async ({ authedPage: page }) => {
  await page.goto(layout)
  await customPadding(page, 24)
  const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })

  await input.fill("")
  await input.pressSequentially("4")
  await expect(input).toHaveValue("4")
  await expectPadding(page, 4)
  await input.pressSequentially(".")
  await expect(input).toHaveValue("4.")
  await expect(input).toHaveAttribute("aria-invalid", "true")
  await expectPadding(page, 24)
  await input.pressSequentially("5")
  await expect(input).toHaveValue("4.5")
  await expect(input).toBeFocused()
  await input.press("Enter")
  await expect(input).toHaveAttribute("aria-invalid", "true")
  await expectPadding(page, 24)
  await page.reload()
  await expect(input).toHaveValue("24")
  await expectPadding(page, 24)

  await input.fill("4.5")
  await input.press("Tab")
  await expect(input).toHaveValue("4.5")
  await expect(input).toHaveAttribute("aria-invalid", "true")
  await expectPadding(page, 24)
  await page.reload()
  await expect(input).toHaveValue("24")
  await expectPadding(page, 24)
})

test("自定义文本可取消或失焦确认，键盘和按钮步进即时保存", async ({ authedPage: page }) => {
  await page.goto(layout)
  await customPadding(page, 24)
  const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })
  await input.fill("10")
  await expectPadding(page, 10)
  await input.press("Escape")
  await expect(input).toHaveValue("24")
  await expect(input).toBeFocused()
  await expectPadding(page, 24)

  await input.fill("10")
  await expectPadding(page, 10)
  await page.reload()
  await expect(input).toHaveValue("24")
  await expectPadding(page, 24)

  await input.fill("10")
  await input.press("Tab")
  await page.reload()
  await expect(input).toHaveValue("10")
  await expectPadding(page, 10)
  await input.press("ArrowUp")
  await expect(input).toHaveValue("12")
  await expect(input).toBeFocused()
  await page.reload()
  await expect(input).toHaveValue("12")

  await page.getByRole("button", { name: "减小页面边距" }).click()
  await expectPadding(page, 10)
  await page.getByRole("button", { name: "增大页面边距" }).click()
  await expectPadding(page, 12)
  await page.getByRole("radio", { name: "宽松 16 px" }).press("Space")
  await expect(input).toBeHidden()
  await expectPadding(page, 16)
  await page.getByRole("button", { name: "重置页面边距" }).click()
  await page.reload()
  await expectPadding(page, 8)
})

test("同一浏览器切换账号保留各自的边距", async ({ authedPage: page, api }) => {
  test.slow()
  const username = `padding_${uniqueCode("U").slice(-10).toLowerCase()}`
  const password = "PagePadding!2026"
  const depts = (await api.get("/api/v1/sys/depts")) as { id: string }[]
  const roles = (await api.get("/api/v1/sys/roles/all")) as { id: string; name: string }[]
  const role = roles.find((item) => item.name === "普通员工")!
  const account = (await api.post("/api/v1/sys/users", {
    username, password, nickname: username, email: `${username}@example.com`,
    dept_id: depts[0].id, roles: [role.id],
  })) as { id: string }

  try {
    await page.goto(layout)
    await customPadding(page, 10)
    await page.getByRole("spinbutton", { name: "自定义页面边距（px）" }).fill("24")
    await expectPadding(page, 24)
    await loginPageAs(page, username, password)
    await page.reload()
    await expect(page.getByTestId("me-nickname")).toHaveText(username)
    await expectPadding(page, 8)
    await page.getByRole("radio", { name: "宽松 16 px" }).press("Space")
    await expectPadding(page, 16)

    await loginPageAs(page, "admin", "123456")
    await page.reload()
    await expectPadding(page, 10)
    await page.getByRole("button", { name: "重置页面边距" }).click()
    await expectPadding(page, 8)

    await loginPageAs(page, username, password)
    await page.reload()
    await expect(page.getByTestId("me-nickname")).toHaveText(username)
    await expectPadding(page, 16)
  } finally {
    await api.del(`/api/v1/sys/users/${account.id}`)
  }
})

test("参数配置在两种滚动模式下吸顶，首控件和侧导航跟随边距", async ({ authedPage: page }) => {
  test.slow()
  await page.setViewportSize({ width: 1208, height: 720 })
  for (const mode of ["content", "page"] as const) {
    await page.goto(layout)
    await page.getByTestId(`pref-scroll-mode-${mode}`).click()
    for (const padding of [4, 8, 16, 24]) {
      await page.goto(layout)
      await customPadding(page, padding)
      await page.goto("/plugins/config")
      const tab = page.locator(visibleTab)
      const bar = tab.getByTestId("config-topbar")
      await expect(tab.getByTestId("config-panel").getByText("最长登录", { exact: true }).first()).toBeVisible()
      await bar.evaluate((el, scrollMode) => {
        const scroll = el.closest('[data-slot="content-scroll"]')
        if (scrollMode === "content") scroll?.scrollTo(0, 280)
        else window.scrollTo(0, 280)
      }, mode)
      await expect.poll(() => bar.evaluate((el) => {
        const scroll = el.closest('[data-slot="content-scroll"]') as HTMLElement
        const barRect = el.getBoundingClientRect()
        const scrollRect = scroll.getBoundingClientRect()
        const first = el.firstElementChild!.getBoundingClientRect()
        const nav = el.parentElement!.querySelector("aside")!.getBoundingClientRect()
        const contentMode = document.documentElement.dataset.scrollMode === "content"
        const top = contentMode ? scrollRect.top : 0
        return {
          scrolled: (contentMode ? scroll.scrollTop : window.scrollY) > 0,
          top: Math.round(barRect.top - top),
          left: Math.round(barRect.left - scrollRect.left),
          right: Math.round(scrollRect.right - barRect.right),
          inset: [Math.round(first.left - barRect.left), Math.round(first.top - barRect.top)],
          navBelow: nav.top >= barRect.bottom - 1,
          documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          contentOverflow: scroll.scrollWidth - scroll.clientWidth,
        }
      })).toEqual({
        scrolled: true, top: 0, left: 0, right: 0, inset: [padding, padding], navBelow: true,
        documentOverflow: 0, contentOverflow: 0,
      })
    }
  }
})

test("权限矩阵在窄屏贴顶，桌面内容滚动时保留静态工具条", async ({ authedPage: page, api }) => {
  test.slow()
  const roles = (await api.get("/api/v1/sys/roles/all")) as { id: string; name: string }[]
  const role = roles.find((item) => item.name === "普通员工")!
  const matrixPath = `/system/role?role=${role.id}&tab=perms`
  const matrix = page.locator(visibleTab).getByTestId("perm-matrix")
  const toolbar = matrix.locator(":scope > div").first()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(layout)
  await customPadding(page, 24)
  for (const mode of ["content", "page"] as const) {
    await page.goto(layout)
    await page.getByTestId(`pref-scroll-mode-${mode}`).click()
    await page.goto(matrixPath)
    await expect(matrix.locator('[data-testid^="perm-row-"]').first()).toBeVisible()
    await expect(toolbar).toHaveCSS("position", "sticky")
    await expect(toolbar).toHaveCSS("top", mode === "content" ? "-24px" : "0px")
    await expect.poll(() => toolbar.evaluate((el, scrollMode) => {
      const container = el.closest('[data-slot="content-scroll"]') as HTMLElement
      if (scrollMode === "content") container.scrollTo(0, 645)
      else window.scrollTo(0, 645)
      const scroll = scrollMode === "content" ? container.scrollTop : window.scrollY
      const origin = scrollMode === "content" ? container.getBoundingClientRect().top : 0
      return { scrolled: scroll > 0, top: Math.round(el.getBoundingClientRect().top - origin) }
    }, mode)).toEqual({ scrolled: true, top: 0 })
  }

  await page.setViewportSize({ width: 1208, height: 720 })
  await page.goto(layout)
  await page.getByTestId("pref-scroll-mode-content").click()
  await page.goto(matrixPath)
  await expect(toolbar).toHaveCSS("position", "static")
})
