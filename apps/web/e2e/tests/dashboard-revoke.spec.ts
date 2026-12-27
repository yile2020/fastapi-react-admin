import { API_BASE, expect, loginSession, test as base } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

// 独立角色 + 普通账号。只改本用例的授权，不动共享发布版或种子角色。
type Account = {
  login: string
  hook: string
  edit: string
  publish: string
  workflow: string[]
  grant: (...ids: string[]) => Promise<unknown>
  signIn: (staff?: boolean) => Promise<string>
}

const test = base.extend<{ account: Account }>({
  account: async ({ page, api }, use) => {
    type Menu = { id: string; perms: string | null; path: string | null; children?: Menu[] }
    const flat: Menu[] = []
    const walk = (nodes: Menu[]) => nodes.forEach((n) => { flat.push(n); walk(n.children ?? []) })
    walk(await api.get("/api/v1/sys/menus") as Menu[])
    const dashboard = flat.find((n) => n.path === "/dashboard")!.id
    const login = flat.find((n) => n.perms === "log:login:list")!.id
    const hook = flat.find((n) => n.perms === "open:webhook:list")!.id
    const edit = flat.find((n) => n.perms === "sys:dashboard:edit")!.id
    const publish = flat.find((n) => n.perms === "sys:dashboard:publish")!.id
    const workflow = ["/workflow", "/workflow/inbox"].map((path) => flat.find((n) => n.path === path)!.id)
    const name = uniqueCode("DASH")
    await api.post("/api/v1/sys/roles", { code: name, name, status: 1, is_filter_scopes: true })
    const roles = await api.get("/api/v1/sys/roles/all") as { id: string; name: string }[]
    const role = roles.find((r) => r.name === name)!.id
    const grant = (...ids: string[]) => api.put(`/api/v1/sys/roles/${role}/menus`, { menus: [dashboard, ...ids] })
    let userId: string | undefined
    try {
      const depts = await api.get("/api/v1/sys/depts") as { id: string }[]
      const username = name.toLowerCase()
      const password = "Dash!123456"
      const user = await api.post("/api/v1/sys/users", {
        username, password, nickname: username, email: `${username}@e2e.example.com`,
        dept_id: depts[0]!.id, roles: [role],
      }) as { id: string }
      userId = user.id
      const signIn = async (staff = false) => {
        if (staff) await api.put(`/api/v1/sys/users/${user.id}/permissions?type=staff`)
        const session = await loginSession(username, password)
        await page.context().addCookies(session.cookies)
        return session.token
      }
      await use({ login, hook, edit, publish, workflow, grant, signIn })
    } finally {
      if (userId) await api.del(`/api/v1/sys/users/${userId}`)
      await api.del("/api/v1/sys/roles", { pks: [role] })
    }
  },
})

test.describe("工作台撤权", () => {
  for (const personal of [false, true]) {
    test(`${personal ? "个人布局" : "跟随默认"} · 同会话重开、重载与复权`, async ({ page, account }) => {
      test.slow()
      const { login, hook, grant, signIn } = account
      await grant(login)
      const token = await signIn()
      if (personal) {
        const res = await page.request.put(`${API_BASE}/api/v1/sys/users/me/preferences/dashboard.layout`, {
          headers: { Authorization: `Bearer ${token}` },
          data: { value: { v: 1, cards: [
            { id: "visits", visible: true, width: "half" },
            { id: "attention", visible: true, width: "half" },
          ] } },
        })
        expect(res.ok()).toBeTruthy()
      }
      const dash = page.locator('[data-tab="/_auth/dashboard"]')
      const chart = dash.getByTestId("dash-visits-chart")
      const refresh = async () => {
        const response = page.waitForResponse((r) => r.url().endsWith("/sys/dashboard/default"))
        await dash.getByTestId("dash-refresh").click()
        await response
      }
      await page.goto("/dashboard")
      await expect(chart).toBeVisible()
      if (personal) {
        await dash.getByTestId("dash-edit").click()
        await dash.getByTestId("dash-editor-visible-notices").click()
        await dash.getByTestId("dash-editor-save").click()
        await expect(dash.getByTestId("dash-editor")).toBeHidden()
      }
      const restricted: string[] = []
      const writes: string[] = []
      page.on("request", (r) => {
        if (r.method() !== "GET" && /dashboard\.layout|dashboard\/personal/.test(r.url())) writes.push(r.url())
      })
      page.on("request", (r) => {
        if (/\/sys\/dashboard\/(attention|visits|services)/.test(r.url())) restricted.push(r.url())
      })
      for (const action of ["reopen", "tab", "refresh", "reload"]) {
        await grant()
        restricted.length = 0
        if (action === "reopen") {
          await page.getByTestId("notification-bell").click()
          await page.getByTestId("notification-view-all").click()
          await expect(page).toHaveURL(/\/notification$/)
          await page.getByTestId("close-/_auth/dashboard").click()
          await page.getByTestId("nav-/dashboard").click()
        } else if (action === "tab") await page.getByTestId("tab-reload").click()
        else if (action === "refresh") await refresh()
        else await page.reload()
        await expect(dash.getByTestId("dash-unread")).toBeVisible()
        await expect(dash.getByTestId("dash-system"), action).toHaveCount(0)
        await dash.getByTestId("dash-edit").click()
        for (const id of ["visits", "attention"]) {
          await expect(dash.getByTestId(`dash-editor-visible-${id}`)).toHaveCount(0)
        }
        await dash.getByTestId("dash-editor-cancel").click()
        expect(restricted, action).toEqual([])
        await grant(login)
        await refresh()
        await expect(chart).toBeVisible()
        await expect(dash.getByTestId("dash-card-notices")).toHaveCount(personal ? 1 : 0)
      }

      // 拖住先前已获授权的响应，再撤权重载。迟到的成功结果不能回填缓存。
      let release!: () => void
      let loaded!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      const received = new Promise<void>((resolve) => (loaded = resolve))
      await page.route("**/sys/dashboard/visits?*", async (route) => {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        loaded()
        await held
        await route.fulfill({ response })
      }, { times: 1 })
      await refresh()
      await received
      await grant()
      const checked = page.waitForResponse((r) => r.url().endsWith("/auth/codes"))
      await page.getByTestId("tab-reload").click()
      await checked
      await expect(dash.getByTestId("dash-unread")).toBeVisible()
      const stale = page.waitForResponse((r) => r.url().includes("/dashboard/visits"))
      release()
      await stale
      await expect(dash.getByTestId("dash-system")).toHaveCount(0)

      // 只控制时序。复核成功后、真正取数前撤销日志权限，后端真实返回 403。
      await grant(login)
      await page.route("**/sys/dashboard/visits?*", async (route) => {
        await grant()
        await route.continue()
      }, { times: 1 })
      const forbidden = page.waitForResponse((r) => r.status() === 403 && r.url().includes("/dashboard/visits"))
      await refresh()
      await forbidden
      await expect(dash.getByTestId("dash-unread")).toBeVisible()
      await expect(dash.getByTestId("dash-system")).toHaveCount(0)

      // 另一来源仍有权限时，应保留「需要你留意」。
      await grant(login, hook)
      await page.route("**/sys/dashboard/visits?*", async (route) => {
        await grant(hook)
        await route.continue()
      }, { times: 1 })
      const denied = page.waitForResponse((r) => r.status() === 403 && r.url().includes("/dashboard/visits"))
      await refresh()
      await denied
      await expect(dash.getByTestId("dash-card-visits")).toHaveCount(0)
      await expect(dash.getByTestId("dash-attention")).toBeVisible()
      await dash.getByTestId("dash-edit").click()
      await expect(dash.getByTestId("dash-editor-visible-visits")).toHaveCount(0)
      await expect(dash.getByTestId("dash-editor-visible-attention")).toBeVisible()
      await dash.getByTestId("dash-editor-cancel").click()
      await refresh()
      await expect(dash.getByTestId("dash-attention")).toBeVisible()
      await expect(dash.getByTestId("dash-card-visits")).toHaveCount(0)

      await grant(login)
      await refresh()
      await expect(chart).toBeVisible()
      restricted.length = 0
      await page.route("**/auth/codes", (route) => route.abort())
      await dash.getByTestId("dash-refresh").click()
      await expect(dash.getByTestId("dash-context-error")).toBeVisible()
      await expect(dash.getByTestId("dash-system")).toHaveCount(0)
      expect(restricted).toEqual([])
      await page.unroute("**/auth/codes")
      await dash.getByTestId("dash-refresh").click()
      await expect(chart).toBeVisible()
      expect(writes).toEqual([])

      if (personal) {
        await grant(hook)
        await refresh()
        await expect(dash.getByTestId("dash-attention")).toBeVisible()
        await expect(chart).toHaveCount(0)
        await dash.getByTestId("dash-edit").click()
        await expect(dash.getByTestId("dash-editor-visible-visits")).toHaveCount(0)
        await dash.getByTestId("dash-editor-width-attention-full").click()
        await dash.getByTestId("dash-editor-save").click()
        await expect(dash.getByTestId("dash-editor")).toBeHidden()
        await expect(dash.getByTestId("dash-card-visits")).toHaveCount(0)
        await grant(login)
        await refresh()
        await expect(chart).toBeVisible()
        const cards = dash.getByTestId("dash-grid-system").locator(":scope > div")
        await expect(cards.first()).toHaveAttribute("data-testid", "dash-card-visits")
        await expect(cards.first()).toHaveAttribute("data-width", "half")
        await expect(cards.nth(1)).toHaveAttribute("data-testid", "dash-card-attention")
        await expect(cards.nth(1)).toHaveAttribute("data-width", "full")
      }
    })
  }
})

test("管理草稿 · 页签复核保留编辑和原修订，确认失权和取消后清理", async ({ page, account }) => {
  test.slow()
  const { edit, login, grant, signIn } = account
  await grant(edit)
  await signIn(true)
  // 角色和授权走真实接口。只模拟共享草稿，避免修改其他用例的全局状态。
  let revision = 4
  await page.route("**/sys/dashboard/draft", (route) => {
    if (route.request().method() === "PUT") {
      return route.fulfill({ status: 409, json: { code: 409, msg: "草稿已更新，请重新读取", data: null } })
    }
    const layout = { v: 1, cards: [
      { id: "notices", visible: true, width: "full" },
      { id: "visits", visible: true, width: revision === 4 ? "half" : "third" },
    ] }
    return route.fulfill({ json: { code: 200, msg: "ok", data: { revision, version: 1, layout } } })
  })
  const dash = page.locator('[data-tab="/_auth/dashboard"]')
  const notices = dash.getByTestId("dash-draft-grid").getByTestId("dash-card-notices")
  const save = dash.getByTestId("dash-editor-save")
  const hideNotices = async () => {
    await expect(notices).toBeVisible()
    await dash.getByTestId("dash-editor-visible-notices").click()
    await expect(notices).toHaveCount(0)
    await expect(save).toBeEnabled()
  }
  const leave = async () => {
    await page.getByTestId("notification-bell").click()
    await page.getByTestId("notification-view-all").click()
    await expect(page).toHaveURL(/\/notification$/)
  }
  const back = () => page.getByTestId("tab-/_auth/dashboard").click()
  await page.goto("/dashboard")
  await dash.getByTestId("dash-manage").click()
  await hideNotices()
  await leave()
  // 网络临时失败应隐藏内容，重试通过后仍能继续编辑。
  await page.route("**/auth/codes", (route) => route.abort(), { times: 1 })
  await back()
  await expect(dash.getByTestId("dash-context-error")).toBeVisible()
  await expect(dash.getByTestId("dash-management")).toHaveCount(0)
  await dash.getByTestId("dash-refresh").click()
  await expect(save).toBeEnabled()
  await expect(notices).toHaveCount(0)
  await leave()
  // 外部改稿和新增授权同时发生。新可见的访问卡仍应取编辑起点的半宽。
  await grant(edit, login)
  revision++
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/auth/codes", async (route) => {
    await held
    await route.continue()
  }, { times: 1 })
  const checking = page.waitForRequest((r) => r.url().endsWith("/auth/codes"))
  await back()
  await checking
  await expect(dash.getByTestId("dash-management")).toBeHidden()
  await expect(dash.getByTestId("dash-draft-grid")).toBeHidden()
  release()
  await expect(save).toBeEnabled()
  await expect(notices).toHaveCount(0)
  await expect(dash.getByTestId("dash-card-visits")).toHaveAttribute("data-width", "half")
  await expect(dash.getByTestId("dash-publish")).toHaveCount(0)
  await dash.getByTestId("dash-editor-width-unread-full").click()
  const conflict = page.waitForResponse((r) => r.url().endsWith("/dashboard/draft") && r.status() === 409)
  await save.click()
  expect((await conflict).request().postDataJSON().revision).toBe(4)
  await expect(dash.getByTestId("dash-draft-error")).toContainText("草稿已更新")
  await dash.getByTestId("dash-editor-cancel").click()
  await dash.getByTestId("dash-manage").click()
  await hideNotices()
  await leave()
  await grant()
  await back()
  await expect(dash.getByTestId("dash-unread")).toBeVisible()
  await expect(dash.getByTestId("dash-management")).toHaveCount(0)
  await expect(dash.getByTestId("dash-manage")).toHaveCount(0)
  await leave()
  await grant(edit)
  await back()
  await expect(notices).toBeVisible()
  await expect(save).toBeDisabled()

  // 权限码复核成功，受保护的草稿请求仍可能被拒绝。
  await hideNotices()
  await leave()
  await page.route("**/sys/dashboard/draft", (route) =>
    route.fulfill({ status: 403, json: { code: 403, msg: "禁止访问", data: null } }), { times: 1 })
  await back()
  await expect(dash.getByTestId("dash-draft-error")).toBeVisible()
  await expect(dash.getByTestId("dash-draft-grid")).toHaveCount(0)
  await expect(save).toHaveCount(0)
  await leave()
  await back()
  await expect(notices).toBeVisible()
  await expect(save).toBeDisabled()
})

test("管理草稿 · 新增卡片授权补齐原顺序和属性，撤销后与重进一致", async ({ page, account }) => {
  test.slow()
  const { edit, publish, workflow, login, grant, signIn } = account
  await grant(edit, publish, ...workflow)
  await signIn(true)
  const layout = { v: 1, cards: [
    { id: "notices", visible: true, width: "full" },
    { id: "visits", visible: true, width: "half" },
    { id: "attention", visible: false, width: "third" },
  ] }
  const writes: string[] = []
  await page.route("**/sys/dashboard/draft", (route) => {
    if (route.request().method() !== "GET") writes.push(route.request().method())
    return route.fulfill({ json: { code: 200, msg: "ok", data: { revision: 1, version: 1, layout } } })
  })
  const dash = page.locator('[data-tab="/_auth/dashboard"]')
  const rows = dash.getByTestId(/^dash-editor-row-/)
  const toggle = dash.getByTestId("dash-editor-visible-notices")
  const save = dash.getByTestId("dash-editor-save")
  const preview = dash.getByTestId("dash-preview")
  const publishButton = dash.getByTestId("dash-publish")
  const roundTrip = async (...ids: string[]) => {
    await page.getByTestId("notification-bell").click()
    await page.getByTestId("notification-view-all").click()
    await expect(page).toHaveURL(/\/notification$/)
    await grant(edit, publish, ...workflow, ...ids)
    await page.getByTestId("tab-/_auth/dashboard").click()
    await expect(toggle).toBeVisible()
  }
  const checkGrid = async () => {
    await expect(dash.getByTestId("dash-card-visits")).toHaveAttribute("data-width", "half")
    await expect(dash.getByTestId("dash-card-attention")).toHaveCount(0)
  }
  const unchanged = async () => {
    await expect(save).toBeDisabled()
    await expect(preview).toBeEnabled()
    await expect(publishButton).toBeEnabled()
  }

  await page.goto("/dashboard")
  await dash.getByTestId("dash-manage").click()
  await expect(rows).toHaveCount(6)
  await toggle.click()
  for (let i = 0; i < 2; i++) {
    await roundTrip(login)
    await expect(rows).toHaveCount(8)
    const system = dash.getByTestId("dash-editor-list-system").getByRole("listitem")
    await expect(system.first()).toHaveAttribute("data-testid", "dash-editor-row-visits")
    await expect(system.nth(1)).toHaveAttribute("data-testid", "dash-editor-row-attention")
    await expect(dash.getByTestId("dash-editor-width-attention-third")).toHaveAttribute("aria-checked", "true")
    await checkGrid()
    await expect(dash.getByTestId("dash-card-notices")).toHaveCount(0)
    await expect(save).toBeEnabled()
    await expect(preview).toBeDisabled()
    await expect(publishButton).toBeDisabled()
  }
  await roundTrip()
  await expect(rows).toHaveCount(6)
  await expect(dash.getByTestId("dash-editor-list-system")).toHaveCount(0)
  await expect(dash.getByTestId("dash-card-visits")).toHaveCount(0)
  await roundTrip(login)
  await toggle.click()
  await unchanged()
  await preview.click()
  await expect(dash.getByTestId("dash-editor")).toHaveCount(0)
  await checkGrid()
  await dash.getByRole("button", { name: "编辑草稿" }).click()
  await expect(rows).toHaveCount(8)
  await unchanged()
  expect(writes).toEqual([])
})

test("管理草稿 · 隐藏页签收到真实 403 会清理旧编辑，迟到的写入拒绝不误清新编辑", async ({ page, account }) => {
  test.slow()
  const { edit, grant, signIn } = account
  await grant(edit)
  await signIn(true)
  const dash = page.locator('[data-tab="/_auth/dashboard"]')
  const toggle = dash.getByTestId("dash-editor-visible-notices")
  const save = dash.getByTestId("dash-editor-save")
  const leave = async () => {
    await page.getByTestId("notification-bell").click()
    await page.getByTestId("notification-view-all").click()
    await expect(page).toHaveURL(/\/notification$/)
  }
  const back = () => page.getByTestId("tab-/_auth/dashboard").click()
  const draft = "**/sys/dashboard/draft"
  let revision = 8
  // 仅模拟保存的版本和写入，避免污染共享库。下面拦住的 GET 在撤权后直接放行到后端。
  await page.route(draft, (route) => {
    if (route.request().method() === "PUT") {
      return route.fulfill({ status: 409, json: { code: 409, msg: "草稿已更新", data: null } })
    }
    const layout = { v: 1, cards: [{ id: "notices", visible: true, width: revision === 8 ? "full" : "half" }] }
    return route.fulfill({ json: { code: 200, msg: "ok", data: { revision, version: 1, layout } } })
  })
  await page.goto("/dashboard")
  await dash.getByTestId("dash-manage").click()
  await toggle.click()
  await expect(save).toBeEnabled()
  await leave()
  // 临时网络错误应隐藏内容，恢复后仍保留本轮编辑。
  await page.route(draft, (route) => route.abort(), { times: 1 })
  await back()
  await expect(dash.getByTestId("dash-draft-error")).toBeVisible()
  await expect(dash.getByTestId("dash-draft-grid")).toHaveCount(0)
  await leave()
  await back()
  await expect(save).toBeEnabled()
  await expect(dash.getByTestId("dash-card-notices")).toHaveCount(0)
  await leave()
  let releaseRead!: () => void
  const heldRead = new Promise<void>((resolve) => (releaseRead = resolve))
  await page.route(draft, async (route) => {
    await heldRead
    await route.continue()
  }, { times: 1 })
  const reading = page.waitForRequest(draft)
  await back()
  await reading
  await leave()
  await grant()
  const forbidden = page.waitForResponse(draft)
  releaseRead()
  expect((await forbidden).status()).toBe(403)
  revision++
  await grant(edit)
  await back()
  await expect(dash.getByTestId("dash-card-notices")).toHaveAttribute("data-width", "half")
  await expect(save).toBeDisabled()

  // 保存时切走，第一次保存的 403 要到下一轮编辑开始后才返回。
  await toggle.click()
  let releaseWrite!: () => void
  const heldWrite = new Promise<void>((resolve) => (releaseWrite = resolve))
  await page.route(draft, async (route) => {
    await heldWrite
    await route.fulfill({ status: 403, json: { code: 403, msg: "禁止访问", data: null } })
  }, { times: 1 })
  const writing = page.waitForRequest(draft)
  await save.click()
  expect((await writing).postDataJSON().revision).toBe(9)
  await leave()
  await back()
  await dash.getByTestId("dash-editor-cancel").click()
  await dash.getByTestId("dash-manage").click()
  await dash.getByTestId("dash-editor-width-notices-third").click()
  const late = page.waitForResponse(draft)
  releaseWrite()
  expect((await late).status()).toBe(403)
  await leave()
  await back()
  await expect(dash.getByTestId("dash-card-notices")).toHaveAttribute("data-width", "third")
  await expect(save).toBeEnabled()
})

for (const { scenario, denied, undo } of [
  { scenario: "拒绝前继续修改", denied: true, undo: false },
  { scenario: "拒绝前改宽再改回", denied: true, undo: true },
  { scenario: "成功前继续修改", denied: false, undo: false },
]) {
  test(`管理草稿 · 同轮保存等待期间${scenario}`, async ({ page, account }) => {
    test.slow()
    const { edit, workflow, grant, signIn } = account
    await grant(edit, ...workflow)
    await signIn(true)
    const dash = page.locator('[data-tab="/_auth/dashboard"]')
    const save = dash.getByTestId("dash-editor-save")
    const leave = async () => {
      await page.getByTestId("notification-bell").click()
      await page.getByTestId("notification-view-all").click()
      await expect(page).toHaveURL(/\/notification$/)
    }
    const back = () => page.getByTestId("tab-/_auth/dashboard").click()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    // 角色授权走真实接口，草稿和写入结果在浏览器内隔离，避免改动共享库。
    const draft = "**/sys/dashboard/draft"
    const layout = { v: 1, cards: [
      { id: "notices", visible: true, width: "full" },
      { id: "todo", visible: true, width: "half" },
    ] }
    let server = { revision: 8, version: 1, layout }
    let first = true
    await page.route(draft, async (route) => {
      if (route.request().method() === "PUT") {
        if (first) {
          first = false
          await held
          if (denied) return route.fulfill({ status: 403, json: { code: 403, msg: "禁止访问", data: null } })
        }
        const body = route.request().postDataJSON()
        if (body.revision !== server.revision) return route.fulfill({ status: 409, json: { code: 409, msg: "冲突" } })
        server = { ...server, revision: server.revision + 1, layout: body.layout }
      }
      return route.fulfill({ json: { code: 200, msg: "ok", data: server } })
    })
    await page.goto("/dashboard")
    await dash.getByTestId("dash-manage").click()
    await dash.getByTestId("dash-editor-visible-notices").click()
    const writing = page.waitForRequest(draft)
    await save.click()
    expect((await writing).postDataJSON().revision).toBe(8)
    await leave()
    await back()
    await dash.getByTestId("dash-editor-width-todo-full").click()
    if (undo) await dash.getByTestId("dash-editor-width-todo-half").click()
    await leave()
    if (denied) await grant(...workflow)
    const pending = page.waitForResponse(draft)
    release()
    const result = await pending
    expect(result.status()).toBe(denied ? 403 : 200)
    await result.finished()
    if (denied) {
      server = { ...server, revision: 9, layout: { v: 1, cards: [{ id: "notices", visible: true, width: "third" }] } }
      await grant(edit, ...workflow)
    }
    await back()
    await expect(dash.getByTestId("dash-editor")).toBeVisible()
    if (denied) {
      await expect(dash.getByTestId("dash-card-notices")).toHaveAttribute("data-width", "third")
      await expect(save).toBeDisabled()
      await dash.getByTestId("dash-editor-width-todo-full").click()
    } else {
      await expect(dash.getByTestId("dash-card-notices")).toHaveCount(0)
      await expect(dash.getByTestId("dash-card-todo")).toHaveAttribute("data-width", "full")
      await expect(save).toBeEnabled()
    }
    const next = page.waitForResponse(draft)
    await save.click()
    const response = await next
    expect(response.request().postDataJSON().revision).toBe(9)
    expect(response.status()).toBe(200)
    await expect(save).toBeDisabled()
  })
}

for (const scenario of ["切回后修改", "入库前切回修改", "取消重开", "重开读到更新修订", "停留消息页", "正常退出"] as const) {
  test(`管理草稿 · 发布响应晚到 · ${scenario}`, async ({ page, account }) => {
    test.slow()
    const { edit, publish, workflow, grant, signIn } = account
    await grant(edit, publish, ...workflow)
    await signIn(true)
    const dash = page.locator('[data-tab="/_auth/dashboard"]')
    const save = dash.getByTestId("dash-editor-save")
    const draft = "**/sys/dashboard/draft"
    const post = "**/sys/dashboard/publish"
    const layout = { v: 1, cards: [{ id: "todo", visible: true, width: "full" }] }
    let server = { revision: 8, version: 1, layout }
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    // 仅在本页模拟共享草稿的比较写入及发布，不能真的改动其他用例的默认布局。
    await page.route(draft, async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON()
        if (body.revision !== server.revision) return route.fulfill({ status: 409, json: { code: 409, msg: "冲突" } })
        server = { ...server, revision: server.revision + 1, layout: body.layout }
      }
      return route.fulfill({ json: { code: 200, msg: "ok", data: server } })
    })
    const published = { ...server, version: 2, revision: 9 }
    let posts = 0
    await page.route(post, async (route) => {
      posts++
      if (scenario === "入库前切回修改") await held
      server = published
      await held
      return route.fulfill({ json: { code: 200, msg: "ok", data: published } })
    })
    await page.goto("/dashboard")
    await dash.getByTestId("dash-manage").click()
    await dash.getByTestId("dash-publish").click()
    const publishing = page.waitForRequest(post)
    await page.getByTestId("confirm-ok").click()
    expect((await publishing).postDataJSON()).toEqual({ revision: 8 })
    await expect.poll(() => posts).toBe(1)
    const newer = scenario === "重开读到更新修订"
    const conflict = scenario === "取消重开"
    if (scenario !== "正常退出") {
      await page.getByTestId("notification-bell").click()
      await page.getByTestId("notification-view-all").click()
      await expect(page).toHaveURL(/\/notification$/)
      if (scenario !== "停留消息页") {
        await page.getByTestId("tab-/_auth/dashboard").click()
        if (conflict || newer) {
          await dash.getByTestId("dash-editor-cancel").click()
          if (newer) server = { ...server, revision: 10 }
          await dash.getByTestId("dash-manage").click()
        }
        if (newer) await expect(dash.getByTestId("dash-editor")).toBeVisible()
        else {
          await dash.getByTestId("dash-editor-width-todo-third").click()
          await expect(save).toBeEnabled()
        }
      }
    }
    release()
    await expect(page.getByText("默认布局已发布为 V2")).toBeVisible()
    if (scenario === "正常退出") {
      await expect(dash.getByTestId("dash-manage")).toBeVisible()
      return
    }
    if (scenario === "停留消息页") {
      await expect(page).toHaveURL(/\/notification$/)
      return
    }
    if (newer) await dash.getByTestId("dash-editor-width-todo-third").click()
    await expect(dash.getByTestId("dash-card-todo")).toHaveAttribute("data-width", "third")
    await expect(save).toBeEnabled()
    if (conflict) server = { ...server, revision: 10 }
    const saving = page.waitForResponse(draft)
    await save.click()
    const response = await saving
    expect(response.request().postDataJSON().revision).toBe(newer ? 10 : 9)
    expect(response.status()).toBe(conflict ? 409 : 200)
    if (conflict) await expect(dash.getByTestId("dash-draft-error")).toBeVisible()
    else await expect(save).toBeDisabled()
    expect(posts).toBe(1)
    expect(published.layout.cards[0]!.width).toBe("full")
  })
}

for (const action of ["发布", "保存", "保存后撤权", "保存后补读仍过旧"] as const) {
  test(`管理草稿 · 写入确认后才返回的旧读取不回退修订 · ${action}`, async ({ page, account }) => {
    test.slow()
    const { edit, publish, workflow, grant, signIn } = account
    await grant(edit, publish, ...workflow)
    await signIn(true)
    const dash = page.locator('[data-tab="/_auth/dashboard"]')
    const save = dash.getByTestId("dash-editor-save")
    const publishing = action === "发布"
    const revoked = action === "保存后撤权"
    const stale = action === "保存后补读仍过旧"
    const layout = { v: 1, cards: [{ id: "todo", visible: true, width: "full" }] }
    let server = { revision: 8, version: 1, layout }
    const writes: number[] = []
    let releaseWrite!: () => void
    let releaseRead!: () => void
    const writing = new Promise<void>((resolve) => (releaseWrite = resolve))
    const reading = new Promise<void>((resolve) => (releaseRead = resolve))
    let reads = 0
    let captured = false
    // 只模拟全局写入和读取。切回时先拍下旧稿，等写入成功处理完才交付旧响应。
    await page.route(/\/sys\/dashboard\/(draft|publish)$/, async (route) => {
      const req = route.request()
      if (req.method() === "GET") {
        reads++
        if (revoked && captured) return route.continue()
        const snapshot = stale && captured ? { revision: 8, version: 1, layout } : server
        if (writes.length && !captured) {
          captured = true
          await reading
        }
        return route.fulfill({ json: { code: 200, msg: "ok", data: snapshot } })
      }
      const body = req.postDataJSON()
      writes.push(body.revision)
      if (writes.length === 1) await writing
      if (body.revision !== server.revision) return route.fulfill({ status: 409, json: { code: 409, msg: "冲突" } })
      server = req.method() === "POST"
        ? { ...server, revision: server.revision + 1, version: server.version + 1 }
        : { ...server, revision: server.revision + 1, layout: body.layout }
      return route.fulfill({ json: { code: 200, msg: "ok", data: server } })
    })
    await page.goto("/dashboard")
    await dash.getByTestId("dash-manage").click()
    if (publishing) {
      await dash.getByTestId("dash-publish").click()
      await page.getByTestId("confirm-ok").click()
    } else {
      await dash.getByTestId("dash-editor-width-todo-half").click()
      await save.click()
    }
    await expect.poll(() => writes).toEqual([8])
    await page.getByTestId("notification-bell").click()
    await page.getByTestId("notification-view-all").click()
    await expect(page).toHaveURL(/\/notification$/)
    await page.getByTestId("tab-/_auth/dashboard").click()
    await expect.poll(() => captured).toBe(true)
    releaseWrite()
    await expect(page.getByText(publishing ? "默认布局已发布为 V2" : "草稿已保存")).toBeVisible()
    await expect(dash.getByTestId("dash-editor")).toHaveCount(0)
    const readsBefore = reads
    if (revoked) await grant(...workflow)
    const denied = revoked ? page.waitForResponse((r) => r.url().endsWith("/dashboard/draft") && r.status() === 403) : null
    releaseRead()
    if (revoked || stale) {
      // 仅撤权场景的补读走真实后端。补读失败或再次命中过期快照均不能展示，也不能重发写入。
      if (denied) await denied
      await expect(dash.getByTestId("dash-draft-error")).toBeVisible()
      await expect(dash.getByTestId("dash-editor")).toHaveCount(0)
      await expect(dash.getByTestId("dash-draft-grid")).toHaveCount(0)
      expect(reads).toBe(readsBefore + 1)
      expect(writes).toEqual([8])
      return
    }
    await expect(dash.getByTestId("dash-editor")).toBeVisible()
    await expect.soft(dash.getByTestId("dash-management")).toContainText(publishing ? "当前生效 V2" : "当前生效 V1")
    await expect.soft(dash.getByTestId("dash-card-todo")).toHaveAttribute("data-width", publishing ? "full" : "half")
    await expect(save).toBeDisabled()
    await dash.getByTestId("dash-editor-width-todo-third").click()
    const next = page.waitForResponse((r) => r.url().endsWith("/dashboard/draft") && r.request().method() === "PUT")
    await save.click()
    expect((await next).status()).toBe(200)
    await expect(save).toBeDisabled()
    expect(writes).toEqual([8, 9])
    expect(server.revision).toBe(10)
    expect(server.version).toBe(publishing ? 2 : 1)
  })
}
