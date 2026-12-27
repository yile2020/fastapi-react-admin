import type { Page } from "@playwright/test"

import { expect, test } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

const shell = '[data-slot="content-scroll"]'
const definitions = "/api/v1/sys/workflow/definitions"

async function geometry(page: Page) {
  return page.getByTestId("wfd-back").evaluate((back) => {
    const toolbar = back.parentElement!
    const designer = toolbar.closest('[data-testid="wfd-designer"]')!
    const workspace = designer.querySelector('[data-testid="wfd-workspace"]')
      ?? designer.querySelector('[data-testid="fd-palette"], [data-testid="flow-canvas"]')!.parentElement!
    const frame = designer.querySelector('[data-testid="wfd-frame"]') ?? designer
    const scroller = designer.closest('[data-slot="content-scroll"]')!
    const issues = designer.querySelector('[data-testid="wfd-issues"]')
    const outer = scroller.getBoundingClientRect()
    const box = frame.getBoundingClientRect()
    const bar = toolbar.getBoundingClientRect()
    const work = workspace.getBoundingClientRect()
    const issueBox = issues?.getBoundingClientRect()
    const steps = toolbar.querySelector("ol")!
    const viewport = document.documentElement
    return {
      gap: work.top - (issueBox?.bottom ?? bar.bottom),
      issueGap: issueBox ? issueBox.top - bar.bottom : 0,
      seam: [getComputedStyle(issues ?? toolbar).borderBottomWidth, getComputedStyle(workspace).borderTopWidth],
      border: getComputedStyle(frame).borderTopWidth,
      radius: getComputedStyle(frame).borderTopLeftRadius,
      edges: [box.top - outer.top, outer.right - box.right, outer.bottom - box.bottom, box.left - outer.left],
      viewportBottom: innerHeight - box.bottom,
      outerScroll: scroller.scrollHeight - scroller.clientHeight,
      documentScroll: viewport.scrollHeight - viewport.clientHeight,
      overflow: Math.max(
        viewport.scrollWidth - viewport.clientWidth,
        scroller.scrollWidth - scroller.clientWidth,
        steps.scrollWidth - steps.clientWidth
      ),
      height: work.height,
    }
  })
}

async function expectSeams(page: Page) {
  await expect.poll(async () => {
    const { gap, issueGap, seam, border, radius, overflow } = await geometry(page)
    return { gap, issueGap, seam, border, rounded: parseFloat(radius) > 0, overflow }
  }).toEqual({
    gap: 0,
    issueGap: 0,
    seam: ["1px", "0px"],
    border: "1px",
    rounded: true,
    overflow: 0,
  })
}

test("两步设计共用单线外框，四边仅取个人边距", async ({ authedPage: page, api }, info) => {
  test.slow()
  const { id } = (await api.post(definitions, {
    code: uniqueCode("FRAME"),
    name: "办公用品采购",
    form: {
      schemaVersion: 1,
      fields: [
        { id: "item", type: "text", label: "采购物品" },
        { id: "amount", type: "number", label: "采购金额" },
        { id: "reason", type: "textarea", label: "采购说明" },
      ],
    },
  })) as { id: string }
  const url = `/workflow/definition?id=${id}&step=form`
  try {
    await page.setViewportSize({ width: 1500, height: 860 })
    await page.goto(url)
    await expect(page.getByTestId("fd-preview")).toBeVisible()
    await expectSeams(page)
    expect((await geometry(page)).edges).toEqual([8, 8, 8, 8])

    const samples: unknown[] = []
    let previousHeight: number | undefined
    for (const padding of [4, 8, 16, 24]) {
      await page.goto("/profile?section=layout")
      const custom = page.getByRole("radio", { name: "自定义", exact: true })
      if (!(await custom.isChecked())) await custom.press("Space")
      const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })
      await input.fill(String(padding))
      await input.press("Enter")
      await page.goto(url)
      await page.reload()
      await expect(page.locator(shell)).toHaveCSS("padding-bottom", `${padding}px`)
      await expectSeams(page)
      const form = await geometry(page)
      expect(form.edges).toEqual([padding, padding, padding, padding])
      expect(form.outerScroll).toBe(0)
      if (previousHeight !== undefined) expect(form.height).toBeLessThan(previousHeight)
      previousHeight = form.height
      await page.getByTestId("wfd-step-flow").click()
      await expect(page.getByTestId("flow-canvas")).toBeVisible()
      await expectSeams(page)
      await expect.poll(async () => (await geometry(page)).edges).toEqual(form.edges)
      const flow = await geometry(page)
      expect(flow.height).toBe(form.height)
      samples.push({ padding, form, flow })
    }
    await info.attach("workspace geometry", { body: JSON.stringify(samples), contentType: "application/json" })
  } finally {
    await api.del(`${definitions}/${id}`)
  }
})

test("工具栏换行、隐藏页签和校验消息均能贴合工作区，短屏可滚到末尾", async ({ authedPage: page, api }, info) => {
  test.slow()
  const { id } = (await api.post(definitions, {
    code: uniqueCode("SHORT"),
    name: "办公用品采购",
    form: {
      schemaVersion: 1,
      fields: [
        {
          id: "item0", type: "select", label: "采购物品 0",
          options: Array.from({ length: 18 }, (_, i) => ({ label: `品类 ${i}`, value: `category${i}` })),
        },
        ...Array.from({ length: 17 }, (_, i) => ({ id: `item${i + 1}`, type: "text", label: `采购物品 ${i + 1}` })),
      ],
    },
  })) as { id: string }
  const url = `/workflow/definition?id=${id}&step=form`
  try {
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto(url)
    await expect(page.getByTestId("fd-preview")).toBeVisible()
    await expectSeams(page)
    const first = await geometry(page)
    expect(first.edges).toEqual([8, 8, 8, 8])
    expect(first.outerScroll).toBe(0)

    await page.getByTestId("fd-field-item0").getByRole("button").first().click()
    const columns = page.locator(
      '[data-testid="fd-palette"] > :last-child, [data-testid="fd-canvas-body"], [data-testid="fd-props"] > :last-child'
    )
    await expect(columns).toHaveCount(3)
    const columnScroll = await columns.evaluateAll((panels) => panels.map((panel) => {
      panel.scrollTop = panel.scrollHeight
      return { at: panel.scrollTop, max: panel.scrollHeight - panel.clientHeight }
    }))
    for (const { at, max } of columnScroll) {
      expect(at).toBeGreaterThan(0)
      expect(at).toBe(max)
    }
    expect((await geometry(page)).outerScroll).toBe(0)
    await page.getByTestId("fd-add-text").click()
    await page.getByTestId("fd-prop-label").fill("交付地点")
    await page.getByTestId("wfd-save").click()
    await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId("fd-canvas-body")).toContainText("交付地点")
    await page.getByRole("button", { name: "手机", exact: true }).click()
    await page.getByTestId("fd-preview").click()
    await expect(page.getByTestId("wf-form")).toBeVisible()
    await page.getByRole("button", { name: "电脑", exact: true }).click()
    await expect(page.getByTestId("wf-form")).toBeVisible()
    await page.getByTestId("fd-preview").click()

    await page.locator('[data-slot="sidebar-trigger"]').click()
    await expect(page.locator('[data-slot="sidebar"][data-collapsible]')).toHaveAttribute("data-state", "collapsed")
    await page.goto("/profile?section=tabs")
    await page.getByTestId("pref-show-tabs").click()
    await expect(page.getByTestId("tab-bar")).toHaveCount(0)
    await page.goto(url)
    await expectSeams(page)
    expect((await geometry(page)).height).toBeGreaterThan(first.height)

    await page.setViewportSize({ width: 1920, height: 1080 })
    await expect.poll(async () => (await geometry(page)).viewportBottom).toBe(8)
    const last = page.getByTestId("fd-field-item17")
    const palette = page.getByTestId("fd-palette")
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await expect(palette).toBeVisible()
    await page.getByTestId("user-menu").click()
    await page.getByTestId("lang-en-US").click()
    await expect(page.getByTestId("wfd-step-flow")).toContainText(/flow/i)
    await expectSeams(page)

    await page.setViewportSize({ width: 390, height: 550 })
    await expectSeams(page)
    await expect(palette).toBeHidden()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await page.locator(shell).evaluate((scroller) => { scroller.scrollTop = scroller.scrollHeight })
    const content = await geometry(page)
    expect(content.viewportBottom).toBe(8)
    expect(content.outerScroll).toBeGreaterThan(0)
    expect(content.documentScroll).toBe(0)

    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto("/profile?section=layout")
    await page.getByTestId("pref-scroll-mode-page").click()
    await page.setViewportSize({ width: 390, height: 850 })
    await page.goto(url)
    await expect(page.locator("html")).toHaveAttribute("data-scroll-mode", "page")
    await expectSeams(page)
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await page.locator("html").evaluate((root) => { root.scrollTop = root.scrollHeight })
    const wholePage = await geometry(page)
    expect(wholePage.viewportBottom).toBe(8)
    expect(wholePage.outerScroll).toBe(0)
    expect(wholePage.documentScroll).toBeGreaterThan(0)

    await page.getByTestId("wfd-publish").click()
    const issues = page.getByTestId("wfd-issues")
    await expect(issues).toBeVisible()
    await expectSeams(page)
    const validation = await geometry(page)
    await page.getByTestId("wfd-step-basic").click()
    await page.getByTestId("wfd-workspace").locator('input[maxlength="64"]').fill("办公用品采购 · 更新")
    await expect(issues).toHaveCount(0)
    await expectSeams(page)
    await page.getByTestId("wfd-step-publish").click()
    await expectSeams(page)
    await info.attach("responsive geometry", { body: JSON.stringify({ first, columnScroll, content, wholePage, validation }), contentType: "application/json" })
  } finally {
    await api.del(`${definitions}/${id}`)
  }
})
