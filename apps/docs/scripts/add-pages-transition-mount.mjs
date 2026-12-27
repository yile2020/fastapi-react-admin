// One legacy-base artifact works at both ingress paths while the binding changes.
// Copy the full tree so links, Pagefind, reports and assets also work on the custom host.
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const entries = readdirSync(dist)
const prefix = 'fastapi-react-admin'
if (entries.includes(prefix)) throw new Error('The transition mount already exists')
mkdirSync(join(dist, prefix))
for (const entry of entries) {
  cpSync(join(dist, entry), join(dist, prefix, entry), { recursive: true })
}
