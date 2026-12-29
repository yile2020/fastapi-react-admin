import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { uniwind } from 'uniwind/vite'
import { defineConfig } from 'vite'

const local = (path) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  base: './',
  plugins: [
    tailwindcss(),
    uniwind({ cssEntryFile: './preview.css', dtsFile: './node_modules/.preview-uniwind.d.ts' }),
  ],
  define: { __DEV__: 'false', global: 'globalThis' },
  resolve: {
    dedupe: ['react', 'react-dom', 'react-native-web', 'uniwind'],
    extensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json', '.mjs'],
    alias: [
      { find: /^@\/lib\/(workflow|attachments)$/, replacement: local('./fixtures.js') },
      { find: '@', replacement: local('../src') },
    ],
  },
  build: { rolldownOptions: { moduleTypes: { '.mjs': 'jsx', '.js': 'jsx' } } },
})
