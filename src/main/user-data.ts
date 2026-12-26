import { mkdirSync } from 'node:fs'
import path from 'node:path'

export const PIFRAME_USER_DATA_DIR_ENV = 'PIFRAME_USER_DATA_DIR'

export interface ElectronUserDataApp {
  setPath: (name: 'userData', value: string) => void
}

/**
 * Redirects Electron's `userData` directory when `PIFRAME_USER_DATA_DIR` is set.
 * Must be called before `app.whenReady()`.
 */
export function applyCustomUserDataDir(
  appLike: ElectronUserDataApp,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const raw = env[PIFRAME_USER_DATA_DIR_ENV]?.trim()
  if (!raw) return null
  const resolved = path.resolve(raw)
  mkdirSync(resolved, { recursive: true })
  appLike.setPath('userData', resolved)
  return resolved
}
