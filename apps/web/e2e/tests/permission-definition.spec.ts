import { createApiClient, expect, loginPageAs, test, type ApiClient } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

/**
 * 「权限本身怎么定义」只有超管能改：菜单的权限标识 / 状态 / 上级菜单，数据范围和数据规则。
 *
 * 后端的规则在 `test_permission_definition_rules.py` 里测过了，这里看界面：持有全部相关权限码、但不是超管的账号，
 * 看不到点了必定失败的按钮；菜单表单里那三项是灰的，**其余字段照常存得进去**（整张表单一起提交）。
 */

type MenuNode = { id: string; title: string; path: string | null; perms: string | null; children?: MenuNode[] | null }

const PASSWORD = "PermDef!123456"
const PATHS = ["/system/menu", "/system/data-permission"]
const PERM = /^(sys:menu|data:scope|data:rule):/

test.describe("权限的定义只有超管能改", () => {
  test.describe.configure({ mode: "default" })
  const code = uniqueCode("E2EPD")
  let api: ApiClient
  let dispose: () => Promise<void>
  let roleId: string | undefined
  let userId: string | undefined
  let menuId: string | undefined

  const flat = (nodes: MenuNode[], above: string[] = []): { node: MenuNode; branch: string[] }[] =>
    nodes.flatMap((node) => {
      const branch = [...above, node.id]
      return [{ node, branch }, ...flat(node.children ?? [], branch)]
    })

  test.beforeAll(async () => {
    ;({ api, dispose } = await createApiClient())
    const all = flat((await api.get("/api/v1/sys/menus")) as MenuNode[])
    const wanted = all.filter(({ node }) => PATHS.includes(node.path ?? "") || PERM.test(node.perms ?? ""))
    expect(wanted.length, "前置：种子里要有这两页和它们的按钮").toBeGreaterThan(PATHS.length + 5)

    await api.post("/api/v1/sys/menus", {
      title: code, name: code.replace(/[^A-Za-z0-9]/g, ""), path: `/${code.toLowerCase()}`, parent_id: null, sort: 999,
      icon: null, type: 1, perms: "sys:dept:list", status: 1, display: 0, link: null, remark: null,
    })
    menuId = flat((await api.get("/api/v1/sys/menus")) as MenuNode[]).find(({ node }) => node.title === code)?.node.id
    expect(menuId).toBeTruthy()

    await api.post("/api/v1/sys/roles", { code, name: code, status: 1, is_filter_scopes: false, remark: null })
    const roles = (await api.get("/api/v1/sys/roles/all")) as { id: string; code: string }[]
    roleId = roles.find((r) => r.code === code)?.id
    await api.put(`/api/v1/sys/roles/${roleId}/menus`, { menus: [...new Set(wanted.flatMap((w) => w.branch))] })
    const depts = (await api.get("/api/v1/sys/depts")) as { id: string }[]
    const user = (await api.post("/api/v1/sys/users", {
      username: code, password: PASSWORD, nickname: code, dept_id: depts[0].id, roles: [roleId],
    })) as { id: string }
    userId = user.id
    // 新建的账号默认没有「后台登录」，写操作会被另一道闸拦掉
    await api.put(`/api/v1/sys/users/${userId}/permissions?type=staff`)
  })

  test.afterAll(async () => {
    if (!api) return
    try {
      if (userId) await api.del(`/api/v1/sys/users/${userId}`)
      if (roleId) await api.del("/api/v1/sys/roles", { pks: [roleId] })
      if (menuId) await api.del(`/api/v1/sys/menus/${menuId}`)
    } finally {
      await dispose()
    }
  })

  test("菜单表单：不是超管时三个权限字段是灰的，改标题照常保存", async ({ page }) => {
    await loginPageAs(page, code, PASSWORD)
    await page.goto(`/system/menu?title=${code}`)
    const menuName = code.replace(/[^A-Za-z0-9]/g, "")
    await page.getByTestId(`menu-actions-${menuName}`).click()
    await page.getByTestId(`menu-edit-${menuName}`).click()
    for (const id of ["m-perms", "m-status", "m-parent"]) await expect(page.getByTestId(id)).toBeDisabled()
    await expect(page.getByTestId("m-perms")).toHaveValue("sys:dept:list")

    const retitled = `${code}改`
    await page.getByTestId("m-title").fill(retitled)
    await page.getByTestId("m-submit").click()
    await expect(page.getByTestId("m-title")).toHaveCount(0)
    const saved = (await api.get(`/api/v1/sys/menus/${menuId}`)) as Record<string, unknown>
    expect(saved).toMatchObject({ title: retitled, perms: "sys:dept:list", status: 1, parent_id: null })
  })

  test("新增菜单：不是超管时不能填权限标识，也选不到「按钮」类型", async ({ page }) => {
    await loginPageAs(page, code, PASSWORD)
    await page.goto("/system/menu")
    await page.getByTestId("add-menu").click()
    await expect(page.getByTestId("m-perms")).toBeDisabled()
    await expect(page.getByTestId("m-status")).toBeEnabled()
    await page.getByTestId("m-type").click()
    await expect(page.getByRole("option", { name: "目录" })).toBeVisible()
    await expect(page.getByRole("option", { name: "按钮" })).toHaveCount(0)
  })

  test("数据权限页：不是超管时只能看", async ({ page }) => {
    await loginPageAs(page, code, PASSWORD)
    await page.goto("/system/data-permission")
    const tab = page.locator('[data-tab="/_auth/system/data-permission"]')
    await expect(tab.getByTestId("scope-detail-name")).toBeVisible()
    await expect(tab.getByTestId("rules-table")).toBeVisible()
    for (const id of ["add-scope", "scope-detail-edit", "scope-detail-delete", "rule-add", "rule-link"]) {
      await expect(tab.getByTestId(id)).toHaveCount(0)
    }
  })

  test("超管照旧能改", async ({ authedPage: page }) => {
    await page.goto("/system/data-permission")
    const tab = page.locator('[data-tab="/_auth/system/data-permission"]')
    for (const id of ["add-scope", "scope-detail-edit", "scope-detail-delete", "rule-add", "rule-link"]) {
      await expect(tab.getByTestId(id)).toBeVisible()
    }
    await page.goto("/system/menu")
    await page.getByTestId("add-menu").click()
    for (const id of ["m-perms", "m-status", "m-parent"]) await expect(page.getByTestId(id)).toBeEnabled()
    await page.getByTestId("m-type").click()
    await expect(page.getByRole("option", { name: "按钮" })).toBeVisible()
  })
})
