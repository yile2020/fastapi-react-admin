import { lazy, Suspense, type ComponentProps } from "react"
import { useTranslation } from "react-i18next"

// 静态注册入口，隐藏页签也能直接解析。分片错误沿用 TabOutlet 和全局版本错误页。
const Sandbox = lazy(async () => {
  const { DevSandboxPage } = await import("@admin/platform/pages/dev-sandbox")
  return { default: DevSandboxPage }
})

export function DevSandboxPage(props: ComponentProps<typeof Sandbox>) {
  const { t } = useTranslation()
  return (
    <Suspense fallback={<div role="status" className="p-6 text-muted-foreground">{t("加载中…")}</div>}>
      <Sandbox {...props} />
    </Suspense>
  )
}
