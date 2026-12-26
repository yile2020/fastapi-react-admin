import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { IconCheck, IconCopy } from '@tabler/icons-react'

import { Button } from '@admin/ui/components/button'

/** 代码块 + 复制。复制成功给 1.5 秒的对勾回执，不弹 toast（这里不值得打断） */
export function CodeBlock({ code }: { code: string }) {
  const { t } = useTranslation()
  const [status, setStatus] = React.useState<'idle' | 'writing' | 'copied' | 'failed'>('idle')
  const copied = status === 'copied'

  React.useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setStatus('idle'), 1500)
    return () => window.clearTimeout(timeout)
  }, [copied])

  const copy = async () => {
    setStatus('writing')
    try {
      await navigator.clipboard.writeText(code)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-2xs tracking-[0.2em] text-muted-foreground">CODE</span>
        <Button variant="ghost" size="xs" disabled={status === 'writing'} onClick={() => void copy()} data-testid="sandbox-copy">
          {copied ? <IconCheck /> : <IconCopy />}
          {copied ? t('已复制') : t('复制')}
        </Button>
      </div>
      {status === 'failed' && (
        <p role="alert" className="text-sm text-foreground">
          {t('复制失败，请选中下方代码手动复制。')}
        </p>
      )}
      {/* overflow-x-auto 而不是换行：JSX 折行会把缩进读乱 */}
      <pre className="overflow-x-auto rounded-xl border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  )
}
