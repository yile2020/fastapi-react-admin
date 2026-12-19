import Taro from '@tarojs/taro'
import { initReactI18next } from 'react-i18next'

import { BASE_LANGUAGE, initI18n, type Language, LANGUAGES, onLanguageChange } from '@admin/i18n'

const KEY = 'admin.language'

/** 初值必须自己传：小程序没有 `localStorage`，`readStoredLanguage()` 会恒定返回中文 */
export function setupI18n() {
  const stored: unknown = Taro.getStorageSync(KEY)
  const lang: Language = LANGUAGES.find((l) => l.value === stored)?.value ?? BASE_LANGUAGE
  initI18n([initReactI18next], lang)
  onLanguageChange((l) => Taro.setStorageSync(KEY, l))
}
