import { expect, loginPageAs, test } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

// 独立角色 + 普通账号。只改本用例的授权，不动共享发布版或种子角色。
for (const personal of [false, true]) {
  test(`工作台撤权 · ${personal ? "个人布局" : "跟随默认"} · 同会话重开、重载与复权`, async ({ page, api }) => {
    test.slow()
    type Menu = { id: string; perms: string | null; path: string | null; children?: Menu[] }
    const flat: Menu[] = []
    const walk = (nodes: Menu[]) => nodes.forEach((n) => { flat.push(n); walk(n.children ?? []) })
    walk(await api.get("/api/v1/sys/menus") as Menu[])
    const dashboard = flat.find((n) => n.path === "/dashboard")!.id
    const login = flat.find((n) => n.perms === "log:login:list")!.id
    const hook = flat.find((n) => n.perms === "open:webhook:list")!.id
    const name = uniqueCode("DASH")
    await api.post("/api/v1/sys/roles", { code: name, name, status: 1, is_filter_scopes: true })
    const roles = await api.get("/api/v1/sys/roles/all") as { id: string; name: string }[]
    const role = roles.find((r) => r.name === name)!.id
    const grant = (...ids: string[]) => api.put(`/api/v1/sys/roles/${role}/menus`, { menus: [dashboard, ...ids] })
    let userId: string | undefined
    try {
      await grant(login)
      const depts = await api.get("/api/v1/sys/depts") as { id: string }[]
      const username = name.toLowerCase()
      const password = "Dash!123456"
      const user = await api.post("/api/v1/sys/users", {
        username, password, nickname: username, email: `${username}@e2e.example.com`,
        dept_id: depts[0]!.id, roles: [role],
      }) as { id: string }
      userId = user.id
      await loginPageAs(page, username, password)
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
    } finally {
      if (userId) await api.del(`/api/v1/sys/users/${userId}`)
      await api.del("/api/v1/sys/roles", { pks: [role] })
    }
  })
}
