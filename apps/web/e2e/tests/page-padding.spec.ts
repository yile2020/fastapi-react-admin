import type { Page } from "@playwright/test"

import { expect, loginPageAs, test } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

const layout = "/profile?section=layout"
const shell = '[data-slot="content-scroll"]'
// 根元素预留滚动条槽时 scrollWidth 可比 clientWidth 小，正差和实际横滚都必须为零。
function horizontalOverflow(delta: number, travel: number) {
  return Math.max(0, delta, Math.abs(travel))
}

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

for (const width of [390, 1023, 1208, 1528]) {
  test(`参数配置在 ${width}px 深度滚动保持吸顶，搜索和操作可用`, async ({ authedPage: page }, info) => {
    test.slow()
    await page.setViewportSize({ width, height: 720 })
    const measurements: unknown[] = []
    const tab = page.locator(visibleTab)
    const bar = tab.getByTestId("config-topbar")
    const search = bar.getByTestId("filter-q")
    const add = bar.getByTestId("add-config")

    try {
      for (const mode of ["content", "page"] as const) {
        await page.goto(layout)
        await page.getByTestId(`pref-scroll-mode-${mode}`).click()
        await expect(page.locator("html")).toHaveAttribute("data-scroll-mode", mode)

        for (const padding of [24, 4, 8, 16]) {
          await page.goto(layout)
          await customPadding(page, padding)
          await page.goto("/plugins/config")
          await expect(tab.getByTestId("config-panel").getByText("最长登录", { exact: true }).first()).toBeVisible()
          const measure = (requested: number) => bar.evaluate((el, { mode, requested }) => {
            const shell = el.closest<HTMLElement>('[data-slot="content-scroll"]')!
            const scrolling = mode === "content" ? shell : document.scrollingElement!
            const max = scrolling.scrollHeight - scrolling.clientHeight
            scrolling.scrollTop = Math.min(max, requested)
            const root = document.scrollingElement!
            const x = root.scrollLeft
            root.scrollLeft = root.scrollWidth
            const travel = root.scrollLeft
            root.scrollLeft = x
            const bounds = el.getBoundingClientRect()
            const container = shell.getBoundingClientRect()
            const control = el.firstElementChild!.getBoundingClientRect()
            const nav = el.parentElement!.querySelector("aside")!.getBoundingClientRect()
            const canClick = (selector: string) => {
              const target = el.querySelector(selector)!
              const rect = target.getBoundingClientRect()
              return target.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
            }
            return {
              scroll: scrolling.scrollTop,
              max,
              top: Math.round(bounds.top - (mode === "content" ? container.top : 0)),
              left: Math.round(bounds.left - container.left),
              right: Math.round(container.right - bounds.right),
              inset: [Math.round(control.left - bounds.left), Math.round(control.top - bounds.top)],
              navBelow: nav.top >= bounds.bottom - 1,
              documentOverflow: root.scrollWidth - root.clientWidth,
              travel,
              viewport: [root.tagName, window.innerWidth, root.clientWidth, root.scrollWidth, document.documentElement.offsetWidth],
              bounds: [bounds.left, bounds.right, container.left, container.right],
              contentOverflow: shell.scrollWidth - shell.clientWidth,
              searchClickable: canClick('[data-testid="filter-q"]'),
              addClickable: canClick('[data-testid="add-config"]'),
            }
          }, { mode, requested })

          const initial = await measure(0)
          const positions = [
            ["shallow", 280], ["repro-540", 540], ["repro-645", 645],
            ["mid", Math.floor(initial.max / 2)], ["near-end", Math.max(0, initial.max - 8)],
            ["end", initial.max], ["scroll-back", 280], ["start", 0],
          ] as const
          for (const [position, requested] of positions) {
            const sample = await measure(requested)
            measurements.push({ width, mode, padding, position, requested, ...sample })
            const label = `${width}px ${mode} ${padding}px ${position}，实际滚距 ${sample.scroll}`
            expect(sample.scroll, label).toBe(Math.min(initial.max, requested))
            expect(sample.top, label).toBe(Math.max(0, initial.top - sample.scroll))
            expect([sample.left, sample.right], label).toEqual([0, 0])
            expect(sample.inset, label).toEqual([padding, padding])
            if (width >= 768) expect(sample.navBelow, label).toBe(true)
            expect([sample.contentOverflow, horizontalOverflow(sample.documentOverflow, sample.travel)], label).toEqual([0, 0])
            expect(sample.searchClickable && sample.addClickable, label).toBe(true)
          }

          if (width === 1208 && padding === 24) {
            await measure(645)
            await add.click()
            await expect(page.getByRole("dialog")).toBeVisible()
            await page.keyboard.press("Escape")
            await expect(page.getByRole("dialog")).toBeHidden()
            await search.fill("最长登录")
            await search.press("Enter")
            await expect(tab.getByTestId("search-scope")).toContainText("最长登录")
          }
        }
      }
    } finally {
      await info.attach("deep-scroll-measurements", {
        body: JSON.stringify(measurements, null, 2),
        contentType: "application/json",
      })
    }
  })
}

test("权限矩阵在窄屏贴顶，桌面内容滚动时保留静态工具条", async ({ authedPage: page, api }, info) => {
  test.slow()
  const roles = (await api.get("/api/v1/sys/roles/all")) as { id: string; name: string }[]
  const role = roles.find((item) => item.name === "普通员工")!
  const matrixPath = `/system/role?role=${role.id}&tab=perms`
  const matrix = page.locator(visibleTab).getByTestId("perm-matrix")
  const toolbar = matrix.locator(":scope > div").first()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(layout)
  await customPadding(page, 24)

  async function checkSticky(mode: "content" | "page") {
    await page.goto(layout)
    await page.getByTestId(`pref-scroll-mode-${mode}`).click()
    await expect(page.locator("html")).toHaveAttribute("data-scroll-mode", mode)
    await page.goto(matrixPath)
    await expect(matrix.locator('[data-testid^="perm-row-"]').first()).toBeVisible()
    await expect(matrix.getByTestId("perm-check-all")).toBeEnabled()
    await expect(toolbar).toHaveCSS("position", "sticky")
    await expect(toolbar).toHaveCSS("top", mode === "content" ? "-24px" : "0px")

    // 窄屏角色列表在矩阵上方。并行用例新增角色后，滚 645px 可能还没有到达矩阵。
    // 用不吸顶的矩阵外框确定阈值，不能拿工具栏自身的偏移当成预期。
    const result = await toolbar.evaluate((el, scrollMode) => {
      const container = el.closest<HTMLElement>('[data-slot="content-scroll"]')!
      const root = scrollMode === "content" ? container : document.scrollingElement!
      root.scrollTop = 0
      const origin = scrollMode === "content" ? container.getBoundingClientRect().top : 0
      const threshold = el.parentElement!.getBoundingClientRect().top - origin
      const max = root.scrollHeight - root.clientHeight
      const measure = (requested: number) => {
        root.scrollTop = requested
        const top = el.getBoundingClientRect().top - origin
        return { requested, scroll: root.scrollTop, top }
      }
      const edge = Math.ceil(threshold)
      const before = measure(edge - 1)
      const after = measure(edge + 1)
      const bottom = measure(max)
      const back = measure(0)
      const deep = measure(Math.max(645, edge + Math.floor(root.clientHeight / 2)))
      const tab = el.closest('[data-tab="/_auth/system/role"][data-visible="true"]')!
      const roles = tab.querySelectorAll('[data-testid^="role-item-"]').length
      return { width: innerWidth, scrollMode, root: root.tagName, roles, threshold, max, before, after, bottom, back, deep }
    }, mode)
    const label = JSON.stringify(result)
    await info.attach(`matrix-${result.width}-${mode}`, { body: label, contentType: "application/json" })
    const { threshold, max, before, after, bottom, back, deep } = result
    expect(threshold, label).toBeGreaterThan(0)
    expect(max, label).toBeGreaterThanOrEqual(deep.requested)
    expect(before.top, label).toBe(threshold - before.requested)
    expect(back.top, label).toBe(threshold)
    for (const sample of [before, after, bottom, back, deep]) {
      expect(sample.scroll, label).toBe(sample.requested)
    }
    for (const sample of [after, bottom, deep]) {
      expect(sample.top, label).toBe(0)
    }
    const search = matrix.getByTestId("perm-search")
    await search.click()
    await expect(search).toBeFocused()
  }

  await checkSticky("content")
  await checkSticky("page")

  await page.setViewportSize({ width: 1208, height: 720 })
  await page.goto(layout)
  await page.getByTestId("pref-scroll-mode-content").click()
  await page.goto(matrixPath)
  await expect(toolbar).toHaveCSS("position", "static")
  await checkSticky("page")
})

test("页面宽度测量能捕获真实横向滚动且不把滚动条槽算成溢出", async ({ authedPage: page }) => {
  await page.goto(layout)
  await page.getByTestId("pref-scroll-mode-page").click()
  await expect(page.locator("html")).toHaveAttribute("data-scroll-mode", "page")
  const [delta, travel] = await page.evaluate(() => {
    const root = document.scrollingElement!
    const extra = document.createElement("div")
    extra.style.cssText = "position:absolute;top:0;left:0;width:150vw;height:1px"
    document.body.append(extra)
    try {
      root.scrollLeft = root.scrollWidth
      return [root.scrollWidth - root.clientWidth, root.scrollLeft] as const
    } finally {
      root.scrollLeft = 0
      extra.remove()
    }
  })
  expect(delta).toBeGreaterThan(0)
  expect(travel).toBeGreaterThan(0)
  expect(horizontalOverflow(delta, travel)).toBeGreaterThan(0)
  expect(horizontalOverflow(1, 0)).toBe(1)
  expect(horizontalOverflow(-1, 1)).toBe(1)
  expect(horizontalOverflow(-1, 0)).toBe(0)
})
