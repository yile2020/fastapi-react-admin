import * as React from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@admin/ui/components/button"
import { Input } from "@admin/ui/components/input"

import {
  isPagePadding,
  PAGE_PADDING_MAX,
  PAGE_PADDING_MIN,
  PAGE_PADDING_PRESETS,
  PAGE_PADDING_STEP,
  usePagePadding,
} from "../../shell/page-padding"
import { SettingRow } from "./settings-rows"

function CustomPaddingInput({ initialValue }: { initialValue: number }) {
  const { t } = useTranslation()
  const id = React.useId()
  const [draft, setDraft] = React.useState(String(initialValue))
  const setCustomValue = usePagePadding((s) => s.setCustomValue)
  const invalid = !isPagePadding(Number(draft))

  return (
    <div className="flex flex-col items-start gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {t("自定义页面边距（px）")}
      </label>
      <Input
        id={id}
        className="w-28"
        type="number"
        min={PAGE_PADDING_MIN}
        max={PAGE_PADDING_MAX}
        step={PAGE_PADDING_STEP}
        value={draft}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          const { value, valueAsNumber } = event.currentTarget
          setDraft(value)
          if (isPagePadding(valueAsNumber)) setCustomValue(valueAsNumber)
        }}
      />
      <p id={`${id}-hint`} className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {t("请输入 4 到 24 之间的偶数，步长为 2。")}
      </p>
    </div>
  )
}

export function PagePaddingSetting() {
  const { t } = useTranslation()
  const { owner, value, mode, storageUnavailable, selectMode, reset } = usePagePadding()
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
          {t("当前 {{value}} px", { value })}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={reset}>
          {t("重置页面边距")}
        </Button>
      </div>
      {mode === "custom" && <CustomPaddingInput key={owner} initialValue={value} />}
      {storageUnavailable && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("无法访问浏览器存储。页面边距更改暂时仅在此标签页生效，刷新后可能丢失。")}
        </p>
      )}
    </SettingRow>
  )
}
