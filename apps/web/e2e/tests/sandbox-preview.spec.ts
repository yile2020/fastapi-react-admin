import { readFile } from "node:fs/promises"

import { expect, test } from "../fixtures/base"

const grid = "/sandbox/components?c=query-grid"
const tab = '[data-tab="/_auth/sandbox/components"]'

test.use({ locale: "zh-CN" })

test("沙箱分片缺失只提示当前页签，其他页签未保存的编辑仍在", async ({ authedPage: page }) => {
  // Vite 开发服务器请求源码，CI 请求带哈希的构建产物。保留开关查询和其他分片。
  await page.route(/\/(?:dev-sandbox\/index\.tsx|assets\/dev-sandbox-[\w-]+\.js)(?:\?|$)/,
    (route) => route.fulfill({ status: 404 }))
  await page.goto("/profile")
  const nickname = page.locator('[data-tab="/_auth/profile"]').getByTestId("p-nickname")
  await nickname.fill("尚未提交的昵称")
  await page.getByTestId("command-trigger").click()
  await page.getByTestId("command-palette-input").fill("组件沙箱")
  await page.getByTestId("command-palette").getByRole("option", { name: /组件沙箱/ }).click()
  const alert = page.locator(tab).getByRole("alert")
  await expect(alert).toContainText("未保存的内容请先保存，再刷新。")
  await expect(alert.getByRole("button", { name: "刷新" })).toBeVisible()
  await page.getByTestId("tab-/_auth/profile").click()
  await expect(nickname).toHaveValue("尚未提交的昵称")
  // 刷新恢复页签时，隐藏沙箱的错误也不能顶掉当前页面。
  await page.reload()
  await expect(nickname).toBeVisible()
  await page.getByTestId("tab-/_auth/sandbox/components").click()
  await expect(alert).toBeVisible()
})

test("手机预览缺失可重试，调参和换端后代码、网址和画面一致", async ({ authedPage: page }) => {
  // E2E 只构建后台壳，拦截两份独立目录，分别模拟入口探测和子窗口。
  let ready = false
  await page.route(/\/(app|mobile)-sandbox\/index\.html(?:\?|$)/, (route) => {
    if (!ready) return route.fulfill({ status: 404 })
    const url = new URL(route.request().url())
    const title = url.pathname.startsWith("/app-") ? "App · Component preview" : "/mobile-sandbox/"
    return route.fulfill({
      contentType: "text/html",
      body: `<title>${title}</title><body><script>document.body.textContent = new URLSearchParams(location.search).get("label")</script></body>`,
    })
  })
  await page.goto("/sandbox/components?c=mobile-button")
  const sandbox = page.locator(tab)
  await expect(sandbox.getByText("预览还没构建")).toBeVisible()
  ready = true
  await sandbox.getByRole("button", { name: "重新检查" }).click()
  const frame = sandbox.frameLocator("iframe").locator("body")
  await expect(frame).toHaveText("完成采购")
  const length = await page.evaluate(() => history.length)
  await sandbox.getByTestId("knob-label").fill("确认登记")
  await expect(frame).toHaveText("确认登记")
  expect(await page.evaluate(() => history.length)).toBe(length)
  await sandbox.getByTestId("platform-app").click()
  await expect(page).toHaveURL(/platform=app&c=mobile-button/)
  await expect(sandbox.locator("iframe")).toHaveAttribute("src", /^\/app-sandbox\//)
  await expect(frame).toHaveText("确认登记")
  await expect(sandbox.locator("pre")).toContainText("确认登记")
  await page.reload()
  await expect(sandbox.getByTestId("platform-app")).toHaveAttribute("aria-selected", "true")
  await expect(page).toHaveURL(/platform=app&c=mobile-button/)
  await sandbox.getByTestId("platform-pc").click()
  await expect(sandbox.locator("iframe")).toHaveCount(0)
})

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
    // 生产构建会压缩 CSS 小数，按实际比例校验密度。
    await expect(preview).toHaveCSS("--font-size-scale", /^0?\.928571(?:429)?$/)
    await stage.getByTestId("grid-column-settings").click()
    const columnSettings = page.locator('[data-slot="popover-content"]').filter({
      has: page.getByTestId("grid-column-check-name"),
    })
    const checkbox = columnSettings.getByTestId("grid-column-check-name")
    await expect(checkbox).toBeVisible()
    const accent = await page.evaluate<string>(
      `getComputedStyle(document.querySelector('[data-tab="/_auth/sandbox/components"] [data-testid="sandbox-stage"] button[aria-pressed="true"]')).backgroundColor`
    )
    await expect(checkbox).toHaveCSS("background-color", accent)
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

for (const [mode, globalPreset, firstPreset] of [
  ["light", "default", "pine"],
  ["dark", "pine", "default"],
] as const) {
  test(`全屏提示跟随局部主题：${mode} / ${globalPreset}`, async ({ authedPage: page }) => {
    await page.goto("/profile?section=theme")
    const settings = page.locator('[data-tab="/_auth/profile"]')
    await settings.getByTestId(`pref-theme-mode-${mode}`).click()
    await settings.getByTestId(`pref-theme-preset-${globalPreset}`).click()
    await page.goto(grid)
    const stage = page.locator(tab).getByTestId("sandbox-stage")
    const preview = stage.locator("[data-preview]")
    const fullscreen = preview.getByTestId("grid-fullscreen")
    const prefs = await page.evaluate("localStorage.getItem('admin:prefs')")
    for (const preset of [firstPreset, globalPreset]) {
      await preview.getByRole("button", { name: preset === "pine" ? "海松" : "默认", exact: true }).click()
      await expect(preview).toHaveAttribute("data-preview", preset)
      const expected = await page.evaluate<string[]>(`(() => {
        const preview = document.querySelector('[data-tab="/_auth/sandbox/components"] [data-testid="sandbox-stage"] [data-preview]')
        const probe = document.createElement('span')
        probe.className = 'text-background bg-foreground rounded-md'
        preview.append(probe)
        const {color, backgroundColor, borderTopLeftRadius} = getComputedStyle(probe)
        probe.remove()
        return [color, backgroundColor, borderTopLeftRadius]
      })()`)
      for (const [index, label] of ["全屏", "退出全屏", "全屏"].entries()) {
        await expect(fullscreen).toHaveAccessibleName(label)
        await fullscreen.hover()
        const tooltip = page.locator('[data-slot="tooltip-content"]').filter({ hasText: new RegExp(`^${label}$`) })
        await expect(tooltip).toBeVisible()
        await expect(tooltip).toHaveCSS("color", expected[0])
        await expect(tooltip).toHaveCSS("background-color", expected[1])
        await expect(tooltip).toHaveCSS("border-top-left-radius", expected[2])
        // 下一次悬停必须重新打开提示，包含全屏切换后的位置变化。
        await page.mouse.move(0, 0)
        await expect(tooltip).toBeHidden()
        if (index < 2) {
          await fullscreen.click()
          await page.mouse.move(0, 0)
        }
      }
    }
    await expect(page.locator("html")).toHaveAttribute("data-preset", globalPreset)
    await expect(page.locator("html")).toHaveCSS("color-scheme", mode)
    expect(await page.evaluate("localStorage.getItem('admin:prefs')")).toBe(prefs)
  })
}

// 从根向内叠加实际背景，包含深色输入组的 bg-input/30。占位符是伪元素，
// 不能用输入值的文字颜色代替。返回 sRGB 色值，失败时能直接看出是哪一层。
const measureContrast = `(() => {
  const root = document.querySelector('[data-tab="/_auth/sandbox/components"]')
  const group = root.querySelector('[data-testid="sandbox-stage"] [data-preview] [data-slot="input-group"]')
  const ctx = document.createElement('canvas').getContext('2d')
  function paint(color, opacity = 1) {
    ctx.globalAlpha = opacity
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
  }
  function luminance(rgb) {
    return rgb.reduce((sum, x, i) => {
      const v = x / 255
      return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    }, 0.05)
  }
  function contrast(node, prop = 'color', pseudo = null, background = node) {
    const colors = []
    for (let e = background; e; e = e.parentElement) colors.unshift(getComputedStyle(e).backgroundColor)
    const bg = colors.reduce((_, color) => paint(color), paint('white'))
    const style = getComputedStyle(node, pseudo)
    const fg = paint(style[prop], Number(style.opacity))
    const ratio = luminance(bg) / luminance(fg)
    return { fg, bg, ratio: Math.max(ratio, 1 / ratio) }
  }
  return {
    path: contrast([...root.querySelectorAll('span')].find(el => el.textContent.endsWith('query-grid.tsx'))),
    label: contrast(group.querySelector('[data-slot="input-group-addon"] span')),
    placeholder: contrast(group.querySelector('input:placeholder-shown'), 'color', '::placeholder'),
    borderInside: contrast(group, 'borderColor'),
    borderOutside: contrast(group, 'borderColor', null, group.parentElement)
  }
})()`

for (const mode of ["light", "dark"]) {
  for (const preset of ["default", "pine"]) {
    test(`客户筛选对比度：${mode} / ${preset}，全局使用另一套主题`, async ({ authedPage: page }) => {
      await page.goto("/profile?section=theme")
      const settings = page.locator('[data-tab="/_auth/profile"]')
      await settings.getByTestId(`pref-theme-mode-${mode}`).click()
      const globalPreset = preset === "pine" ? "default" : "pine"
      await settings.getByTestId(`pref-theme-preset-${globalPreset}`).click()
      await page.goto(grid)
      const stage = page.locator(tab).getByTestId("sandbox-stage")
      await stage.getByRole("button", { name: preset === "pine" ? "海松" : "默认", exact: true }).click()
      await expect(stage.locator("[data-preview]")).toHaveAttribute("data-preview", preset)
      await expect(page.locator("html")).toHaveAttribute("data-preset", globalPreset)
      await expect(page.locator("html")).toHaveCSS("color-scheme", mode)
      const samples = await page.evaluate<Record<string, { ratio: number }>>(measureContrast)
      for (const [key, sample] of Object.entries(samples)) {
        expect.soft(sample.ratio, `${key} ${JSON.stringify(sample)}`).toBeGreaterThanOrEqual(key.startsWith("border") ? 3 : 4.5)
      }
    })
  }
}
