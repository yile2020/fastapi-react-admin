import type { Locator } from "@playwright/test"

import { expect, test, type ApiClient } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

const base = "/api/v1/sys/workflow"
const fields = [
  { id: "note", type: "text", label: "备注" },
  { id: "show", type: "text", label: "显示" },
  { id: "amount", type: "amount", label: "金额", defaultValue: "3200", visibleWhen: { var: "show", op: "eq", value: "是" } },
  { id: "internal", type: "text", label: "内部", defaultValue: "仅内部" },
]

async function create(api: ApiClient) {
  const code = uniqueCode("COND")
  const { id } = await api.post(`${base}/definitions`, {
    code, name: code, form: { schemaVersion: 1, fields },
    model: { schemaVersion: 1, root: { type: "start", id: "start", fieldPerms: { internal: "hidden" }, next: null } },
  }) as { id: string }
  return { id, code }
}

const input = (scope: Locator, key: string) => scope.getByTestId("wf-field-" + key).locator("input")

async function checkReveal(scope: Locator) {
  const amount = input(scope, "amount")
  await expect(scope.getByTestId("wf-field-internal")).toHaveCount(0)
  await expect(input(scope, "note")).toHaveValue("采购")
  await expect(amount).toHaveCount(0)
  await input(scope, "show").fill("是")
  await expect(amount).toHaveValue("3200")
  await amount.clear()
  await input(scope, "note").fill("改后")
  await expect(amount).toHaveValue("")
  await amount.fill("4500")
  await input(scope, "show").clear()
  await expect(amount).toHaveCount(0)
  await input(scope, "show").fill("是")
  await expect(amount).toHaveValue("")
  await input(scope, "show").clear()
}

for (const entry of ["带值试跑", "工具栏试跑"]) {
  test(entry + "保留首次显现默认值，不恢复主动清空和失效值", async ({ authedPage: page, api }) => {
    const { id } = await create(api)
    try {
      await page.goto(`/workflow/definition?id=${id}&step=form`)
      const studio = page.getByTestId("wfd-designer")
      const trial = page.getByTestId("flow-trial")
      if (entry === "带值试跑") {
        await studio.getByTestId("fd-preview").click()
        await input(studio, "note").fill("采购")
        await studio.getByTestId("fd-trial").click()
      } else {
        await studio.getByTestId("wfd-trial").click()
        await input(trial, "note").fill("采购")
      }
      await checkReveal(trial)
      await trial.getByTestId("trial-act-submit").click()
      await expect(trial.getByTestId("trial-result")).toBeVisible()
    } finally {
      await api.del(`${base}/definitions/${id}`)
    }
  })
}

test("工作台草稿摘要排除隐藏金额，重开保留初值，正式提交只交有效字段", async ({ authedPage: page, api }) => {
  const { id, code } = await create(api)
  const draft = `${base}/drafts/${code}`
  try {
    await api.post(`${base}/definitions/${id}/publish`)
    await page.goto(`/workflow/inbox?start=${code}`)
    const sheet = page.getByTestId("wf-start-sheet")
    const saved = page.waitForResponse(r => r.url().endsWith(draft) && r.request().method() === "PUT")
    await input(sheet, "note").fill("采购")
    expect((await (await saved).json()).code).toBe(200)
    expect((await api.get(draft) as { form: unknown }).form).toEqual({ note: "采购", amount: "3200" })
    const rows = await api.get(`${base}/drafts`) as { code: string; summary: string }[]
    expect.soft(rows.find(row => row.code === code)?.summary).toBe("备注：采购")
    await page.goto("/dashboard")
    await page.getByTestId("dash-todo-tab-draft").click()
    const row = page.getByTestId("dash-todo-row-draft:" + code)
    await expect(row).toContainText("备注：采购")
    await expect.soft(row).not.toContainText("3200")
    await row.getByTestId("dash-todo-action").click()
    await checkReveal(sheet)
    const started = page.waitForResponse(r => r.url().endsWith(base + "/instances") && r.request().method() === "POST")
    await sheet.getByTestId("wf-start-submit").click()
    const response = await started
    expect(response.request().postDataJSON().form).toMatchObject({ note: "改后" })
    for (const field of ["amount", "internal"]) expect(response.request().postDataJSON().form).not.toHaveProperty(field)
    const result = await response.json()
    expect(result.code).toBe(200)
    const detail = await api.get(`${base}/instances/${result.data.instance_id}`) as { form_data: unknown }
    expect(detail.form_data).not.toHaveProperty("amount")
    expect(detail.form_data).not.toHaveProperty("internal")
  } finally {
    await api.del(draft)
    await api.put(`${base}/definitions/${id}/status`, { enabled: false })
  }
})

test("带值试跑沿用预览中已填、清空及再次隐藏后的状态", async ({ authedPage: page, api }) => {
  const { id } = await create(api)
  try {
    await page.goto(`/workflow/definition?id=${id}&step=form`)
    const studio = page.getByTestId("wfd-designer")
    const trial = page.getByTestId("flow-trial")
    await studio.getByTestId("fd-preview").click()
    await input(studio, "show").fill("是")
    await expect(input(studio, "amount")).toHaveValue("3200")
    for (const value of ["4500", ""]) {
      await input(studio, "amount").fill(value)
      await studio.getByTestId("fd-trial").click()
      await expect(input(trial, "amount")).toHaveValue(value)
      await page.keyboard.press("Escape")
      await expect(trial).toBeHidden()
    }
    await input(studio, "amount").fill("5600")
    await input(studio, "show").clear()
    await studio.getByTestId("fd-trial").click()
    await expect(input(trial, "amount")).toHaveCount(0)
    await input(trial, "show").fill("是")
    await expect(input(trial, "amount")).toHaveValue("")
  } finally {
    await api.del(`${base}/definitions/${id}`)
  }
})
