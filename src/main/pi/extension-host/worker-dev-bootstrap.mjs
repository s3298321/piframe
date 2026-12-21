/**
 * Development / Vitest bootstrapper for `worker.ts`.
 * Uses `jiti` (already installed alongside `@earendil-works/pi-coding-agent`) to execute
 * `worker.ts` directly without requiring a prior `npm run build`.
 */

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createJiti } from 'jiti'

const __dirname = dirname(fileURLToPath(import.meta.url))
const workerTs = join(__dirname, 'worker.ts')

const jiti = createJiti(import.meta.url, { interopDefault: true })
await jiti.import(workerTs)
