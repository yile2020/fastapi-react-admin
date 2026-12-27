import { expect, test } from "../fixtures/base"

const base = "/api/v1/sys/workflow"

test("共享草稿可撤销，试跑不保存、上传或执行动作", async ({ authedPage: page, api }) => {
  const code = `STUDIO_${Date.now()}`
  const { id } = (await api.post(`${base}/definitions`, { code, name: "设备登记" })) as { id: string }
  await page.goto(`/workflow/definition?id=${id}&step=flow&keyword=STUDIO`)
  const studio = page.getByTestId("wfd-designer")
  await studio.getByTestId("wfd-samples").click()
  await page.getByTestId("wfd-sample-visitor").click()
  await expect(studio.getByTestId("wfd-title")).toHaveText("访客登记")
  await studio.getByTestId("wfd-samples").click()
  await page.getByTestId("wfd-sample-purchase").click()
  await expect(page.getByText("替换当前草稿？")).toBeVisible()
  await page.getByRole("button", { name: "替换", exact: true }).click()
  await expect(studio.getByTestId("wfd-title")).toHaveText("采购申请")
  await studio.getByTestId("wfd-undo").click()
  await expect(studio.getByTestId("wfd-title")).toHaveText("访客登记")
  await studio.getByTestId("wfd-redo").click()
  const writes: string[] = []
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname
    if ((path.startsWith(base) || path.includes("/sys/files")) && !["GET", "OPTIONS"].includes(req.method()))
      writes.push(path)
  })
  await studio.getByTestId("wfd-trial").click()
  const dialog = page.getByTestId("flow-trial")
  const amount = dialog.getByPlaceholder("0.00")
  await amount.fill("4999.99")
  await expect(dialog.getByText("供应商报价单")).toHaveCount(0)
  await amount.fill("5000")
  const chooser = page.waitForEvent("filechooser")
  await dialog.getByRole("button", { name: "添加附件" }).click()
  await (await chooser).setFiles({ name: "quote.txt", mimeType: "text/plain", buffer: Buffer.from("preview") })
  await expect(dialog.getByText("quote.txt")).toBeVisible()
  await amount.fill("3200")
  await expect(dialog.getByText("quote.txt")).toHaveCount(0)
  await amount.fill("6800")
  await expect(dialog.getByText("供应商报价单")).toBeVisible()
  await expect(dialog.getByText("quote.txt")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
  await studio.getByTestId("wfd-step-flow").click()
  await studio.getByTestId("flow-node-buy").click()
  await studio.getByTestId("node-panel-actions").click()
  await expect(studio.getByTestId("business-add")).toBeVisible()
  await studio.getByTestId("flow-cancel").click()
  await studio.getByTestId("wfd-save").click()
  await expect(studio.getByTestId("wfd-dirty")).toHaveCount(0)
  expect(writes).toEqual([`${base}/definitions/${id}`])
  const saved = JSON.stringify(await api.get(`${base}/definitions/${id}`))
  expect(saved).not.toContain("preview:")
  expect(saved).not.toContain("quote.txt")
  await page.reload()
  await expect(studio.getByTestId("flow-directory")).toContainText("采购办理")
  await studio.getByTestId("flow-node-buy").locator("[data-flow-open]").click()
  await expect(studio.getByTestId("node-name")).toHaveValue("采购办理")
  await expect(page).toHaveURL(/keyword=STUDIO/)
  await expect(page).toHaveURL(/sel=buy/)
  await api.del(`${base}/definitions/${id}`)
})

test("任务按能力展示，免校验退回只发送任务、按钮、意见与幂等键", async ({ authedPage: page }) => {
  const id = "4000000000000000100"
  const task = "4000000000000000101"
  const url = `**${base}/instances/${id}`
  const back = {
    id: "rework",
    target: "return",
    targetNodeId: "start",
    name: "要求重办",
    validate: false,
    style: "danger",
    opinion: "required",
    businessStatus: "重办中",
  }
  await page.route(url, (route) =>
    route.fulfill({
      json: {
        code: 200,
        msg: "ok",
        data: {
          instance: { id, title: "设备登记", status: "running", created_time: new Date().toISOString() },
          my_task_id: task,
          field_perms: { reference: "editable" },
          business_actions: [back],
          capabilities: [],
          form_data: {},
          form_schema: { schemaVersion: 1, fields: [{ id: "reference", label: "单号", type: "text" }] },
          model: {
            schemaVersion: 1,
            root: {
              type: "start",
              id: "start",
              next: {
                id: "a",
                name: "办理",
                type: "approval",
                next: null,
                businessActions: [{ ...back, id: "obsolete", name: "旧操作" }],
              },
            },
          },
          tasks: [],
          node_state: {},
          names: { users: {}, roles: {} },
          files: {},
          select_nodes: [],
          records: [],
          ccs: [],
          waiting: [],
          forecast: [],
          send_back_targets: [],
        },
      },
    })
  )
  await page.route(`${url}/ai-review`, (route) =>
    route.fulfill({ json: { code: 200, msg: "ok", data: { visible: false } } })
  )
  await page.route(`${url}/read`, (route) => route.fulfill({ json: { code: 200, msg: "ok", data: null } }))
  const writes: unknown[] = []
  await page.route(`${url}/actions`, async (route) => {
    writes.push(route.request().postDataJSON())
    await route.fulfill({ json: { code: 200, msg: "ok", data: { instance_id: id, replayed: false } } })
  })
  await page.goto(`/workflow/inbox?id=${id}`)
  const footer = page.getByTestId("wf-actions")
  await expect(footer.getByTestId("wf-custom-rework")).toBeVisible()
  await expect(footer.getByRole("button")).toHaveCount(1)
  await page.getByTestId("wf-field-reference").locator("input").fill("discard")
  await footer.getByTestId("wf-custom-rework").click()
  await page.getByTestId("wf-business-submit").click()
  await expect(page.getByTestId("wf-business-dialog")).toContainText("请填写意见")
  expect(writes).toHaveLength(0)
  await page.getByTestId("wf-business-opinion").fill("重新核对")
  await page.getByTestId("wf-business-submit").click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes).toStrictEqual([
    { action: "custom", task_id: task, action_id: "rework", opinion: "重新核对", key: expect.any(String) },
  ])
})

test("真实办理退回要求意见，免校验不会覆盖实例值", async ({ authedPage: page, api }) => {
  const code = `REWORK_${Date.now()}`
  const node = {
    type: "approval",
    taskKind: "confirm",
    id: "confirm",
    name: "复核",
    next: null,
    mode: "any",
    assignee: { kind: "initiator" },
    onEmpty: "reject",
    fieldPerms: { reference: "editable" },
    actions: [],
    businessActions: [
      { id: "done", name: "完成", target: "next", validate: true, style: "primary", opinion: "none" },
      {
        id: "back",
        name: "要求重办",
        target: "return",
        targetNodeId: "start",
        validate: false,
        style: "danger",
        opinion: "required",
        businessStatus: "待修订",
      },
    ],
  }
  const definition = (await api.post(`${base}/definitions`, {
    code,
    name: "设备复核",
    form: { schemaVersion: 1, fields: [{ id: "reference", label: "单号", type: "text" }] },
    model: { schemaVersion: 1, root: { id: "start", type: "start", next: node } },
  })) as { id: string }
  expect(await api.post(`${base}/definitions/${definition.id}/publish`)).toMatchObject({ published: true })
  const form = { reference: "original" }
  const { instance_id: id } = (await api.post(`${base}/instances`, { code, form, key: crypto.randomUUID() })) as {
    instance_id: string
  }
  const path = `${base}/instances/${id}`
  const { my_task_id: task } = (await api.get(path)) as { my_task_id: string }
  expect(typeof task).toBe("string")
  const writes: unknown[] = []
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === `${path}/actions`) writes.push(req.postDataJSON())
  })
  await page.goto(`/workflow/inbox?id=${id}`)
  await expect(page.getByTestId("wf-act-approve")).toHaveCount(0)
  await page.getByTestId("wf-field-reference").locator("input").fill("discard")
  await page.getByTestId("wf-custom-back").click()
  await page.getByTestId("wf-business-submit").click()
  await expect(page.getByTestId("wf-business-dialog")).toContainText("请填写意见")
  expect(writes).toHaveLength(0)
  await page.getByTestId("wf-business-opinion").fill("补充材料")
  const response = page.waitForResponse(
    (res) => res.request().method() === "POST" && new URL(res.url()).pathname === `${path}/actions`
  )
  await page.getByTestId("wf-business-submit").click()
  expect((await response).status()).toBe(200)
  expect(writes).toStrictEqual([
    { action: "custom", task_id: task, action_id: "back", opinion: "补充材料", key: expect.any(String) },
  ])
  const detail = await api.get(path)
  expect(detail).toMatchObject({
    business_status: "待修订",
    form_data: form,
    business_actions: [],
    records: expect.arrayContaining([
      expect.objectContaining({
        action: "custom",
        opinion: "补充材料",
        detail: expect.objectContaining({ action_id: "back", to: "start" }),
      }),
    ]),
  })
})

type SavedCopy = {
  form: { fields: { id: string; label: string }[] }
  model: {
    root: {
      fieldPerms: Record<string, string>
      next: {
        next: {
          fieldPerms: Record<string, string>
          requiredFields: string[]
          next: { fieldPerms: Record<string, string> }
        }
      }
    }
  }
}

for (const redo of [false, true]) {
  test(`复制字段和节点权限一起${redo ? "重做" : "撤销"}后保存重开`, async ({ authedPage: page, api }) => {
    const code = `COPY_${Date.now()}`
    const { id } = (await api.post(`${base}/definitions`, { code, name: code })) as { id: string }
    const path = `${base}/definitions/${id}`
    try {
      await page.goto(`/workflow/definition?id=${id}&step=form`)
      const studio = page.getByTestId("wfd-designer")
      const field = (key: string) => studio.getByTestId(`fd-field-${key}`)
      await studio.getByTestId("wfd-samples").click()
      await page.getByTestId("wfd-sample-purchase").click()
      await field("item").click()
      await studio.getByTestId("fd-prop-label").fill("设备规格")
      await field("order").click()
      await studio.getByTestId("fd-copy-order").click()
      const copy = studio.locator("[data-id]").filter({ hasText: "采购单号 副本" })
      await expect(copy).toHaveCount(1)
      const duplicate = await copy.getAttribute("data-id")
      if (!duplicate || duplicate === "order") throw Error("副本没有独立 ID")
      await studio.getByTestId("wfd-undo").click()
      await expect(field(duplicate)).toHaveCount(0)
      await expect(field("order")).toBeVisible()
      await expect(field("item")).toContainText("设备规格")
      if (redo) {
        await studio.getByTestId("wfd-redo").click()
        await expect(field(duplicate)).toContainText("采购单号 副本")
      }
      await studio.getByTestId("wfd-save").click()
      await expect(studio.getByTestId("wfd-dirty")).toHaveCount(0)
      await page.reload()
      await expect(field("item")).toContainText("设备规格")
      const saved = (await api.get(path)) as SavedCopy
      const root = saved.model.root
      const buy = root.next.next
      const expected = redo ? ["order", duplicate] : ["order"]
      expect(saved.form.fields.filter((f) => f.label.startsWith("采购单号")).map((f) => f.id)).toEqual(expected)
      expect(buy.requiredFields).toEqual(expected)
      expect(saved.form.fields.find((f) => f.id === "item")?.label).toBe("设备规格")
      if (!redo) expect(JSON.stringify(saved.model)).not.toContain(duplicate)
      for (const key of expected) {
        expect(root.fieldPerms[key]).toBe("hidden")
        expect(buy.fieldPerms[key]).toBe("editable")
        expect(buy.next.fieldPerms[key]).toBe("readonly")
        await field(key).click()
        await studio.getByRole("button", { name: "节点权限", exact: true }).click()
        for (const item of ["start-hidden", "buy-required", "accept-readonly"]) {
          await expect(studio.getByTestId(`fd-perm-${item}`)).toHaveAttribute("aria-pressed", "true")
        }
      }
      await studio.getByTestId("fd-preview").click()
      const input = (key: string) => studio.getByTestId(`wf-field-${key}`)
      for (const key of ["order", duplicate]) await expect(input(key)).toHaveCount(0)
      await studio.getByTestId("fd-role").selectOption("buy")
      for (const key of expected) {
        await expect(input(key)).toHaveAttribute("data-editable", "true")
        await expect(input(key).locator("..")).toContainText("*")
      }
      await studio.getByTestId("fd-role").selectOption("accept")
      for (const key of expected) await expect(input(key)).toHaveAttribute("data-editable", "false")
      await studio.getByTestId("wfd-step-flow").click()
      await studio.getByTestId("flow-node-buy").click()
      await studio.getByTestId("node-panel-permissions").click()
      for (const key of expected)
        await expect(studio.getByTestId(`node-perm-${key}-required`)).toHaveAttribute("aria-pressed", "true")
    } finally {
      await api.del(path)
    }
  })
}

test("普通字段复制可撤销和重做，另做编辑后不能恢复旧副本", async ({ authedPage: page, api }) => {
  const code = `PLAIN_${Date.now()}`
  const { id } = (await api.post(`${base}/definitions`, { code, name: code })) as { id: string }
  try {
    await page.goto(`/workflow/definition?id=${id}&step=form`)
    const studio = page.getByTestId("wfd-designer")
    await studio.getByTestId("wfd-samples").click()
    await page.getByTestId("wfd-sample-visitor").click()
    await studio.getByTestId("fd-field-visitor").click()
    await studio.getByTestId("fd-copy-visitor").click()
    const copy = studio.locator("[data-id]").filter({ hasText: "访客姓名 副本" })
    await expect(copy).toHaveCount(1)
    await studio.getByTestId("wfd-undo").click()
    await expect(copy).toHaveCount(0)
    await studio.getByTestId("wfd-redo").click()
    await expect(copy).toHaveCount(1)
    await studio.getByTestId("wfd-undo").click()
    await studio.getByTestId("fd-field-visitor").click()
    await studio.getByTestId("fd-prop-label").fill("来访人")
    await expect(studio.getByTestId("wfd-redo")).toBeDisabled()
    await expect(copy).toHaveCount(0)
  } finally {
    await api.del(`${base}/definitions/${id}`)
  }
})

test("设计器切到后台仍保护未保存内容，撤销、保存和放弃后清理", async ({ authedPage: page, api }) => {
  const { id } = await api.post(`${base}/definitions`, { code: `GUARD_${Date.now()}`, name: "临时登记" }) as { id: string }
  const protectedNow = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
  const by = (name: string) => page.getByTestId(name)
  try {
    await page.goto(`/workflow/definition?id=${id}&step=form`)
    await by("wfd-samples").click()
    await by("wfd-sample-visitor").click()
    await expect(by("wfd-dirty")).toBeVisible()
    expect(await protectedNow()).toBe(true)
    await page.evaluate('history.pushState({}, "", "/notification"); dispatchEvent(new PopStateEvent("popstate"))')
    await expect(page.locator('[data-tab="/_auth/notification"]')).toHaveAttribute("data-visible", "true")
    await expect(by("wfd-designer")).toBeHidden()
    expect(await protectedNow()).toBe(true)
    await by("tab-/_auth/workflow/definition").click()
    await by("wfd-undo").click()
    expect(await protectedNow()).toBe(false)
    await by("wfd-redo").click()
    await by("wfd-save").click()
    await expect(by("wfd-dirty")).toHaveCount(0)
    expect(await protectedNow()).toBe(false)
    await by("fd-field-visitor").click()
    await by("fd-copy-visitor").click()
    await by("wfd-back").click()
    await page.getByRole("button", { name: "取消", exact: true }).click()
    expect(await protectedNow()).toBe(true)
    await by("wfd-back").click()
    await page.getByRole("button", { name: "放弃并返回" }).click()
    await expect(by("wfd-designer")).toHaveCount(0)
    expect(await protectedNow()).toBe(false)
  } finally {
    await api.del(`${base}/definitions/${id}`)
  }
})

for (const action of ["撤销", "撤销再重做", "继续编辑", "切换草稿"]) {
  test(`保存回读期间${action}不覆盖后续修改`, async ({ authedPage: page, api }) => {
    const { id } = await api.post(`${base}/definitions`, { code: `LATE_${Date.now()}`, name: "回读" }) as { id: string }
    const path = `${base}/definitions/${id}`
    const by = (name: string) => page.getByTestId(name)
    const fields = page.locator('[data-testid^="fd-field-"]')
    const read = async () => (await api.get(path) as { form: { fields: unknown[] } }).form.fields.length
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let arrived!: () => void
    const held = new Promise<void>(resolve => { arrived = resolve })
    let other: string | undefined
    try {
      await page.goto(`/workflow/definition?id=${id}&step=form`)
      await by("wfd-samples").click()
      await by("wfd-sample-visitor").click()
      await by("wfd-save").click()
      await expect(by("wfd-dirty")).toHaveCount(0)
      expect(await read()).toBe(3)
      const copy = async () => {
        await by("fd-field-visitor").click()
        await by("fd-copy-visitor").click()
      }
      await copy()
      await expect(fields).toHaveCount(4)
      let writes = 0
      const session = await page.context().newCDPSession(page)
      await session.send("Fetch.enable", { patterns: [{ urlPattern: "*" + path, requestStage: "Response" }] })
      session.on("Fetch.requestPaused", async event => {
        if (event.request.method === "PUT") writes++
        if (event.request.method === "GET" && writes === 1) {
          arrived()
          await gate
        }
        await session.send("Fetch.continueResponse", { requestId: event.requestId })
      })
      const done = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "GET")
      await by("wfd-save").click()
      await held
      expect(await read()).toBe(4)
      if (action === "切换草稿") {
        const created = await api.post(`${base}/definitions`, { code: `OTHER_${Date.now()}`, name: "另一份" }) as { id: string }
        other = created.id
        await page.evaluate(url => { history.pushState({}, "", url); dispatchEvent(new PopStateEvent("popstate")) },
          `/workflow/definition?id=${other}&step=form`)
        await expect(by("wfd-title")).toHaveText("另一份")
      } else if (action === "继续编辑") await copy()
      else await by("wfd-undo").click()
      const count = action === "继续编辑" ? 5 : action === "切换草稿" ? 0 : 3
      await expect(fields).toHaveCount(count)
      if (!other) await expect(by("wfd-dirty")).toBeVisible()
      release()
      expect((await done).status()).toBe(200)
      await session.detach()
      expect(writes).toBe(1)
      if (other) {
        await expect(by("wfd-title")).toHaveText("另一份")
        await expect(by("wfd-dirty")).toHaveCount(0)
        return
      }
      await expect(by("wfd-save")).toBeEnabled()
      await expect(fields).toHaveCount(count)
      await expect(by("wfd-dirty")).toBeVisible()
      expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true)
      if (action === "撤销再重做") {
        await by("wfd-redo").click()
        await expect(fields).toHaveCount(4)
        await expect(by("wfd-dirty")).toHaveCount(0)
        await by("wfd-undo").click()
        await expect(fields).toHaveCount(3)
      }
      await by("wfd-save").click()
      await expect(by("wfd-dirty")).toHaveCount(0)
      expect(await read()).toBe(count)
      await page.reload()
      await expect(fields).toHaveCount(count)
    } finally {
      release()
      await api.del(path)
      if (other) await api.del(`${base}/definitions/${other}`)
    }
  })
}
