import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import * as React from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'

import { Button } from '@admin/ui/components/button'
import { Input } from '@admin/ui/components/input'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@admin/ui/components/sheet'
import { Switch } from '@admin/ui/components/switch'
import { Textarea } from '@admin/ui/components/textarea'

import { ApiError } from '../../api-client/errors'
import { meQuery } from '../../auth/queries'
import { useFieldError } from '../_shared/form-error'
import { FormField } from '../_shared/form-fields'
import {
  splitList,
  useEnableOpenAppMcp,
  useUpdateOpenAppMcp,
  type IssuedToken,
  type McpAccessBody,
  type OpenApp,
} from './api'

const schema = z.object({
  // 和后端 `schema/mcp_client.py: CLIENT_ID_PATTERN` 同一个格式（这里只为当场报错，后端才是权威）；留空 = 取应用编码的小写
  client_id: z
    .string()
    .max(48, '凭据标识不能超过 48 个字符')
    .regex(/^([a-z0-9][a-z0-9_-]*)?$/, '只能用小写字母、数字、- 和 _，且以字母或数字开头'),
  act_as: z.string().refine((v) => splitList(v).length > 0, '至少填一个可代表的用户名'),
  allow_superuser: z.boolean(),
  allow_write: z.boolean(),
  tools: z.string().optional(),
  enabled: z.boolean(),
})
type Values = z.infer<typeof schema>

/**
 * 应用上的 MCP（#515，原「MCP 凭据」页）：开通（发令牌）/ 修改白名单与开关。
 *
 * 限流、启停、失效时间、名称、备注是**应用**这一份（两种接入共用），在「编辑」里改，这里不重复。
 */
export function McpAccessSheet({
  app,
  onClose,
  onIssued,
}: {
  /** null = 关着 */
  app: OpenApp | null
  onClose: () => void
  /** 开通成功后把明文令牌交给页面去弹「只显示一次」的窗口 */
  onIssued: (issued: IssuedToken) => void
}) {
  const { t } = useTranslation()
  const fe = useFieldError()
  // 「允许代表超管」和 act_as 里的 * 只有超管能设（后端 `mcp_guard.check_mcp_grantable`，#314）：别让人填完再吃一个 403
  const isSuperuser = useQuery(meQuery).data?.is_superuser === true
  const isEdit = app?.mcp_client_id != null
  const enable = useEnableOpenAppMcp()
  const update = useUpdateOpenAppMcp()
  const [serverError, setServerError] = React.useState<string | null>(null)

  const form = useForm<Values>({ resolver: zodResolver(schema) as never })

  React.useEffect(() => {
    if (!app) return
    setServerError(null)
    form.reset({
      client_id: app.mcp_client_id ?? '',
      act_as: (app.mcp_act_as ?? []).join('\n'),
      allow_superuser: app.mcp_allow_superuser,
      allow_write: app.mcp_allow_write,
      tools: (app.mcp_tools ?? []).join('\n'),
      enabled: isEdit ? app.mcp_enabled : true,
    })
  }, [app, isEdit, form])

  async function onSubmit(v: Values) {
    if (!app) return
    setServerError(null)
    const tools = splitList(v.tools ?? '')
    const body: McpAccessBody = {
      act_as: splitList(v.act_as),
      allow_superuser: v.allow_superuser,
      allow_write: v.allow_write,
      // 空 = 不限。**不要传 []**：空白名单在语义上是「一个工具都不许用」，和「不限」正好相反
      tools: tools.length ? tools : null,
      enabled: v.enabled,
    }
    try {
      if (isEdit) {
        await update.mutateAsync({ id: app.id, body })
      } else {
        onIssued(await enable.mutateAsync({ id: app.id, body: { ...body, client_id: v.client_id.trim() || null } }))
      }
      onClose()
    } catch (e) {
      setServerError(e instanceof ApiError ? e.message : t('保存失败，请稍后重试'))
    }
  }

  const errs = form.formState.errors
  const pending = enable.isPending || update.isPending

  return (
    <Sheet open={app !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="data-[side=right]:sm:max-w-xl" data-testid="open-app-mcp-sheet">
        <SheetHeader>
          <SheetTitle>{isEdit ? t('MCP 设置') : t('开通 MCP')}</SheetTitle>
          <SheetDescription>
            {t('外部系统用这把令牌调 MCP 工具（默认只读）。每次调用都以请求头里声明的用户身份执行，只能看到那个人有权限的数据。')}
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
            <FormField
              label={t('凭据标识')}
              error={fe(errs.client_id?.message)}
              hint={t('审计里显示为 mcp:<标识>，开通后不能改。留空取应用编码的小写')}
            >
              <Input
                {...form.register('client_id')}
                autoComplete="off"
                disabled={isEdit}
                placeholder={app?.code.toLowerCase()}
                className="font-mono"
                data-testid="open-app-mcp-client-id"
              />
            </FormField>

            <FormField
              label={t('可代表的用户')}
              error={fe(errs.act_as?.message)}
              required
              hint={
                isSuperuser
                  ? t('每行一个用户名；填 * 表示任何普通用户。用户名不存在会保存失败')
                  : t('每行一个用户名，只能填你的数据范围内的人。用户名不存在会保存失败')
              }
            >
              <Textarea
                {...form.register('act_as')}
                rows={3}
                className="font-mono text-xs"
                data-testid="open-app-mcp-act-as"
              />
            </FormField>

            <FormField
              label={t('允许代表超级管理员')}
              hint={
                isSuperuser
                  ? t('超管绕过所有权限码和数据范围：凭据一旦泄露就是整个系统。没有明确需要不要打开')
                  : t('只有超级管理员能打开')
              }
            >
              <Switch
                disabled={!isSuperuser}
                checked={form.watch('allow_superuser') ?? false}
                onCheckedChange={(c) => form.setValue('allow_superuser', c, { shouldDirty: true })}
              />
            </FormField>

            <FormField
              label={t('允许写操作')}
              hint={t('外部系统可以发起写操作，但不会直接执行：每次都要被代表的人本人登录网页点确认')}
            >
              <Switch
                checked={form.watch('allow_write') ?? false}
                onCheckedChange={(c) => form.setValue('allow_write', c, { shouldDirty: true })}
              />
            </FormField>

            <FormField
              label={t('工具白名单')}
              error={fe(errs.tools?.message)}
              hint={t('每行一个工具名；留空表示不限。只能收窄，被代表的人没权限的工具照样调不到')}
            >
              <Textarea {...form.register('tools')} rows={3} className="font-mono text-xs" placeholder="dept_list" />
            </FormField>

            <FormField
              label={t('启用 MCP')}
              hint={t('停用后这把令牌立即失效，重新启用即恢复；开放接口不受影响')}
            >
              <Switch
                checked={form.watch('enabled') ?? true}
                onCheckedChange={(c) => form.setValue('enabled', c, { shouldDirty: true })}
                data-testid="open-app-mcp-enabled"
              />
            </FormField>

            {serverError ? (
              <p className="text-sm text-destructive" data-testid="open-app-mcp-error">
                {serverError}
              </p>
            ) : null}
          </div>

          <SheetFooter>
            <Button type="submit" disabled={pending} data-testid="open-app-mcp-submit">
              {isEdit ? t('保存') : t('开通并生成令牌')}
            </Button>
            <SheetClose render={<Button type="button" variant="outline" />}>{t('取消')}</SheetClose>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
