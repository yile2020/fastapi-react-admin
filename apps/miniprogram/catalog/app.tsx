import type { PropsWithChildren } from 'react'
import { initReactI18next } from 'react-i18next'

import { initI18n } from '@admin/i18n'

import '@/mobile-tokens.css'
import '@/app.css'
import '@/components/icons.css'
import '@/components/ui.css'
import '@/components/grouped.css'
import './demo.css'

initI18n([initReactI18next], 'zh-CN')

export default function Catalog({ children }: PropsWithChildren) {
  return children
}
