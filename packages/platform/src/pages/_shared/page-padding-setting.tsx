import * as React from "react"
import { useTranslation } from "react-i18next"
import { IconMinus, IconPlus } from "@tabler/icons-react"

import { Button } from "@admin/ui/components/button"
import { Input } from "@admin/ui/components/input"

import {
  parsePagePadding,
  PAGE_PADDING_MAX,
  PAGE_PADDING_MIN,
  PAGE_PADDING_PRESETS,
  PAGE_PADDING_STEP,
  usePagePadding,
} from "../../shell/page-padding"
import { SettingRow } from "./settings-rows"

function CustomPaddingInput({ owner, value }: { owner: string | null; value: number }) {
  const { t } = useTranslation()
  const id = React.useId()
  const [draft, setDraft] = React.useState(String(value))
  const previewCustomValue = usePagePadding((s) => s.previewCustomValue)
  const parsed = parsePagePadding(draft)
  const current = parsed ?? value

  React.useLayoutEffect(() => {
    return () => previewCustomValue(owner, null)
  }, [owner, previewCustomValue])

  function confirm(next: number | null) {
    const setting = usePagePadding.getState()
    if (setting.owner !== owner || setting.mode !== "custom") return
    if (next === null) {
      previewCustomValue(owner, null)
      return
    }
    setDraft(String(next))
    if (next === setting.value && !setting.storageUnavailable) {
      previewCustomValue(owner, null)
      return
    }
    setting.setCustomValue(next)
  }

  function step(direction: -1 | 1) {
    confirm(Math.min(PAGE_PADDING_MAX, Math.max(PAGE_PADDING_MIN, current + direction * PAGE_PADDING_STEP)))
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {t("自定义页面边距（px）")}
      </label>
      <div className="flex items-center gap-1">
        <Input
          id={id}
          className="w-28"
          type="text"
          inputMode="numeric"
          role="spinbutton"
          value={draft}
          aria-valuemin={PAGE_PADDING_MIN}
          aria-valuemax={PAGE_PADDING_MAX}
          aria-valuenow={current}
          aria-invalid={parsed === null || undefined}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            const text = event.currentTarget.value
            setDraft(text)
            previewCustomValue(owner, parsePagePadding(text))
          }}
          onBlur={(event) => confirm(parsePagePadding(event.currentTarget.value))}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            switch (event.key) {
              case "Enter":
                event.preventDefault()
                confirm(parsePagePadding(event.currentTarget.value))
                break
              case "Escape":
                event.preventDefault()
                event.stopPropagation()
                setDraft(String(value))
                previewCustomValue(owner, null)
                break
              case "ArrowUp":
              case "ArrowDown":
                event.preventDefault()
                step(event.key === "ArrowUp" ? 1 : -1)
                break
            }
          }}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          aria-label={t("减小页面边距")}
          disabled={current === PAGE_PADDING_MIN}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(-1)}
        >
          <IconMinus />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          aria-label={t("增大页面边距")}
          disabled={current === PAGE_PADDING_MAX}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(1)}
        >
          <IconPlus />
        </Button>
      </div>
      <p id={`${id}-hint`} className={parsed === null ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {t("请输入 4 到 24 之间的偶数，步长为 2。按回车或离开输入框确认。")}
      </p>
    </div>
  )
}

export function PagePaddingSetting() {
  const { t } = useTranslation()
  const { owner, value, preview, mode, storageUnavailable, selectMode, reset } = usePagePadding()
  const groupName = React.useId()
  const options = [
    ...PAGE_PADDING_PRESETS.map((preset) => ({ ...preset, caption: `${preset.value} px` })),
    { mode: "custom", label: "自定义", caption: null },
  ] as const

  return (
    <SettingRow label={t("页面边距")} description={t("统一设置主内容四周的留白。按账号仅保存在当前浏览器。")}>
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="radiogroup"
          aria-label={t("页面边距")}
          className="flex w-fit max-w-full flex-wrap items-stretch gap-1 rounded-md bg-muted/60 p-1"
        >
          {options.map((option) => (
            <label key={option.mode} className="cursor-pointer">
              <input
                type="radio"
                name={groupName}
                className="peer sr-only"
                checked={mode === option.mode}
                onChange={() => selectMode(option.mode)}
              />
              <span
                className="flex h-full min-w-16 flex-col items-center justify-center gap-0.5 rounded-[calc(var(--radius)*0.6)] px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground peer-checked:bg-background peer-checked:font-medium peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:outline-2 peer-focus-visible:outline-ring"
                style={{ minHeight: "var(--density-row-height)" }}
              >
                {t(option.label)}
                {option.caption && <span className="text-2xs opacity-70">{option.caption}</span>}
              </span>
            </label>
          ))}
        </div>
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {t("当前 {{value}} px", { value: preview ?? value })}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={reset}>
          {t("重置页面边距")}
        </Button>
      </div>
      {mode === "custom" && <CustomPaddingInput key={owner} owner={owner} value={value} />}
      {storageUnavailable && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("无法访问浏览器存储。页面边距更改暂时仅在此标签页生效，刷新后可能丢失。")}
        </p>
      )}
    </SettingRow>
  )
}
