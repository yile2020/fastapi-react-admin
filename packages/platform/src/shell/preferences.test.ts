import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it.each(['indigo', 'blue', 'teal', 'emerald', 'amber', 'rose', 'violet'])(
  '旧版 %s 偏好在海松切换、刷新和恢复后保持不变',
  async (themeColor) => {
    const legacy = { themeMode: 'dark', themeColor, density: 'compact', radius: 'sharp' }
    const data = new Map([['admin:prefs', JSON.stringify({ state: legacy, version: 0 })]])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    })
    const { usePreferences } = await import('./preferences')
    const store = usePreferences.getState()
    expect(store).toMatchObject({ ...legacy, themePreset: 'default' })
    store.patch({ themePreset: 'pine' })
    vi.resetModules()
    const { usePreferences: refreshed } = await import('./preferences')
    expect(refreshed.getState()).toMatchObject({ ...legacy, themePreset: 'pine' })
    refreshed.getState().patch({ themePreset: 'default' })
    expect(refreshed.getState()).toMatchObject({ ...legacy, themePreset: 'default' })
  },
)
