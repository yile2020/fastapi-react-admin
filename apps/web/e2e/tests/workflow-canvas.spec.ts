import type { Locator, Page } from "@playwright/test"
import { expect, test, type ApiClient } from "../fixtures/base"

const base = "/api/v1/sys/workflow"

function step(id: string, name: string) {
  return {
    type: "approval",
    id,
    name,
    assignee: { kind: "initiator" },
    mode: "any",
    onEmpty: "reject",
    next: null,
  }
}

async function setup(page: Page, api: ApiClient) {
  const code = `CANVAS_${Date.now()}`
  const group = {
    type: "condition",
    name: "金额分级",
    id: "group",
    next: step("join", "完结核验"),
    branches: [
      {
        id: "first",
        name: "大额",
        when: { var: "amount", op: "gte", value: 5000 },
        child: step("one", "甲审"),
      },
      {
        id: "second",
        name: "条件 2",
        when: { var: "amount", op: "gte", value: 2000 },
        child: step("two", "乙审"),
      },
      {
        id: "other",
        name: "其他",
        default: true,
        child: step("three", "甲审"),
      },
    ],
  }
  const { id } = (await api.post(`${base}/definitions`, {
    code,
    name: "画布回归",
    form: {
      schemaVersion: 1,
      fields: [{ id: "amount", label: "金额", type: "number" }],
    },
    model: {
      schemaVersion: 1,
      root: { id: "start", type: "start", next: group },
    },
  })) as { id: string }
  await page.goto(`/workflow/definition?id=${id}&step=flow&sel=group:second`)
  await expect(
    page.getByTestId("flow-directory").locator("[data-slot=combobox-value]")
  ).toHaveText("条件 2")
  return { code, url: `${base}/definitions/${id}` }
}

async function point(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw Error("找不到画布元素")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function expectCanvasReady(page: Page, trigger: Locator) {
  await expect(page.getByTestId("flow-props")).toHaveCount(0)
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
  await expect(trigger).toBeFocused()
}

async function drag(page: Page, start: Locator, end: Locator) {
  const a = await point(start)
  const b = await point(end)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 12 })
}

test.use({ viewport: { width: 1710, height: 980 } })

test("分支移位整列随行，试跑与发布后发起都走先命中的分支", async ({
  authedPage: page,
  api,
}) => {
  const { code, url } = await setup(page, api)
  const second = page.getByTestId("flow-branch-second")
  const first = page.getByTestId("flow-branch-first")
  const directory = page
    .getByTestId("flow-directory")
    .locator("[data-slot=combobox-value]")
  await directory.click()
  await page.getByPlaceholder("搜索节点或分支").fill("甲审")
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(directory).toHaveText("条件 2")
  await directory.click()
  await page.getByPlaceholder("搜索节点或分支").fill("乙审")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(directory).toHaveText("乙审")
  const approval = page.getByTestId("flow-node-two").locator("[data-flow-open]")
  await approval.click()
  await expect(page.getByTestId("node-name")).toHaveValue("乙审")
  await page.getByTestId("flow-cancel").click()
  await expectCanvasReady(page, approval)
  const branch = second.locator("[data-flow-open]")
  await branch.click()
  await expect(page.getByTestId("branch-name")).toHaveValue("条件 2")
  await page.keyboard.press("Escape")
  await expectCanvasReady(page, branch)
  await expect(directory).toHaveText("条件 2")
  await expect(page.getByTestId("wfd-undo")).toBeDisabled()
  await drag(page, second, first)
  await expect(page.locator("[data-landing]")).toHaveCount(1)
  await page.mouse.up()
  await expect(second).toContainText("优先级 1")
  await expect(directory).toHaveText("条件 2")
  await page.getByTestId("wfd-undo").click()
  await expect(second).toContainText("优先级 2")
  await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
  await page.getByTestId("wfd-redo").click()
  await expect(second).toContainText("优先级 1")
  await page.getByTestId("wfd-trial").click()
  const trial = page.getByTestId("flow-trial")
  await trial.getByTestId("wf-field-amount").locator("input").fill("6800")
  await trial.getByTestId("trial-act-submit").click()
  await expect(trial.getByRole("heading", { name: "乙审" })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByTestId("wfd-save").click()
  await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
  await page.reload()
  await expect(second).toContainText("优先级 1")
  await expect(directory).toHaveText("条件 2")
  await expect(page.getByTestId("flow-props")).toHaveCount(0)
  await second.locator("[data-flow-open]").click()
  await expect(
    page.getByTestId("flow-props").getByRole("textbox").first()
  ).toHaveValue("条件 2")
  await page.getByTestId("flow-cancel").click()
  expect(await api.post(`${url}/publish`)).toMatchObject({ published: true })
  const { instance_id: instance } = (await api.post(`${base}/instances`, {
    code,
    form: { amount: 6800 },
    key: crypto.randomUUID(),
  })) as { instance_id: string }
  expect(await api.get(`${base}/instances/${instance}`)).toMatchObject({
    node_state: { "branch:second": "taken", two: "current" },
  })
  await page.goto(`/workflow/inbox?id=${instance}`)
  await page.getByTestId("wf-tab-flow").click()
  const view = page.getByTestId("wf-instance-sheet").getByTestId("flow-view")
  await expect(view.getByTestId("flow-node-two")).toHaveAttribute(
    "data-state",
    "current"
  )
  await expect(
    view.locator("[data-flow-drop],[data-flow-branch],button")
  ).toHaveCount(0)
})

test("缩放、平移、取消和非法落点不写历史，同组节点跨分支可撤销重做", async ({
  authedPage: page,
  api,
}) => {
  const { url } = await setup(page, api)
  const canvas = page.getByTestId("flow-canvas")
  const source = page.getByTestId("flow-node-two")
  const dest = page.getByTestId("flow-add-in-first")
  const undo = page.getByTestId("wfd-undo")
  const ids = () =>
    canvas
      .locator("[data-flow-id]")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-flow-id")))
  const original = await ids()
  const moved = [
    "start",
    "group:first",
    "two",
    "one",
    "group:second",
    "group:other",
    "three",
    "join",
    "$end",
  ]
  const center = await point(canvas)
  const before = await point(source)
  await page.mouse.move(center.x - 180, center.y - 175)
  await page.mouse.down()
  await page.mouse.move(center.x - 115, center.y - 135, { steps: 8 })
  await page.mouse.up()
  const after = await point(source)
  expect(after.x - before.x).toBeCloseTo(65, 0)
  expect(after.y - before.y).toBeCloseTo(40, 0)
  await page.getByRole("button", { name: "定位节点" }).click()
  await drag(page, source, dest)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  for (const [from, to] of [
    [source, page.getByTestId("flow-add-in-second")],
    [source, page.getByTestId("flow-add-after-group")],
    [
      page.getByTestId("flow-branch-other"),
      page.getByTestId("flow-branch-first"),
    ],
  ]) {
    await drag(page, from, to)
    await page.mouse.up()
  }
  expect(await ids()).toEqual(original)
  await expect(undo).toBeDisabled()
  for (const zoom of ["缩小", "恢复 100%", "放大"]) {
    await page.getByTitle("恢复 100%").click()
    if (zoom !== "恢复 100%")
      await page.getByRole("button", { name: zoom, exact: true }).click()
    await drag(page, source, dest)
    await expect(canvas.locator("[data-landing]")).toHaveCount(1)
    await page.mouse.up()
    await expect.poll(ids).toEqual(moved)
    await undo.click()
    await expect.poll(ids).toEqual(original)
    await expect(undo).toBeDisabled()
  }
  await page.getByTestId("wfd-redo").click()
  await expect.poll(ids).toEqual(moved)
  await page.getByTestId("wfd-save").click()
  await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
  await page.reload()
  await expect.poll(ids).toEqual(moved)
  await source.locator("[data-flow-open]").click()
  await expect(page.getByTestId("node-name")).toHaveValue("乙审")
  await api.del(url)
})

test("距底边 32px 横拖条件时不纵向滚动，合法落点保持唯一", async ({
  authedPage: page,
  api,
}) => {
  const { url } = await setup(page, api)
  const canvas = page.getByTestId("flow-canvas")
  const second = page.getByTestId("flow-branch-second")
  const first = page.getByTestId("flow-branch-first")
  const frame = (await canvas.boundingBox())!
  const y = frame.y + frame.height - 32
  const delta = (await point(second)).y - y
  await canvas.evaluate((el, dy) => el.scrollBy(0, dy), delta)
  expect((await point(second)).y).toBe(y)
  const top = await canvas.evaluate((el) => el.scrollTop)
  await drag(page, second, first)
  await expect(page.locator("[data-landing]")).toHaveCount(1)
  expect(await canvas.evaluate((el) => el.scrollTop)).toBe(top)
  await page.mouse.up()
  await expect(second).toContainText("优先级 1")
  await page.getByTestId("wfd-undo").click()
  await expect(second).toContainText("优先级 2")
  await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
  await api.del(url)
})

test("滚轮后沿边缘滚动，Esc 取消，插入弹层可添加和删除嵌套条件", async ({
  authedPage: page,
  api,
}) => {
  const { url } = await setup(page, api)
  const canvas = page.getByTestId("flow-canvas")
  const source = page.getByTestId("flow-node-two")
  const dest = page.getByTestId("flow-add-in-first")
  const scroll = () => canvas.evaluate((n) => n.scrollTop)
  const top = await scroll()
  await canvas.hover()
  await page.mouse.wheel(0, 70)
  await expect.poll(scroll).toBeGreaterThan(top)
  const before = await scroll()
  const p = await point(source)
  const frame = (await canvas.boundingBox())!
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x, frame.y + frame.height - 10, { steps: 8 })
  await expect.poll(scroll).toBeGreaterThan(before + 20)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(page.getByTestId("wfd-undo")).toBeDisabled()
  await page.getByRole("button", { name: "定位节点" }).click()
  await canvas.hover()
  await page.mouse.wheel(0, 60)
  await expect.poll(scroll).toBeGreaterThan(top)
  await drag(page, source, dest)
  await page.mouse.up()
  await expect(page.getByTestId("wfd-dirty")).toBeVisible()
  await page.getByTestId("wfd-undo").click()
  await dest.click()
  await page.getByTestId("flow-add-condition").click()
  await expect(page.getByTestId("branch-name")).toBeVisible()
  await page.getByTestId("flow-confirm").click()
  await expect(canvas.locator("[data-flow-branch]")).toHaveCount(5)
  await expectCanvasReady(page, dest)
  const order = () =>
    canvas.locator("[data-flow-branch]").evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-flow-branch"))
    )
  const inserted = await order()
  const nested = canvas
    .locator('[data-flow-branch]:not([data-flow-branch^="group:"])')
    .first()
  await drag(page, nested, page.getByTestId("flow-branch-first"))
  await expect(page.getByText("只能在同一条件组内排序")).toBeVisible()
  await page.mouse.up()
  expect(await order()).toEqual(inserted)
  await page.getByTestId("wfd-undo").click()
  await expect(canvas.locator("[data-flow-branch]")).toHaveCount(3)
  await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
  await page.getByTestId("wfd-redo").click()
  expect(await order()).toEqual(inserted)
  await canvas.getByRole("button", { name: "删除整个条件分支" }).last().click()
  await expect(canvas.locator("[data-flow-branch]")).toHaveCount(3)
  await api.del(url)
})

test("窄屏下长名称不覆盖缩放，英文目录支持键盘和左右移", async ({
  authedPage: page,
  api,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("admin:language", "en-US")
  )
  const { url } = await setup(page, api)
  const card = page.getByTestId("flow-branch-second")
  await expect(card).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 850 })
  await expect(card).toBeInViewport({ ratio: 0.95 })
  const name = "Long branch name ".repeat(3)
  await card.locator("[data-flow-open]").click()
  await page.getByTestId("flow-props").getByRole("textbox").first().fill(name)
  await page.getByTestId("flow-confirm").click()
  const directory = page.getByTestId("flow-directory")
  await expect(directory).toContainText(name.trim())
  const dir = (await directory.boundingBox())!
  const zoom = (await page
    .getByRole("button", { name: "Zoom out", exact: true })
    .boundingBox())!
  expect(dir.x + dir.width).toBeLessThan(zoom.x)
  expect(zoom.x).toBeLessThan(390)
  await directory.click()
  await expect(page.getByPlaceholder("Find a step or branch")).toBeVisible()
  await page.getByPlaceholder("Find a step or branch").fill("大额")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(page.getByTestId("flow-branch-first")).toBeInViewport({ ratio: 0.95 })
  await directory.click()
  await page.getByPlaceholder("Find a step or branch").fill(name.trim())
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(card).toBeInViewport({ ratio: 0.95 })
  await directory.click()
  await page.keyboard.press("Escape")
  const left = card.getByRole("button", { name: "Move left", exact: true })
  await left.focus()
  await page.keyboard.press("Enter")
  await expect(left).toBeDisabled()
  await card.getByRole("button", { name: "Move right", exact: true }).click()
  await expect(left).toBeEnabled()
  await api.del(url)
})

test("非中心节点设置不平移，取消不写历史，新增与编辑各可一步撤销", async ({ authedPage: page, api }) => {
  await page.setViewportSize({ width: 1500, height: 860 })
  const { url } = await setup(page, api)
  const by = (id: string) => page.getByTestId(id)
  const card = by("flow-node-one").locator("[data-flow-open]")
  const view = async () => ({
    center: await point(card),
    scroll: await by("flow-canvas").evaluate(el => [el.scrollLeft, el.scrollTop]),
    zoom: await page.getByTitle("恢复 100%").textContent(),
  })
  await expect(by("flow-props")).toHaveCount(0)
  await page.getByRole("button", { name: "缩小", exact: true }).click()
  await expect(page.getByTitle("恢复 100%")).toContainText("90%")
  const before = await view()
  await card.click()
  await by("node-name").fill("未确认的名称")
  expect(await view()).toEqual(before)
  await page.keyboard.press("Escape")
  await expect(card).toBeFocused()
  expect(await view()).toEqual(before)
  await expect(by("wfd-undo")).toBeDisabled()

  const add = by("flow-add-after-one")
  await add.click()
  await by("flow-add-approval").click()
  await by("node-name").fill("取消新增")
  await by("flow-cancel").click()
  await expect(add).toBeFocused()
  await expect(by("wfd-undo")).toBeDisabled()
  await expect(by("flow-canvas")).not.toContainText("取消新增")
  await add.click()
  await by("flow-add-approval").click()
  await by("node-name").fill("复核")
  await by("node-rule-kind-initiator").click()
  await by("flow-confirm").click()
  await expect(by("flow-canvas")).toContainText("复核")
  await card.press("Space")
  await expect(by("node-name")).toHaveValue("甲审")
  await by("node-rule-kind-role").click()
  await by("flow-props").getByText("选择角色", { exact: true }).click()
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(by("flow-props")).toBeVisible()
  await by("node-name").fill("临时")
  await by("flow-cancel").click()
  await expect(by("flow-canvas")).toContainText("复核")
  await card.press("Enter")
  await by("node-name").fill("财务")
  await by("node-mode-all").click()
  await by("flow-confirm").click()
  await expect(by("flow-node-one")).toContainText("会签")
  await by("wfd-undo").click()
  await expect(by("flow-node-one")).toContainText("甲审")
  await expect(by("flow-node-one")).not.toContainText("会签")
  await expect(by("flow-canvas")).toContainText("复核")
  await by("wfd-undo").click()
  await expect(by("wfd-undo")).toBeDisabled()
  await expect(by("wfd-dirty")).toHaveCount(0)
  await by("wfd-redo").click()
  await expect(by("flow-canvas")).toContainText("复核")
  await api.del(url)
})

test("点击移动仅开放合法连线，取消可返回，跨分支移动与箭头排序保存后完整回读", async ({ authedPage: page, api }) => {
  const { url } = await setup(page, api)
  const by = (id: string) => page.getByTestId(id)
  const source = by("flow-move-two")
  const target = page.locator('[data-flow-place="group:first"]')
  await source.click()
  await expect(target).toBeVisible()
  await expect(page.locator('[data-flow-place="two"],[data-flow-place="group:second"],[data-flow-place="group"],[data-flow-place="start"]')).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(source).toBeFocused()
  await source.press("Enter")
  await by("flow-cancel-move").click()
  await expect(by("wfd-undo")).toBeDisabled()
  await source.click()
  await target.press("Enter")
  await expect(by("flow-props")).toHaveCount(0)
  await by("wfd-undo").click()
  await expect(by("wfd-undo")).toBeDisabled()
  await by("wfd-redo").click()
  const second = by("flow-branch-second")
  await second.getByRole("button", { name: "左移" }).click()
  await expect(second).toContainText("优先级 1")
  await expect(second.getByRole("button", { name: "左移" })).toBeDisabled()
  await expect(by("flow-branch-other").getByRole("button", { name: /左移|右移/ })).toHaveCount(0)
  await by("wfd-undo").click()
  await expect(second).toContainText("优先级 2")
  await by("wfd-redo").click()
  await by("wfd-save").click()
  await expect(by("wfd-dirty")).toHaveCount(0)
  await page.reload()
  await expect(second).toContainText("优先级 1")
  expect(await api.get(url)).toMatchObject({
    model: { root: { next: {
      branches: [
        { id: "second", child: null },
        { id: "first", child: { id: "two", assignee: { kind: "initiator" }, next: { id: "one" } } },
        { id: "other", default: true, child: { id: "three" } },
      ],
      next: { id: "join" },
    } } },
  })
  await api.del(url)
})

for (const language of ["zh-CN", "en-US"]) {
  test(`390px 目录快速取消不夺走排序焦点，换序可撤销和回读 · ${language}`, async ({
    authedPage: page,
    api,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem("admin:language", lang), language)
    await page.setViewportSize({ width: 390, height: 850 })
    const { url } = await setup(page, api)
    const directory = page.getByTestId("flow-directory")
    const input = page.locator('[data-slot="combobox-input"]')
    const card = page.getByTestId("flow-branch-second")
    const left = card.getByRole("button", {
      name: language === "en-US" ? "Move left" : "左移",
      exact: true,
    })
    const first = page.getByTestId("flow-branch-first")
    const order = () =>
      page.locator('[data-flow-branch^="group:"]').evaluateAll((items) =>
        items.map((el) => el.getAttribute("data-flow-branch"))
      )
    const original = ["group:first", "group:second", "group:other"]
    const moved = ["group:second", "group:first", "group:other"]
    await expect(card).toBeInViewport()
    for (const mode of ["ready", "rapid", "tab", "rapid"]) {
      await directory.click()
      if (mode === "ready") await expect(input).toBeFocused()
      await page.keyboard.press("Escape")
      if (mode === "ready") await expect(directory).toBeFocused()
      if (mode === "tab") await page.keyboard.press("Tab")
      await left.focus()
      await page.keyboard.press("Enter")
      await expect(left).toBeDisabled()
      await expect(directory).toHaveAttribute("aria-expanded", "false")
      await expect(input).not.toBeVisible()
      expect(await order()).toEqual(moved)
      await page.getByTestId("wfd-undo").click()
      await expect(left).toBeEnabled()
      await expect(page.getByTestId("wfd-undo")).toBeDisabled()
      expect(await order()).toEqual(original)
    }
    await page.getByTestId("wfd-redo").click()
    await page.getByTestId("wfd-save").click()
    await expect(page.getByTestId("wfd-dirty")).toHaveCount(0)
    await page.reload()
    await expect(first).toBeAttached()
    expect(await order()).toEqual(moved)
    await api.del(url)
  })
}
