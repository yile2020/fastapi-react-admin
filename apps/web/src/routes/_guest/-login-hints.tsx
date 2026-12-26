import { useTranslation } from "react-i18next"
import { useQuery } from "@tanstack/react-query"
import { IconExternalLink } from "@tabler/icons-react"

import { loginHintsQuery } from "@admin/platform/auth/login-hints"
import { Button } from "@admin/ui/components/button"

/**
 * 登录页的演示账号和「联系我们」（#560）。默认两样都没配，整块不画、不占位。
 *
 * 取数中和取不到也不画：绝大多数部署什么都没配，画骨架或错误行等于给它们的登录页凭空加东西。
 * 这是「请求失败要可见」的刻意例外，登录本身不依赖它。
 */
export function LoginHints({ onFill }: { onFill: (username: string, password: string) => void }) {
  const { t, i18n } = useTranslation()
  const { data } = useQuery(loginHintsQuery)
  if (!data) return null

  const { demo_username: username, demo_password: password } = data
  // 英文链接只是「换一个地址」：要不要显示只看 `contact_url`
  const contactUrl =
    data.contact_url && !i18n.language.startsWith("zh") && data.contact_url_en
      ? data.contact_url_en
      : data.contact_url
  const demo = username !== "" && password !== ""
  if (!demo && !contactUrl) return null

  const contact = contactUrl && (
    <a
      href={contactUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
      data-testid="login-contact"
    >
      {t("联系我们")}
      <IconExternalLink className="size-3" aria-hidden />
    </a>
  )

  if (!demo) {
    return (
      <p className="mt-4 text-sm" data-testid="login-hints">
        {contact}
      </p>
    )
  }

  return (
    <div
      className="mt-5 rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-xs"
      data-testid="login-hints"
    >
      <p className="leading-relaxed text-muted-foreground">{t("公开演示，数据会被清空，请不要放真实信息")}</p>
      <div className="mt-2 flex items-center gap-3">
        <dl className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-sm">
          <dt className="text-muted-foreground">{t("账号")}</dt>
          <dd className="font-mono break-all select-all" data-testid="demo-username">
            {username}
          </dd>
          <dt className="text-muted-foreground">{t("密码")}</dt>
          <dd className="font-mono break-all select-all" data-testid="demo-password">
            {password}
          </dd>
        </dl>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onFill(username, password)}
          data-testid="demo-fill"
        >
          {t("填入")}
        </Button>
      </div>
      {contact && <p className="mt-2 border-t border-border/70 pt-2">{contact}</p>}
    </div>
  )
}
