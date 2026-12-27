import { expect, test } from "../fixtures/base"

test("表单设计：拖入、依赖保护、身份预览、附件不上传与明细精度", async ({ authedPage: page, api }) => {
  const code = `E2E_FORM_${Date.now().toString(36).toUpperCase()}`
  const created = (await api.post("/api/v1/sys/workflow/definitions", {
    code,
    name: code,
    form: {
      schemaVersion: 1,
      fields: [
        { id: "item", type: "text", label: "物品", width: 1 },
        { id: "amount", type: "amount", label: "采购金额", width: 1, defaultValue: "3200" },
        {
          id: "quote",
          type: "attachment",
          label: "报价单",
          visibleWhen: { all: [{ var: "amount", op: "gte", value: "5000" }] },
        },
        { id: "number", type: "text", label: "采购单号" },
        { id: "lines", type: "table", label: "明细", columns: [{ id: "cost", type: "amount", label: "单价" }] },
        { id: "total", type: "amount", label: "合计", calc: { kind: "sum", field: "lines", column: "cost" } },
      ],
    },
    model: {
      schemaVersion: 1,
      root: {
        type: "start",
        id: "start",
        fieldPerms: { number: "hidden" },
        next: {
          type: "approval",
          id: "buyer",
          name: "采购办理",
          mode: "any",
          onEmpty: "reject",
          assignee: { kind: "initiator" },
          fieldPerms: { quote: "readonly" },
          next: null,
        },
      },
    },
  })) as { id: string }
  try {
    const files: string[] = []
    page.on("request", (r) => {
      if (/\/api\/v1\/sys\/(workflow\/)?files(\/|\?|$)/.test(r.url())) files.push(r.method())
    })
    await page.setViewportSize({ width: 1550, height: 940 })
    await page.goto(`/workflow/definition?id=${created.id}&step=form`)
    const scope = page.locator('[data-tab="/_auth/workflow/definition"]')
    const field = (name: string) => scope.getByTestId(`fd-field-${name}`).getByRole("button").first()
    const input = (name: string) => scope.getByTestId(`wf-field-${name}`)
    await scope.getByTestId("fd-add-section").dragTo(field("item"))
    await expect(scope.locator('[data-testid^="fd-field-"]').first()).toContainText("分组标题")
    await field("amount").dragTo(field("quote"))
    await expect(scope.getByRole("alert")).toContainText("只能引用排在前面的字段")
    await field("number").click()
    await scope.getByRole("button", { name: "节点权限", exact: true }).click()
    await scope.getByTestId("fd-perm-buyer-required").click()
    await scope.getByTestId("fd-preview").click()
    await expect(input("number")).toHaveCount(0)
    const amount = input("amount").locator("input")
    await expect(amount).toHaveValue("3200")
    await expect(input("quote")).toHaveCount(0)
    await amount.fill("5000")
    await scope.getByTestId("wf-files-quote-input").setInputFiles({
      name: "quote.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("test"),
    })
    await expect(input("quote")).toContainText("quote.txt")
    await scope.getByTestId("fd-role").selectOption("buyer")
    await expect(input("number")).toHaveAttribute("data-editable", "true")
    await expect(input("number").locator("..")).toContainText("*")
    await expect(input("quote")).toContainText("quote.txt")
    await scope.getByTestId("fd-role").selectOption("start")
    await amount.fill("4999.99")
    await expect(input("quote")).toHaveCount(0)
    await amount.fill("6800")
    await expect(input("quote")).not.toContainText("quote.txt")
    for (const value of ["0.10", "0.20"]) {
      await input("lines").getByRole("button", { name: "添加一行" }).click()
      await input("lines").locator("input").last().fill(value)
    }
    await expect(input("total")).toContainText("0.30")
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => scope.getByTestId("wf-form").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect((await input("amount").boundingBox())!.y).toBeGreaterThan((await input("item").boundingBox())!.y)
    expect(files).toEqual([])
  } finally {
    await api.del(`/api/v1/sys/workflow/definitions/${created.id}`)
  }
})

test("关联目录模拟撤权：切换身份后复查期间不能闪现缓存标题", async ({ authedPage: page, api }) => {
  const code = `E2E_REL_${Date.now().toString(36).toUpperCase()}`
  const definition = (await api.post("/api/v1/sys/workflow/definitions", {
    code,
    name: code,
    form: { schemaVersion: 1, fields: [{ id: "link", label: "关联记录", type: "relation", source: "my_approved" }] },
    model: {
      schemaVersion: 1,
      root: {
        id: "start",
        type: "start",
        next: {
          type: "approval",
          id: "check",
          name: "核对",
          mode: "any",
          onEmpty: "reject",
          assignee: { kind: "initiator" },
          next: null,
        },
      },
    },
  })) as { id: string }
  const record = { id: "4000000000000000005", title: "测试记录" }
  let revoked = false
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    await page.route("**/api/v1/sys/workflow/directory/records**", async (route) => {
      if (revoked) await gate
      await route.fulfill({ json: { code: 200, msg: "ok", data: revoked ? [] : [record] } })
    })
    await page.goto(`/workflow/definition?id=${definition.id}&step=form`)
    const scope = page.locator('[data-tab="/_auth/workflow/definition"]')
    await scope.getByTestId("fd-preview").click()
    const field = scope.getByTestId("wf-field-link")
    await field.getByRole("button", { name: "选择本人已通过的申请" }).click()
    await page.getByRole("button", { name: /测试记录/ }).click()
    await expect(field).toContainText(record.title)
    revoked = true
    const lookup = page.waitForRequest((r) => r.url().includes(`/directory/records?ids=${record.id}`))
    await scope.getByTestId("fd-role").selectOption("check")
    await lookup
    await expect(field).toContainText("…")
    await expect(field).not.toContainText(record.title)
    release()
    await expect(field).toContainText("记录不可用")
    await expect(field).not.toContainText(record.id)
  } finally {
    release()
    await api.del(`/api/v1/sys/workflow/definitions/${definition.id}`)
  }
})
