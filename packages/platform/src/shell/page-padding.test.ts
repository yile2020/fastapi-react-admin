import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { tokenStore } from "../api-client/token-store"
import { isPagePadding, parsePagePadding, usePagePadding } from "./page-padding"

const accountA = "2048601263834267648"
const accountB = "2048601263834267649"
const key = (account: string) => `admin:page-padding:${account}`
const prefs = usePagePadding.getState
let records: Map<string, string>

function login(account: string) {
  tokenStore.set(`header.${btoa(JSON.stringify({ sub: account }))}.signature`)
}

beforeEach(() => {
  records = new Map()
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => records.get(name) ?? null,
    setItem: (name: string, value: string) => records.set(name, value),
    removeItem: (name: string) => records.delete(name),
  })
})

afterEach(() => {
  for (const account of [accountA, accountB]) {
    login(account)
    prefs().reset()
  }
  tokenStore.clear()
  vi.unstubAllGlobals()
})

describe("页面边距偏好", () => {
  it("只接受 4 到 24 的偶数", () => {
    for (const value of [4, 8, 10, 12, 16, 24]) expect(isPagePadding(value)).toBe(true)
    for (const value of [undefined, null, "8", 2, 3, 7, 26, 4.5, NaN, Infinity]) {
      expect(isPagePadding(value)).toBe(false)
    }
  })

  it("自定义文本只有完整合法整数才可以预览或确认", () => {
    for (const value of [4, 10, 24]) expect(parsePagePadding(String(value))).toBe(value)
    for (const text of ["", "4.", "4.5", "4e0", "7", "2", "26", "-4", " 4 "]) {
      expect(parsePagePadding(text)).toBeNull()
    }
  })

  it("草稿预览不写存储，切预设、重置和换号清掉预览", () => {
    login(accountA)
    prefs().selectMode("custom")
    prefs().setCustomValue(24)
    const initial = records.get(key(accountA))
    prefs().previewCustomValue(accountA, 4)
    expect(prefs()).toMatchObject({ value: 24, preview: 4 })
    expect(records.get(key(accountA))).toBe(initial)
    prefs().previewCustomValue(accountA, null)
    expect(prefs()).toMatchObject({ value: 24, preview: null })

    prefs().previewCustomValue(accountA, 10)
    login(accountB)
    prefs().selectMode("custom")
    prefs().previewCustomValue(accountA, 24)
    expect(prefs()).toMatchObject({ value: 8, preview: null })
    login(accountA)
    expect(prefs()).toMatchObject({ value: 24, preview: null })

    prefs().previewCustomValue(accountA, 10)
    prefs().setCustomValue(10)
    expect(prefs()).toMatchObject({ value: 10, preview: null })
    expect(JSON.parse(records.get(key(accountA))!)).toEqual({ value: 10, mode: "custom" })
    prefs().previewCustomValue(accountA, 4)
    prefs().selectMode("spacious")
    expect(prefs()).toMatchObject({ value: 16, preview: null })
    prefs().selectMode("custom")
    prefs().previewCustomValue(accountA, 4)
    prefs().reset()
    expect(prefs()).toMatchObject({ value: 8, preview: null })
    expect(records.has(key(accountA))).toBe(false)
  })

  it("按账号恢复和重置，与旧的设备偏好分开", () => {
    const oldPrefs = JSON.stringify({ state: { density: "spacious", themeMode: "dark" }, version: 0 })
    records.set("admin:prefs", oldPrefs)
    login(accountA)
    expect(prefs()).toMatchObject({ value: 8, mode: "compact" })
    prefs().selectMode("custom")
    prefs().setCustomValue(10)
    prefs().setCustomValue(7)
    expect(prefs()).toMatchObject({ value: 10, mode: "custom" })

    tokenStore.clear()
    expect(prefs()).toMatchObject({ value: 8, owner: null })
    login(accountB)
    expect(prefs().value).toBe(8)
    prefs().selectMode("spacious")

    login(accountA)
    expect(prefs()).toMatchObject({ value: 10, mode: "custom" })
    prefs().setCustomValue(12)
    tokenStore.clear()
    login(accountA)
    expect(prefs()).toMatchObject({ value: 12, mode: "custom" })
    prefs().reset()
    expect(records.has(key(accountA))).toBe(false)
    expect(prefs()).toMatchObject({ value: 8, mode: "compact" })

    login(accountB)
    expect(prefs()).toMatchObject({ value: 16, mode: "spacious" })
    expect(records.get("admin:prefs")).toBe(oldPrefs)
  })

  it.each(["{bad json", "null", "[]", "{}", '{"value":"16"}', '{"value":25}', '{"value":7}'])(
    "坏记录 %s 使用默认值",
    (raw) => {
      records.set(key(accountA), raw)
      login(accountA)
      expect(prefs()).toMatchObject({ value: 8, mode: "compact", storageUnavailable: false })
    }
  )

  it("读写失败时同一标签页可继续修改，且不泄露给下一个账号", () => {
    const blocked = () => { throw new Error("Storage unavailable") }
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked })
    login(accountA)
    expect(prefs()).toMatchObject({ value: 8, storageUnavailable: true })
    prefs().selectMode("custom")
    prefs().setCustomValue(24)
    expect(prefs()).toMatchObject({ value: 24, storageUnavailable: true })

    login(accountB)
    expect(prefs()).toMatchObject({ value: 8, storageUnavailable: true })
    login(accountA)
    expect(prefs()).toMatchObject({ value: 24, storageUnavailable: true })
    prefs().reset()
    expect(prefs()).toMatchObject({ value: 8, mode: "compact", storageUnavailable: true })
  })
})
