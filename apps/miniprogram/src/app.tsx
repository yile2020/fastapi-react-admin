import { QueryClientProvider } from '@tanstack/react-query'
import type { PropsWithChildren } from 'react'

import { setupI18n } from '@/lib/i18n'
import { queryClient } from '@/lib/query'
import { startSession } from '@/lib/session'

// 公共组件的样式只在这里引、顺序固定。写在各组件里的话，每个页面引组件的先后不同，
// 小程序把它们合成一个文件时顺序就乱了：同权重的规则谁赢看运气，而且只是一条警告
import './mobile-tokens.css'
import './app.css'
import './components/icons.css'
import './components/ui.css'
import './components/toast'
import './components/grouped.css'
import './components/brand-top.css'
import './components/screen.css'
import './components/notice.css'
import './components/rich-text.css'
import './components/workflow.css'
import './components/workflow-form.css'

setupI18n()
startSession()

export default function App({ children }: PropsWithChildren) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}
