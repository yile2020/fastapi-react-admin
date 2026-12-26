import { readFile } from "node:fs/promises"

import { expect, test } from "../fixtures/base"

const grid = "/sandbox/components?c=query-grid"
const tab = '[data-tab="/_auth/sandbox/components"]'

test.use({ locale: "zh-CN" })

test("客户筛选预览继承密度，列设置跟随预览且不改全局偏好", async ({ authedPage: page }) => {
  await page.goto("/profile?section=theme")
  const settings = page.locator('[data-tab="/_auth/profile"]')
  await settings.getByTestId("pref-density-compact").click()
  await settings.getByTestId("pref-theme-mode-light").click()
  await settings.getByTestId("pref-theme-preset-pine").click()
  await page.goto(grid)
  const stage = page.locator(tab).getByTestId("sandbox-stage")
  await expect(stage).toBeVisible()
  const original = await page.evaluate("localStorage.getItem('admin:prefs')")
  for (const [name, preset] of [["默认", "default"], ["海松", "pine"]] as const) {
    await stage.getByRole("button", { name, exact: true }).click()
    const preview = stage.locator("[data-preview]")
    await expect(preview).toHaveAttribute("data-preview", preset)
    await expect(preview).toHaveCSS("--density-row-height", "26px")
    await expect(preview).toHaveCSS("--font-size-scale", "0.928571429")
    await stage.getByTestId("grid-column-settings").click()
    const checkbox = page.getByTestId("grid-column-check-name")
    await expect(checkbox).toBeVisible()
    const accent = await page.evaluate(
      `getComputedStyle(document.querySelector('${tab} [data-testid="sandbox-stage"] button[aria-pressed="true"]')).backgroundColor`
    )
    await expect(checkbox).toHaveCSS("background-color", String(accent))
    await page.keyboard.press("Escape")
    await expect(checkbox).toBeHidden()
    expect(await page.evaluate("localStorage.getItem('admin:prefs')")).toBe(original)
  }
})

test("写入失败时可手动复制，重试写入完整示例源码", async ({ authedPage: page }) => {
  // 只拦截当前测试页的写入，永不接触系统剪贴板。
  await page.addInitScript(`
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async text => {
        if (!window.allowCopy) throw new Error("denied")
        window.example = text
      }
    } })
  `)
  await page.goto(grid)
  const sandbox = page.locator(tab)
  const copy = sandbox.getByTestId("sandbox-copy")
  await copy.click()
  const alert = sandbox.getByRole("alert")
  await expect(alert).toContainText("手动复制")
  await page.evaluate("window.allowCopy = true")
  await copy.click()
  await expect(alert).toBeHidden()
  const source = new URL("../../../../packages/platform/src/pages/dev-sandbox/demos/query-grid.tsx", import.meta.url)
  expect(await page.evaluate("window.example")).toBe(await readFile(source, "utf8"))
})

test("海松浅色的源码路径和输入框边界可辨", async ({ authedPage: page }) => {
  await page.goto("/profile?section=theme")
  const settings = page.locator('[data-tab="/_auth/profile"]')
  await settings.getByTestId("pref-theme-mode-light").click()
  await settings.getByTestId("pref-theme-preset-pine").click()
  await page.goto(grid)
  await expect(page.locator(tab).getByTestId("sandbox-stage")).toBeVisible()
  // Canvas 负责将 oklch、半透明文字和实际祖先背景合成到同一 sRGB 色域。
  const ratios = await page.evaluate<number[]>(`(() => {
    const root = document.querySelector('${tab}')
    const ctx = document.createElement('canvas').getContext('2d')
    function paint(color) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, x, i) => {
        const v = x / 255
        return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      }, 0.05)
    }
    function contrast(node, prop) {
      const colors = []
      for (let e = node; e; e = e.parentElement) colors.unshift(getComputedStyle(e).backgroundColor)
      const bg = colors.reduce((_, color) => paint(color), paint('white'))
      const fg = paint(getComputedStyle(node)[prop])
      return Math.max(bg / fg, fg / bg)
    }
    return [
      contrast([...root.querySelectorAll('span')].find(el => el.textContent.endsWith('query-grid.tsx')), 'color'),
      contrast(root.querySelector('[data-preview] [data-slot="input-group"]'), 'borderColor')
    ]
  })()`)
  expect(ratios[0]).toBeGreaterThanOrEqual(4.5)
  expect(ratios[1]).toBeGreaterThanOrEqual(3)
})
