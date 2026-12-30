import type { Locator, Page } from "@playwright/test"

import { expect, test } from "../fixtures/base"

test.use({
  locale: "zh-CN",
  viewport: { width: 1440, height: 900 },
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
})

const shell = '[data-slot="content-scroll"]'
const visible = '[data-tab][data-visible="true"]:visible'
const content = visible + ' [data-slot="page-shell"]'

async function checkScrollbar(page: Page) {
  await page.goto("/dashboard")
  await expect(page.getByTestId("dash-visits-chart")).toBeVisible()
  const width = await page
    .locator(shell)
    .evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)
  expect(width, "必须在滚动条占位环境下测量").toBeGreaterThan(0)
  return width
}

test("滚到底后最后一张卡片下方仍有页面边距", async ({ authedPage: page }) => {
  const width = await checkScrollbar(page)
  const bottom = await page.getByTestId("dash-visits").evaluate((el) => {
    const box = el.closest<HTMLElement>('[data-slot="content-scroll"]')!
    box.scrollTop = box.scrollHeight
    return (
      box.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom
    )
  })
  expect(
    Math.abs(bottom - 8),
    `S=${width}，底边实测 ${bottom}，预期 8`
  ).toBeLessThanOrEqual(1)
})

const dashboard = "/dashboard"
const users = "/system/user"
const plugin = "/system/plugin"
const redis = "/monitor/redis"
const storage = "/system/storage"
const settings = "/plugins/config"
const profile = "/profile"
const paged = [dashboard, redis, plugin, settings, profile]
const pagination = '[data-slot="pagination"]'
const table = '[data-slot="table-container"]'
const ready: Record<string, string> = {
  [dashboard]: '[data-testid="dash-visits-chart"]',
  [redis]: '[data-testid="card-commands"]',
  [plugin]: '[data-testid="plugin-grid"] > [data-slot="card"]',
  [storage]: '[data-testid^="storage-card-"]',
  [settings]: '[data-testid^="section-"]',
  [profile]: '[data-testid="profile-username"]',
  [users]: "tbody tr td",
  "/system/role": '[data-testid^="perm-row-"]',
  "/workflow/definition": '[data-testid^="wfd-row-"]',
  "/workflow/inbox": '[data-testid="wf-inbox-list"]',
}

function near(actual: number, expected: number, label: string) {
  expect(
    Math.abs(actual - expected),
    `${label} 实测 ${actual}，预期 ${expected}`
  ).toBeLessThanOrEqual(1)
}

async function open(page: Page, path: string) {
  await page.goto(path)
  const body = page.locator(content)
  await expect(body).toBeVisible()
  const target = ready[path.split("?")[0]]
  if (target) await expect(body.locator(target).first()).toBeVisible()
  await expect(
    body
      .locator(
        '[data-testid="table-skeleton-row"], [data-testid="query-error"], [data-testid="monitor-skeleton"]'
      )
      .first()
  ).toBeHidden()
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    )
  })
  return body
}

// 短页量撑满内容列的外壳，长页同时量到最末子块，避免收缩后的外壳掩盖内容溢出。
async function edges(page: Page, padding = 8, whole = false) {
  const sample = await page.locator(content).evaluate((el, whole) => {
    const box = el.closest<HTMLElement>('[data-slot="content-scroll"]')!
    const frame = el.closest<HTMLElement>("[data-page-fill]")!
    const root = document.documentElement
    const scroll = whole ? root : box
    const rect = (e: Element) => e.getBoundingClientRect()
    scroll.scrollTop = 0
    const b = rect(box)
    const f = rect(frame)
    const s = box.offsetWidth - box.clientWidth
    const top =
      rect(
        el.querySelector('[data-testid="config-topbar"] > :first-child') ?? el
      ).top - b.top
    const right = b.right - f.right
    const left = f.left - b.left
    const extra = scroll.scrollHeight - scroll.clientHeight
    scroll.scrollTop = scroll.scrollHeight
    const children = [...el.children].filter(
      (e) =>
        e.clientHeight > 1 &&
        !["absolute", "fixed"].includes(getComputedStyle(e).position)
    )
    const end = Math.max(
      rect(frame).bottom,
      rect(el).bottom,
      ...children.map((e) => rect(e).bottom)
    )
    const bottom =
      (whole && extra > 0 ? root.clientHeight : rect(box).bottom) - end
    const overflow = [box, root].map((e) =>
      Math.max(0, e.scrollWidth - e.clientWidth)
    )
    const other = whole ? box : root
    const second = other.scrollHeight - other.clientHeight
    scroll.scrollTop = 0
    return { top, right, bottom, left, s, extra, second, overflow }
  }, whole)
  const label = page.url() + JSON.stringify(sample)
  near(sample.top, padding, label)
  near(sample.left, padding, label)
  near(sample.bottom, padding, label)
  near(sample.right, Math.max(padding, sample.s), label)
  expect(sample.overflow, label).toEqual([0, 0])
  expect(sample.second, label).toBeLessThanOrEqual(1)
  if (whole || !sample.extra) expect(sample.s, label).toBe(0)
  return sample
}

async function gaps(body: Locator, size: number) {
  const results = await body.evaluate((el) => {
    const values: [string, number, number][] = []
    const parents = [
      el,
      ...el.querySelectorAll(
        '[data-testid$="-monitor"],[data-testid="dash-system"],[data-testid^="dash-grid"],[data-testid="plugin-grid"],[data-slot=list-body],.grid:has(> [data-testid^="storage-card-"]),.grid:has(> [data-testid^="metric-"]),.grid:has(> [data-testid="card-server"])'
      ),
    ]
    for (const parent of parents) {
      const children = [...parent.children].filter(
        (e) =>
          e.clientWidth > 1 &&
          e.clientHeight &&
          getComputedStyle(e).position !== "absolute"
      )
      for (const [i, child] of children.entries()) {
        if (i === 0) continue
        const a = children[i - 1].getBoundingClientRect()
        const b = child.getBoundingClientRect()
        const gap =
          Math.abs(a.top - b.top) < 1 ? b.left - a.right : b.top - a.bottom
        values.push([
          parent.getAttribute("data-testid") ?? parent.className,
          gap,
          child.getAttribute("data-testid") === "dash-system" ? 2 : 1,
        ])
      }
    }
    const pager = el.querySelector("[data-slot=pagination]")
    if (pager)
      values.push([
        "分页",
        pager.getBoundingClientRect().top -
          pager.previousElementSibling!.getBoundingClientRect().bottom,
        1,
      ])
    return values
  })
  expect(results.length).toBeGreaterThan(0)
  for (const [name, gap, factor] of results) near(gap, size * factor, name)
}

async function padding(page: Page, size: number) {
  await page.goto("/profile?section=layout")
  const option = page.getByRole("radio", { name: "自定义", exact: true })
  if (!(await option.isChecked())) await option.press("Space")
  const input = page.getByRole("spinbutton", { name: "自定义页面边距（px）" })
  await input.fill(String(size))
  await input.press("Enter")
  await expect(page.locator(shell)).toHaveCSS("padding-left", size + "px")
}

for (const [name, path, selector, breakpoint] of [
  ["角色", "/system/role", '[data-testid="role-list"]', 1024],
  ["数据权限", "/system/data-permission", '[data-testid="scope-list"]', 1024],
  ["数据字典", "/plugins/dict", '[data-testid="type-list"]', 1024],
  ["个人中心", profile, '[data-testid="profile"] > nav', 768],
  ["参数配置", settings, "aside", 768],
  ["文件管理", "/system/file", '[data-testid="file-rail"]', 768],
] as const) {
  test(`${name}两栏间距跟随页面边距`, async ({ authedPage: page }) => {
    for (const [size, expected] of [[8, 8], [24, 16]] as const) {
      await page.setViewportSize({ width: 1440, height: 900 })
      if (size !== 8) await padding(page, size)
      const body = await open(page, path)
      const left = body.locator(selector)
      await expect(left).toBeVisible()
      for (const width of [1440, breakpoint, breakpoint - 1, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.locator(shell)).toHaveCSS("padding-left", size + "px")
        const label = `${name} ${width}px，页面边距 ${size}px`
        const sample = await left.evaluate((el) => {
          const box = el.closest("[data-slot=content-scroll]")!
          const a = el.getBoundingClientRect()
          const b = el.nextElementSibling!.getBoundingClientRect()
          const frame = el.parentElement!.getBoundingClientRect()
          return {
            horizontal: b.left - a.right,
            vertical: b.top - a.bottom,
            inset: b.left - frame.left,
            width: b.width,
            available: frame.width,
            overflow: box.scrollWidth - box.clientWidth,
          }
        })
        expect(sample.overflow, label).toBeLessThanOrEqual(1)
        if (path === "/system/file" && width < breakpoint) {
          // 文件管理在 md 以下隐藏分类栏，文件区应占满整行。
          await expect(left).toBeHidden()
          near(sample.inset, 0, label)
          near(sample.width, sample.available, label)
        } else {
          await expect(left).toBeVisible()
          near(width >= breakpoint ? sample.horizontal : sample.vertical, expected, label)
        }
      }
    }
  })
}

test("审批中心两栏并排和上下叠时都使用块间距", async ({ authedPage: page }) => {
  await mock(page, "workflow/inbox/todo", { total: 0, items: [] })
  for (const [size, expected] of [[8, 8], [24, 16]] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    if (size !== 8) await padding(page, size)
    const body = await open(page, "/workflow/inbox")
    await expect(page.locator(shell)).toHaveCSS("padding-left", size + "px")
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      const gap = await body.getByTestId("wf-inbox-list").evaluate((list) => {
        const section = list.closest("section")!
        const nav = section.previousElementSibling!.getBoundingClientRect()
        return window.innerWidth >= 1024
          ? list.getBoundingClientRect().left - nav.right
          : section.getBoundingClientRect().top - nav.bottom
      })
      near(gap, expected, `审批中心 ${width}px，页面边距 ${size}px`)
    }
  }
})

for (const whole of [false, true]) {
  test(`1、2、5、7 外边距和块间距（${whole ? "整页" : "内容区"}滚动）`, async ({
    authedPage: page,
  }) => {
    test.setTimeout(150_000)
    await checkScrollbar(page)
    if (whole) {
      await page.goto("/profile?section=layout")
      await page.getByTestId("pref-scroll-mode-page").click()
      await expect(page.locator("html")).toHaveAttribute(
        "data-scroll-mode",
        "page"
      )
    }
    for (const size of [8, 24]) {
      if (size !== 8) await padding(page, size)
      for (const path of [...paged, storage]) {
        const body = await open(page, path)
        const sample = await edges(page, size, whole)
        if (path !== storage) {
          expect(sample.extra, path).toBeGreaterThan(0)
          if (!whole) expect(sample.s, path).toBeGreaterThan(0)
        }
        if ([dashboard, redis, plugin, storage].includes(path))
          await gaps(body, Math.min(size, 16))
      }
    }
  })
}

test("6 五档边距即时生效并跨刷新保存", async ({ authedPage: page }) => {
  test.setTimeout(180_000)
  await checkScrollbar(page)
  for (const size of [4, 8, 12, 16, 24]) {
    await padding(page, size)
    for (const path of [dashboard, users]) {
      const body = await open(page, path)
      for (const reload of [false, true]) {
        if (reload) {
          await page.reload()
          await expect(body.locator(ready[path]).first()).toBeVisible()
        }
        await edges(page, size)
        await gaps(body, Math.min(16, Math.max(8, size)))
      }
    }
  }
})

async function longList(page: Page, path: string) {
  await page.route(
    (url) => url.pathname === "/api/v1/sys/" + path,
    async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      const first = json.data.items[0]
      json.data.items = [
        first,
        ...Array.from({ length: 49 }, (_, i) => ({
          ...first,
          id: String(90000 + i),
          username: "sample" + i,
          name: "演示" + i,
        })),
      ]
      json.data.total = 50
      json.data.total_pages = 1
      await route.fulfill({ response, json })
    }
  )
}

async function scrollRows(el: Locator) {
  const top = await el.evaluate((e) => {
    e.scrollTop = 240
    return e.scrollTop
  })
  expect(top).toBeGreaterThan(0)
  return top
}

test("3、12、21 表格滚动、分页起点和标签页保活", async ({
  authedPage: page,
}) => {
  test.slow()
  await checkScrollbar(page)
  await longList(page, "users")
  for (const path of ["/log/login", users]) {
    const body = await open(page, path)
    const pager = body.locator(pagination)
    await expect(pager).toBeVisible()
    const origin = await pager.evaluate((e) => {
      const frame = e.previousElementSibling!
      const cell = frame.querySelector("tbody td")!
      const range = document.createRange()
      range.selectNodeContents(cell.querySelector("[role=checkbox]") ?? cell)
      const left = frame.getBoundingClientRect().left
      return [
        e.children[0].getBoundingClientRect().left - left,
        (cell.querySelector("[role=checkbox]") ?? range).getBoundingClientRect()
          .left - left,
      ]
    })
    for (const x of origin) near(x, 9, path)
    near(origin[0], origin[1], path)
    if (path !== users) continue
    const input = body.getByTestId("query-bar").locator("input").first()
    await input.fill("sample")
    const rows = body.locator(table)
    const positions = () =>
      body.evaluate((el) =>
        ["[data-testid=query-bar]", "thead", "[data-slot=pagination]"].map(
          (s) => el.querySelector(s)!.getBoundingClientRect().top
        )
      )
    const before = await positions()
    const top = await scrollRows(rows)
    expect(await positions()).toEqual(before)
    near(
      await pager.evaluate(
        (e) =>
          e.closest("[data-slot=content-scroll]")!.getBoundingClientRect()
            .bottom - e.getBoundingClientRect().bottom
      ),
      8,
      "分页下方"
    )
    await page.getByTestId("tab-/_auth/dashboard").click()
    await expect(page.getByTestId("dash-visits-chart")).toBeVisible()
    await edges(page)
    await page.getByTestId("tab-/_auth/system/user").click()
    await expect(input).toHaveValue("sample")
    await expect.poll(() => rows.evaluate((e) => e.scrollTop)).toBe(top)
    await edges(page)
  }
})

test("4 角色两栏独立滚动，窄屏改为整块滚动", async ({ authedPage: page }) => {
  await checkScrollbar(page)
  await longList(page, "roles")
  const body = await open(page, "/system/role")
  const list = body.getByTestId("role-list")
  const right = list.locator("+ div")
  near(
    (await right.boundingBox())!.x -
      (await list.boundingBox())!.x -
      (await list.boundingBox())!.width,
    8,
    "角色两栏"
  )
  const left = body.getByTestId("role-items")
  const top = await scrollRows(left)
  await scrollRows(body.getByTestId("perm-table").locator(table))
  expect(await left.evaluate((e) => e.scrollTop)).toBe(top)
  expect((await edges(page)).extra).toBe(0)
  await page.setViewportSize({ width: 390, height: 900 })
  near(
    (await right.boundingBox())!.y -
      (await list.boundingBox())!.y -
      (await list.boundingBox())!.height,
    8,
    "角色上下"
  )
  expect((await edges(page)).extra).toBeGreaterThan(0)
})

for (const size of [8, 24]) {
  test(`角色和数据权限工具条到表格的间距（边距 ${size}）`, async ({
    authedPage: page,
  }) => {
    await checkScrollbar(page)
    if (size !== 8) await padding(page, size)

    async function measure(panel: Locator, frame: Locator, label: string) {
      await expect(frame).toBeVisible()
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.locator(shell)).toHaveCSS("padding-left", size + "px")
        const bottom = await panel
          .locator(":scope > :first-child")
          .evaluate((el) => el.getBoundingClientRect().bottom)
        const gap =
          (await frame.evaluate((el) => el.getBoundingClientRect().top)) -
          bottom
        const expected = size === 8 ? 8 : 16
        expect
          .soft(
            Math.abs(gap - expected),
            `${width} 边距 ${size} ${label} 工具条实测 ${gap}，预期 ${expected}`
          )
          .toBeLessThanOrEqual(1)
      }
    }

    const role = await open(page, "/system/role")
    await measure(
      role.getByTestId("perm-matrix"),
      role.getByTestId("perm-table"),
      "功能权限"
    )
    await role.getByTestId("role-tab-scopes").click()
    const scopes = role.getByTestId("role-scopes")
    await expect(scopes.getByRole("checkbox").first()).toBeVisible()
    await measure(scopes, scopes.locator(":scope > div:last-child"), "数据范围")
    await role.getByTestId("role-tab-users").click()
    const usersTable = role.getByTestId("role-users-table")
    await expect(usersTable).toHaveAttribute("aria-busy", "false")
    await measure(role.getByTestId("role-users"), usersTable, "角色用户")

    const rules = await open(page, "/system/data-permission")
    await expect(rules.getByTestId("rule-add")).toBeEnabled()
    await measure(
      rules.getByTestId("rules-panel"),
      rules.getByTestId("rules-table"),
      "数据权限"
    )
  })
}

async function inset(
  el: Locator,
  size = 16,
  sides = ["left", "right", "top", "bottom"]
) {
  await expect(el).toBeVisible()
  for (const side of sides)
    await expect(el).toHaveCSS("padding-" + side, size + "px")
}

test("8、10 卡片内边距和同排标题分隔线", async ({ authedPage: page }) => {
  test.slow()
  await checkScrollbar(page)
  async function headings(height: number, ...ids: string[]) {
    const lines = []
    for (const id of ids) {
      const heading = page.getByTestId(id).locator(":scope > div:first-child")
      await inset(heading, 16, ["left", "right"])
      const box = (await heading.boundingBox())!
      near(box.height, height, id)
      lines.push(box.y + box.height)
    }
    near(Math.max(...lines), Math.min(...lines), "同排标题下沿")
  }
  await headings(56, "dash-todo", "dash-initiated")
  await headings(56, "dash-attention", "dash-services")
  await inset(page.getByTestId("dash-quick-start"))
  await inset(page.getByTestId("dash-sessions"), 12)
  await open(page, redis)
  await headings(48, "card-server", "card-memory", "card-clients")
  await inset(page.getByTestId("metric-memory"))
  await open(page, plugin)
  const card = page.locator(ready[plugin]).first()
  await inset(card, 16, ["top", "bottom"])
  for (const part of ["header", "content"])
    await inset(card.locator('[data-slot="card-' + part + '"]'), 16, [
      "left",
      "right",
    ])
  await open(page, storage)
  await inset(page.locator(ready[storage]).first())
  const definitions = await open(page, "/workflow/definition")
  await definitions
    .getByTestId(/^wfd-open-/)
    .first()
    .click()
  await page.getByTestId("wfd-step-basic").click()
  await inset(page.getByTestId("wfd-frame").locator(".max-w-2xl.rounded-lg"))
})

test("9 参数配置吸顶、分隔线和卡片起点", async ({ authedPage: page }) => {
  await checkScrollbar(page)
  const body = await open(page, settings)
  await edges(page)
  const sample = await body.evaluate((el) => {
    const box = el.closest("[data-slot=content-scroll]")!
    box.scrollTop = 300
    const rect = (e: Element) => e.getBoundingClientRect()
    const header = el.querySelector("[data-testid=config-topbar]")!
    const bar = rect(header)
    const sections = [...el.querySelectorAll('[data-testid^="section-"]')]
    return {
      scroll: box.scrollTop,
      offsets: [
        bar.top - rect(box).top,
        bar.left - rect(box).left,
        bar.right - rect(box).left - box.clientWidth,
      ],
      aside: rect(el.querySelector("aside")!).top - bar.bottom,
      first:
        rect(el.querySelector("section[data-testid=config-panel]")!).top +
        box.scrollTop -
        bar.bottom +
        parseFloat(getComputedStyle(header).borderBottomWidth),
      icons: sections.map(
        (e) =>
          rect(e.lastElementChild!).left - rect(e.querySelector("span")!).left
      ),
      gaps: sections
        .slice(1)
        .map(
          (e, i) => rect(e).top - rect(sections[i].lastElementChild!).bottom
        ),
    }
  })
  expect(sample.scroll).toBeGreaterThan(0)
  expect(sample.gaps.length).toBeGreaterThan(0)
  for (const distance of [...sample.offsets, ...sample.icons])
    near(distance, 0, "配置对齐")
  near(sample.aside, 8, "吸顶下方")
  near(sample.first, 9, "含顶栏分隔线")
  for (const gap of sample.gaps) near(gap, 33, "含小节分隔线")
})

test("11、16 侧栏折叠前后顶栏居中，目录箭头随展开状态旋转", async ({
  authedPage: page,
}) => {
  await checkScrollbar(page)
  const group = page.getByTestId("nav-group-系统管理")
  const arrow = group.locator("svg").last()
  if ((await group.getAttribute("aria-expanded")) === "true")
    await group.click()
  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "true")
  await expect(arrow).toHaveCSS("rotate", "90deg")
  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "false")
  await expect(arrow).toHaveCSS("rotate", "none")
  for (const collapse of [false, true]) {
    if (collapse) {
      await page.locator("[data-sidebar=trigger]").click()
      await expect(
        page.locator("[data-state=collapsed][data-collapsible=icon]")
      ).toBeVisible()
    }
    const header = page.locator("header.h-12")
    const bar = (await header.boundingBox())!
    const separator = (await header
      .locator("[data-slot=separator]")
      .first()
      .boundingBox())!
    near(bar.height, 48, "顶栏")
    near(
      (await page.locator("[data-sidebar=header]").boundingBox())!.height,
      48,
      "侧栏"
    )
    near(separator.height, 16, "竖线")
    near(separator.y + separator.height / 2, bar.y + bar.height / 2, "居中")
  }
})

async function mock(page: Page, path: string, data: unknown) {
  await page.route(
    (url) => url.pathname === "/api/v1/sys/" + path,
    (route) => route.fulfill({ json: { code: 200, msg: "ok", data } })
  )
}

const time = "2026-01-01T10:00:00+08:00"
const instance = {
  id: "581",
  title: "示例审批",
  definition_name: "演示流程",
  current_node_name: "审批",
  status: "running",
  initiator_name: "演示用户",
  created_time: time,
  handlers: [],
}

test("13 六类弹窗正文与标题对齐", async ({ authedPage: page, api }) => {
  test.setTimeout(120_000)
  await checkScrollbar(page)
  const roles = (await api.get("/api/v1/sys/roles/all")) as { id: string }[]
  async function dialog(path: string, trigger: string) {
    await page.goto(path)
    await page.getByTestId(trigger).click()
    const modal = page.locator("[data-slot=dialog-content]:visible").last()
    const title = modal.locator("[data-slot=dialog-title]")
    const first = modal
      .locator("[data-slot=dialog-header] + div > :visible")
      .first()
    await expect(first).toBeVisible()
    await modal.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished))
    })
    near(
      (await first.boundingBox())!.x,
      (await title.boundingBox())!.x,
      trigger
    )
  }
  await dialog("/workflow/definition", "wfd-create")
  await dialog("/workflow/monitor", "wf-handover")
  await dialog("/system/data-permission", "rule-link")
  await dialog("/system/role?tab=users&role=" + roles[0].id, "role-users-add")
  await dialog("/workflow/inbox", "wf-start-menu")
  await mock(page, "workflow/instances/581", {
    instance,
    tasks: [],
    records: [],
    ccs: [],
    forecast: [],
    waiting: [],
    select_nodes: [],
    send_back_targets: [],
    model: { root: { id: "start", type: "start", name: "发起", next: null } },
    form_schema: { schemaVersion: 1, fields: [] },
    form_data: {},
    files: {},
    field_perms: {},
    node_state: {},
    names: { users: {}, roles: {} },
    my_task_id: "581",
    capabilities: [{ action: "transfer", enabled: true, reason: null }],
  })
  await mock(page, "workflow/instances/581/read", null)
  await dialog("/workflow/inbox?id=581", "wf-act-transfer")
})

test("14 零待办为灰底，有待办的选中项为主色底", async ({
  authedPage: page,
}) => {
  await checkScrollbar(page)
  for (const total of [0, 1]) {
    await mock(page, "workflow/inbox/todo", {
      total,
      returned_total: 0,
      urgent_total: 0,
      items: total
        ? [
            {
              ...instance,
              instance_id: "581",
              task_id: "581",
              arrived_time: time,
            },
          ]
        : [],
    })
    const body = await open(page, dashboard)
    await expect(
      body.getByTestId(total ? "dash-todo-list" : "dash-todo-empty")
    ).toBeVisible()
    const count = body.getByTestId("dash-todo-count-all")
    await expect(count).toHaveText(String(total))
    await expect(body.getByTestId("dash-todo-tab-all")).toHaveAttribute(
      "aria-selected",
      "true"
    )
    const color = await count.evaluate(
      (el, variable) => {
        const probe = document.createElement("span")
        probe.style.backgroundColor = "var(--" + variable + ")"
        el.append(probe)
        const bg = getComputedStyle(probe).backgroundColor
        probe.remove()
        return bg
      },
      total ? "primary" : "border"
    )
    await expect(count).toHaveCSS("background-color", color)
  }
})

test("15 中英文服务状态对齐，心跳异常换行", async ({ authedPage: page }) => {
  test.slow()
  await checkScrollbar(page)
  for (const mode of ["zh-CN", "en-US", "stale"]) {
    if (mode === "en-US")
      await page.evaluate(() => localStorage.setItem("admin:language", "en-US"))
    const keys = [
      "api",
      "database",
      "redis",
      "scheduler",
      "worker",
      "worker_long",
    ]
    const services = Object.fromEntries(
      keys.map((key) => [
        key,
        mode === "stale" && key === "worker"
          ? { status: "stale", last_seen_seconds: 987654321000 }
          : { status: "ok", last_seen_seconds: null },
      ])
    )
    await mock(page, "dashboard/services", { services, sessions: null })
    const body = await open(page, dashboard)
    const rows = body.locator('li[data-testid^="dash-service-"]')
    await expect(rows).toHaveCount(keys.length)
    await expect(page.locator("html")).toHaveAttribute(
      "lang",
      mode === "zh-CN" ? /^zh/ : /^en/
    )
    if (mode === "stale")
      await page.setViewportSize({ width: 320, height: 900 })
    const points = await rows.evaluateAll((list) =>
      list.map((row) => {
        const [name, value] = row.querySelectorAll("span")
        const a = name.getBoundingClientRect(),
          b = value.getBoundingClientRect()
        return {
          x: b.left,
          distance: b.left - a.left,
          space: b.left - a.right,
          overflow: value.scrollWidth - value.clientWidth,
          lines: b.height / parseFloat(getComputedStyle(value).lineHeight),
        }
      })
    )
    for (const item of points) {
      near(item.x, points[0].x, "状态左边")
      near(item.distance, 106, "名称到状态")
      near(item.space, 10, "列间隔")
      expect(item.overflow).toBe(0)
    }
    if (mode === "stale")
      expect(points[keys.indexOf("worker")].lines).toBeGreaterThan(1.5)
  }
})

type Menu = {
  name: string
  path: string | null
  type: number
  children?: Menu[]
}
const iframe = {
  id: "581000",
  name: "RhythmExample",
  path: "/profile",
  type: 3,
  meta: { title: "内嵌示例", iframeSrc: "/favicon.svg", hideInMenu: false },
}

async function corners(el: Locator, expected: number[]) {
  await expect(el).toBeVisible()
  const radii = await el.evaluate((e) => {
    const style = getComputedStyle(e)
    return [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ]
  })
  expect(radii).toEqual(expected.map((n) => n + "px"))
}

test("17 页面卡片和表格四角跟随主题和个人偏好", async ({
  authedPage: page,
  api,
}) => {
  test.setTimeout(240_000)
  await checkScrollbar(page)
  const menus = (await api.get("/api/v1/sys/menus/sidebar")) as Menu[]
  await mock(page, "menus/sidebar", [...menus, iframe])
  const frames = [
    [dashboard, "[data-testid=dash-todo]"],
    [plugin, ready[plugin]],
    ["/workflow/definition", ready["/workflow/definition"]],
    ["/workflow/inbox", ready["/workflow/inbox"]],
    [profile, "[data-testid=profile-identity]"],
    ["/embedded/" + iframe.name, "iframe"],
    [redis, "[data-testid=metric-memory]"],
    [storage, ready[storage]],
    [settings, ready[settings] + " > .rounded-lg.border"],
    [users, ".rounded-lg.border:has(table)"],
  ]
  for (const [state, radius] of [
    [{}, 10],
    [{ themePreset: "pine" }, 16],
    [{ radius: "sharp" }, 0],
  ] as const) {
    await page.evaluate(
      (state) =>
        localStorage.setItem(
          "admin:prefs",
          JSON.stringify({ version: 0, state })
        ),
      state
    )
    for (const [path, selector] of frames) {
      const body = await open(page, path)
      await corners(body.locator(selector).first(), [
        radius,
        radius,
        radius,
        radius,
      ])
    }
  }
})

const fileItems = ["5811", "5812"].map((id) => ({
  id,
  original_name: id + ".txt",
  name: id + ".txt",
  size: 581,
  ext: "txt",
  type: "document",
  created_by: "1",
  is_public: false,
  created_time: time,
  deleted_time: time,
  purge_time: null,
}))
const shortFiles = {
  items: fileItems,
  total: 2,
  page: 1,
  size: 20,
  total_pages: 1,
}

test("18 首末行悬停和选择时底色裁切在连续边框内", async ({
  authedPage: page,
}) => {
  test.slow()
  await checkScrollbar(page)
  const { items } = shortFiles
  async function frame(el: Locator) {
    await corners(el, [10, 10, 10, 10])
    for (const edge of ["left", "right", "top", "bottom"]) {
      await expect(el).toHaveCSS("border-" + edge + "-style", "solid")
      await expect(el).toHaveCSS("border-" + edge + "-width", "1px")
    }
  }
  for (const recycle of [false, true]) {
    await mock(page, recycle ? "files/recycle" : "files", shortFiles)
    const body = await open(
      page,
      "/system/file?" + (recycle ? "scope=recycle" : "view=list")
    )
    const list = body.getByTestId(recycle ? "recycle-list" : "file-list")
    const rows = list.locator("li")
    await expect(rows).toHaveCount(2)
    for (const row of [rows.first(), rows.last()]) {
      await row.hover()
      const check = row.getByRole("checkbox")
      await check.click()
      await expect(check).toBeChecked()
      await expect(list).toHaveCSS("overflow", "hidden")
      await frame(list)
    }
  }
  await mock(page, "users/me/preferences/dashboard.layout", {
    value: { v: 1, cards: [{ id: "notices", visible: true, width: "full" }] },
  })
  const articles = items.map(({ id }) => ({
    id,
    title: "公告" + id,
    read: true,
    level: 0,
    created_time: time,
    attachment_count: 0,
  }))
  await mock(page, "notices/feed", { ...shortFiles, items: articles })
  for (const article of articles) {
    await mock(page, "notices/feed/" + article.id, {
      ...article,
      content: "演示内容",
    })
  }
  const body = await open(page, dashboard)
  const notices = body.getByTestId("dash-notices")
  const ul = notices.locator("ul")
  const buttons = ul.getByRole("button")
  await expect(buttons).toHaveCount(2)
  for (const button of [buttons.first(), buttons.last()]) {
    await button.hover()
    await button.focus()
    await expect(ul).toHaveCSS("overflow", "hidden")
    await corners(ul, [0, 0, 10, 10])
    await frame(notices)
    // 公告单击打开详情，没有持久选中态。
    await button.click()
    await expect(page.getByTestId("notice-reader-title")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("notice-reader")).toBeHidden()
  }
  const list = await open(page, users)
  const outer = list.locator(".rounded-lg.border:has(thead)")
  await frame(outer)
  for (const axis of ["x", "y"])
    await expect(outer).toHaveCSS("overflow-" + axis, /auto|hidden|clip/)
  near(
    (await list.locator("thead").boundingBox())!.y,
    (await outer.boundingBox())!.y + 1,
    "表头上沿"
  )
})

test("19 窄屏逐一检查菜单、个人中心、消息中心和沙箱", async ({
  authedPage: page,
  api,
}) => {
  test.setTimeout(300_000)
  await checkScrollbar(page)
  const menus = (await api.get("/api/v1/sys/menus/sidebar")) as Menu[]
  await mock(page, "menus/sidebar", [...menus, iframe])
  await mock(page, "configs/dev-sandbox-gate", [
    { key: "DEV_CONFIG_STATUS", value: "1" },
    { key: "DEV_SANDBOX_ENABLED", value: "true" },
  ])
  const paths = new Set([
    profile,
    "/notification",
    "/sandbox/components",
    "/sandbox/query",
    "/sandbox/table",
    "/open/log",
  ])
  function visit(node: Menu) {
    const deadLink =
      /^E2EDead[A-Z0-9]{6}$/.test(node.name) &&
      node.path === "/definitely-not-a-route/" + node.name.toLowerCase()
    if (node.type === 1 && node.path && !deadLink) paths.add(node.path)
    if (node.type === 3) paths.add("/embedded/" + node.name)
    node.children?.forEach(visit)
  }
  // 与 menu-dead-link 并行时，侧栏响应可能含有它尚未清理的临时死链。
  const temporary = {
    name: "E2EDeadABC123",
    type: 1,
    path: "/definitely-not-a-route/e2edeadabc123",
  }
  ;[...menus, iframe, temporary].forEach(visit)
  expect(paths.has(temporary.path)).toBe(false)
  expect(paths.has("/embedded/" + iframe.name)).toBe(true)
  for (const path of [...paged, users, storage, "/system/role"])
    expect(paths.has(path), path).toBe(true)
  await page.setViewportSize({ width: 390, height: 900 })
  for (const path of paths) {
    await test.step(path, async () => {
      const body = await open(page, path)
      await expect(page).toHaveURL((url) => url.pathname === path)
      if (path === "/sandbox/components")
        await expect(body.getByTestId("sandbox-stage")).toBeVisible()
      await expect(
        body.locator(".animate-pulse, [aria-busy=true]").first()
      ).toBeHidden()
      await edges(page)
      for (const scroller of await body.locator(table).all()) {
        const result = await scroller.evaluate((e) => ({
          overflow: e.scrollWidth - e.clientWidth,
          mode: getComputedStyle(e).overflowX,
        }))
        if (result.overflow > 0) expect(result.mode).toMatch(/auto|scroll/)
      }
    })
  }
})

for (const preview of [true, false]) {
  test(`17 ${preview ? "确认预览" : "默认布局"}加载占位跟随卡片圆角`, async ({
    authedPage: page,
  }) => {
    await checkScrollbar(page)
    test.slow()
    const url = preview
      ? "/mcp/confirm?token=example581"
      : "/dashboard?manage=edit"
    const endpoint = preview
      ? "/mcp/confirm/example581"
      : "/sys/dashboard/draft"
    const data = preview
      ? { tool: "demo", preview: "演示预览", channel: null, expires_in: 300 }
      : {
          revision: 0,
          version: 0,
          layout: null,
          published_by: null,
          published_time: null,
        }
    for (const [state, radius] of [
      [{}, 10],
      [{ themePreset: "pine" }, 16],
      [{ radius: "sharp" }, 0],
    ] as const) {
      await page.evaluate(
        (state) =>
          localStorage.setItem(
            "admin:prefs",
            JSON.stringify({ version: 0, state })
          ),
        state
      )
      const expected = [radius, radius, radius, radius]
      // 仅挂起当前读取，避免网络快时越过骨架。确认操作和布局写入都不触发。
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(
        "**/api/v1" + endpoint,
        async (route) => {
          await gate
          await route.fulfill({ json: { code: 200, msg: "ok", data } })
        },
        { times: 1 }
      )
      try {
        await page.goto(url)
        if (!preview)
          await expect(page.getByTestId("dash-management")).toBeVisible()
        await corners(page.locator(content + " [data-slot=skeleton]"), expected)
      } finally {
        release()
      }
      const loaded = preview
        ? page.getByTestId("ai-confirm-preview").locator("..")
        : page.getByTestId("dash-draft-grid").getByTestId("dash-todo")
      await corners(loaded, expected)
    }
  })
}

for (const whole of [true, false]) {
  test(`7 短页实际内容撑满视区（${whole ? "整页" : "内容区"}滚动）`, async ({
    authedPage: page,
    api,
  }) => {
    test.setTimeout(120_000)
    await checkScrollbar(page)
    const menus = (await api.get("/api/v1/sys/menus/sidebar")) as Menu[]
    await mock(page, "menus/sidebar", [...menus, iframe])
    await mock(page, "files", shortFiles)
    await mock(page, "files/recycle", shortFiles)
    if (whole) {
      await page.goto("/profile?section=layout")
      await page.getByTestId("pref-scroll-mode-page").click()
      await expect(page.locator("html")).toHaveAttribute(
        "data-scroll-mode",
        "page"
      )
    }
    for (const size of [8, 24]) {
      if (size !== 8) await padding(page, size)
      for (const [path, target] of [
        ["/embedded/" + iframe.name, "embedded-frame"],
        ["/system/file?view=list", "file-list"],
        ["/system/file?scope=recycle", "recycle-list"],
      ]) {
        const body = await open(page, path)
        const loaded = body.getByTestId(target)
        await expect(loaded).toBeVisible()
        const embedded = target === "embedded-frame"
        if (!embedded) await expect(loaded.locator("li")).toHaveCount(2)
        const last = embedded ? loaded : body.locator(pagination)
        await expect(last).toBeVisible()
        const sample = await last.evaluate((el) => {
          const box = el.closest<HTMLElement>('[data-slot="content-scroll"]')!
          const root = document.documentElement
          return {
            bottom: root.clientHeight - el.getBoundingClientRect().bottom,
            extra: [box, root].map((e) => e.scrollHeight - e.clientHeight),
          }
        })
        expect(sample.extra, path).toEqual([0, 0])
        expect
          .soft(Math.abs(sample.bottom - size), path + JSON.stringify(sample))
          .toBeLessThanOrEqual(1)
      }
    }
  })
}

// 页面没有横向滚动不代表文字完整可见，祖先的 overflow-clip 也可能把它截断。
async function checkScopeName(title: Locator, name: string) {
  await expect(title).toHaveText(name)
  const { lines, visibleChars } = await title.evaluate((el) => {
    const bounds = el
      .closest('[data-testid="scope-detail"]')!
      .getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(el)
    const rects = [...range.getClientRects()].map((line) => ({
      left: line.left - bounds.left,
      right: bounds.right - line.right,
      top: line.top - bounds.top,
      bottom: bounds.bottom - line.bottom,
    }))
    // 逐个检查字符中心仍命中标题，避免只检查容器宽度而漏掉截断或遮挡。
    let visibleChars = 0
    const text = el.firstChild!
    for (let i = 0; i < text.textContent!.length; i++) {
      range.setStart(text, i)
      range.setEnd(text, i + 1)
      const { x, y, width, height } = range.getBoundingClientRect()
      if (el.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
        visibleChars++
    }
    return { lines: rects, visibleChars }
  })
  expect.soft(visibleChars).toBe(name.length)
  expect(lines.length).toBeGreaterThan(0)
  for (const line of lines) {
    expect
      .soft(Math.min(...Object.values(line)), JSON.stringify(line))
      .toBeGreaterThanOrEqual(0)
  }
}

async function checkDataPermission(page: Page, name: string, whole: boolean) {
  // 左栏自身最多 40svh。用多条规则让窄屏内容列也真正滚动。
  const rules = Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 1),
    name: "演示规则 " + (i + 1),
    model: "__ALL__",
    column: "__dept_id__",
    expression: 0,
    value: "1",
    operator: 0,
  }))
  await mock(page, "data-scopes", {
    items: [{ id: "581", name, status: 1, created_time: time }],
    total: 1,
    page: 1,
    size: 30,
    total_pages: 1,
  })
  await mock(page, "data-scopes/581/rules", rules)
  const body = await open(page, "/system/data-permission")
  await expect(body.getByTestId("rule-row-12")).toBeVisible()
  await expect(body.getByTestId("rule-add")).toBeEnabled()
  const grid = body.getByTestId("rules-table").locator(table)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    if (width === 390 && !whole) {
      // 视口收窄后，等 ResizeObserver 按本页实际滚动条宽度补偿右侧。
      const box = page.locator(shell)
      const s = await box.evaluate(
        (el) => (el as HTMLElement).offsetWidth - el.clientWidth
      )
      expect(s).toBeGreaterThan(0)
      await expect(box).toHaveCSS("padding-right", Math.max(0, 8 - s) + "px")
    }
    const sample = await edges(page, 8, whole)
    await checkScopeName(body.getByTestId("scope-detail-name"), name)
    if (width === 390) {
      expect(sample.extra).toBeGreaterThan(0)
      expect(
        await grid.evaluate((el) => {
          el.scrollLeft = 100
          return el.scrollLeft
        })
      ).toBeGreaterThan(0)
    } else {
      expect(sample.extra).toBe(0)
      const left = (await body.getByTestId("scope-list").boundingBox())!
      const right = (await body.getByTestId("scope-detail").boundingBox())!
      near(right.x - left.x - left.width, 8, "数据权限两栏")
    }
    await body.getByTestId("add-scope").click()
    await expect(page.getByTestId("ds-name")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("ds-name")).toBeHidden()
    await body.getByTestId("rule-add").click()
    await expect(page.getByTestId("dr-name")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("dr-name")).toBeHidden()
  }
}

for (const whole of [false, true]) {
  for (const name of ["演示范围", "A".repeat(64)]) {
    test(`19 数据权限${name.length}字名称完整，规则表独立滚动（${whole ? "整页" : "内容区"}滚动）`, async ({
      authedPage: page,
    }) => {
      test.slow()
      await checkScrollbar(page)
      if (whole) {
        await page.goto("/profile?section=layout")
        await page.getByTestId("pref-scroll-mode-page").click()
        await expect(page.locator("html")).toHaveAttribute(
          "data-scroll-mode",
          "page"
        )
      }
      await checkDataPermission(page, name, whole)
    })
  }
}
