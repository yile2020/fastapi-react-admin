import { lazy, Suspense, type ComponentProps } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@admin/ui/components/button"

function SandboxLoadError() {
  const { t } = useTranslation()
  return (
    <div role="alert" className="flex flex-col items-start gap-3 p-6">
      <h2 className="font-semibold">{t("加载失败")}</h2>
      <p className="text-sm text-muted-foreground">{t("未保存的内容请先保存，再刷新。")}</p>
      <Button onClick={() => window.location.reload()}>{t("刷新")}</Button>
    </div>
  )
}

// 隐藏页签也会加载沙箱。只在这里处理 import 失败，避免全局错误页卸载其他页签。
const Sandbox = lazy(async () => {
  try {
    const { DevSandboxPage } = await import("@admin/platform/pages/dev-sandbox")
    return { default: DevSandboxPage }
  } catch {
    return { default: SandboxLoadError }
  }
})

export function DevSandboxPage(props: ComponentProps<typeof Sandbox>) {
  const { t } = useTranslation()
  return (
    <Suspense fallback={<div role="status" className="p-6 text-muted-foreground">{t("加载中…")}</div>}>
      <Sandbox {...props} />
    </Suspense>
  )
}
