import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default defineConfig([
  globalIgnores(['dist', 'release/']),
  {
    files: ['{src,catalog}/**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { globals: { ...globals.browser, process: 'readonly' } },
  },
  {
    // 构建配置和测试跑在 Node 里
    files: ['config/**/*.js', '*.config.{js,mjs}', 'tests/**/*.mjs', 'scripts/release-weapp.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
])
