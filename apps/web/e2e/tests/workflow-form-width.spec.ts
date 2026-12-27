import { expect, test } from "../fixtures/base"

test("表单容器在 58rem 切换布局，78rem 附近增宽时画布不收窄", async ({
  authedPage: page,
  api,
}) => {
  const code = `LAYOUT_${Date.now()}`
  const { id } = (await api.post("/api/v1/sys/workflow/definitions", {
    code,
    name: code,
    form: {
      schemaVersion: 1,
      fields: [{ id: "item", type: "text", label: "物品" }],
    },
  })) as { id: string }
  try {
    await page.setViewportSize({ width: 1528, height: 900 })
    await page.goto(`/workflow/definition?id=${id}&step=form`)
    const palette = page.getByTestId("fd-palette")
    const preview = page.getByTestId("fd-preview")
    const sidebar = page.locator('[data-slot="sidebar"][data-collapsible]')
    const scroller = page
      .locator('[data-slot="content-scroll"]')
      .filter({ has: preview })
    await expect(preview).toBeVisible()
    // 只模拟外壳提供的实际空间，保持两个留白设置独立于偏好存储。
    const measure = async (width: number, space: number) => {
      await page.setViewportSize({ width, height: 900 })
      await scroller.evaluate((el, px) => {
        el.style.padding = `${px}px`
      }, space)
      return palette.evaluate((left) => {
        const grid = left.parentElement!
        const section = grid.querySelector("section")!
        const scroll = grid.closest<HTMLElement>(
          '[data-slot="content-scroll"]'
        )!
        const bar = section.firstElementChild!
        const root = document.documentElement
        const right = grid.lastElementChild!
        return {
          width: grid.closest('[data-testid="wfd-designer"]')!.getBoundingClientRect().width,
          left: left.getBoundingClientRect().width,
          right: right.getBoundingClientRect().width,
          center: section.offsetWidth,
          overflow: Math.max(
            root.scrollWidth - root.clientWidth,
            scroll.scrollWidth - scroll.clientWidth,
            bar.scrollWidth - bar.clientWidth
          ),
        }
      })
    }
    for (const state of ["expanded", "collapsed"]) {
      await expect(sidebar).toHaveAttribute("data-state", state)
      await page.evaluate(async () => {
        await Promise.allSettled(
          document
            .getAnimations()
            .filter(
              (a) =>
                a instanceof CSSTransition && a.transitionProperty === "width"
            )
            .map((a) => a.finished)
        )
      })
      for (const width of [390, 1200, 1208, 1519, 1520, 1528, 1536, 1648]) {
        const widePadding = await measure(width, 16)
        const tightPadding = await measure(width, 8)
        expect(tightPadding.width - widePadding.width).toBe(16)
        for (const row of [widePadding, tightPadding]) {
          expect(row.overflow).toBe(0)
          if (row.width < 928) {
            expect(row.left + row.right).toBe(0)
          } else if (row.width <= 1248) {
            expect([row.left, row.right]).toEqual([224, 304])
          } else if (row.width >= 1376) {
            expect([row.left, row.right]).toEqual([240, 336])
          } else {
            expect(row.left).toBeGreaterThanOrEqual(224)
            expect(row.left).toBeLessThanOrEqual(240)
            expect(row.right).toBeGreaterThanOrEqual(304)
            expect(row.right).toBeLessThanOrEqual(336)
          }
        }
        if (widePadding.width >= 928)
          expect(tightPadding.center).toBeGreaterThan(widePadding.center)
        if (width === 1528 && state === "expanded") {
          expect(widePadding.center).toBe(710)
          expect(tightPadding.center).toBe(723)
        }
      }
      if (state === "expanded")
        await page.locator('[data-slot="sidebar-trigger"]').click()
    }
    await measure(1528, 8)
    await page
      .getByTestId("fd-add-section")
      .dragTo(page.getByTestId("fd-field-item").getByRole("button").first())
    const first = page.locator('[data-testid^="fd-field-"]').first()
    await expect(first).toContainText("分组标题")
    await first.getByRole("button").first().click()
    await page.getByTestId("fd-prop-label").fill("物品信息")
    await preview.click()
    await expect(page.getByTestId("wf-form")).toContainText("物品信息")
    await preview.click()
    await expect(first).toContainText("物品信息")
    await measure(390, 8)
    await page.getByRole("button", { name: "画布", exact: true }).click()
    await first.getByRole("button").first().click()
    await expect(page.getByTestId("fd-prop-label")).toHaveValue("物品信息")
    await page.getByRole("button", { name: "画布", exact: true }).click()
    await preview.click()
    await expect(page.getByTestId("wf-form")).toContainText("物品信息")
    expect(
      await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBe(0)
  } finally {
    await api.del(`/api/v1/sys/workflow/definitions/${id}`)
  }
})
