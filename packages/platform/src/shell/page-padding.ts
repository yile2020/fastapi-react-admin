import { create } from "zustand"

import { tokenStore } from "../api-client/token-store"

export const DEFAULT_PAGE_PADDING = 8
export const PAGE_PADDING_MIN = 4
export const PAGE_PADDING_MAX = 24
export const PAGE_PADDING_STEP = 2

export const PAGE_PADDING_PRESETS = [
  { mode: "compact", value: DEFAULT_PAGE_PADDING, label: "紧凑" },
  { mode: "medium", value: 12, label: "适中" },
  { mode: "spacious", value: 16, label: "宽松" },
] as const

type PaddingMode = (typeof PAGE_PADDING_PRESETS)[number]["mode"] | "custom"
type PagePadding = { value: number; mode: PaddingMode }
type AccountPadding = PagePadding & { storageUnavailable: boolean }

const defaults: PagePadding = { value: DEFAULT_PAGE_PADDING, mode: "compact" }
const storageKey = (owner: string) => `admin:page-padding:${owner}`

export function isPagePadding(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= PAGE_PADDING_MIN && value <= PAGE_PADDING_MAX &&
    (value - PAGE_PADDING_MIN) % PAGE_PADDING_STEP === 0
}

/** 数字框保留原始文本，末尾的小数点等未完成输入也要参与校验。 */
export function parsePagePadding(text: string): number | null {
  const value = /^[0-9]+$/.test(text) ? Number(text) : NaN
  return isPagePadding(value) ? value : null
}

function decode(raw: string | null): PagePadding {
  if (raw === null) return defaults
  try {
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== "object" || !("value" in saved) || !isPagePadding(saved.value)) {
      return defaults
    }
    const preset = PAGE_PADDING_PRESETS.find(({ value }) => value === saved.value)
    return {
      value: saved.value,
      mode: "mode" in saved && saved.mode === "custom" ? "custom" : preset?.mode ?? "custom",
    }
  } catch {
    return defaults
  }
}

// Keep unsaved changes usable in this tab, including after switching back to the same account.
const unsaved = new Map<string, PagePadding>()

function read(owner: string | null): AccountPadding {
  if (!owner) return { ...defaults, storageUnavailable: false }
  const pending = unsaved.get(owner)
  if (pending) return { ...pending, storageUnavailable: true }
  try {
    return { ...decode(localStorage.getItem(storageKey(owner))), storageUnavailable: false }
  } catch {
    return { ...defaults, storageUnavailable: true }
  }
}

type PaddingState = AccountPadding & {
  owner: string | null
  preview: number | null
  previewCustomValue: (owner: string | null, value: number | null) => void
  selectMode: (mode: PaddingMode) => void
  setCustomValue: (value: number) => void
  reset: () => void
}

export const usePagePadding = create<PaddingState>()((set, get) => {
  function save(next: PagePadding, reset = false) {
    const { owner } = get()
    if (!owner || owner !== tokenStore.getUserId()) return
    try {
      if (reset) localStorage.removeItem(storageKey(owner))
      else localStorage.setItem(storageKey(owner), JSON.stringify(next))
      unsaved.delete(owner)
      set({ ...next, preview: null, storageUnavailable: false })
    } catch {
      unsaved.set(owner, next)
      set({ ...next, preview: null, storageUnavailable: true })
    }
  }

  const owner = tokenStore.getUserId()
  tokenStore.subscribeIdentity(() => {
    const nextOwner = tokenStore.getUserId()
    set({ owner: nextOwner, preview: null, ...read(nextOwner) })
  })

  return {
    owner,
    ...read(owner),
    preview: null,
    previewCustomValue(account, value) {
      if (account && account === get().owner && get().mode === "custom") {
        set({ preview: isPagePadding(value) ? value : null })
      }
    },
    selectMode(mode) {
      if (mode === "custom") {
        save({ mode, value: get().value })
        return
      }
      const preset = PAGE_PADDING_PRESETS.find((p) => p.mode === mode)
      if (preset) save({ mode, value: preset.value })
    },
    setCustomValue(value) {
      if (get().mode === "custom" && isPagePadding(value)) save({ mode: "custom", value })
    },
    reset: () => save(defaults, true),
  }
})
