import { existsSync, realpathSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RELOAD_QUERY_PARAM = 'piframe_pi_reload'
const CACHE_BUSTABLE_EXTS = new Set(['.mjs', '.js', '.cjs'])

let hookInstalled = false
let reloadGeneration = 0
const registeredRootPrefixes = new Set<string>()

function ensureTrailingSep(dirPath: string): string {
  return dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`
}

function addRootPrefix(rawPath: string): void {
  const trimmed = rawPath.trim()
  if (!trimmed) return
  let target = path.resolve(trimmed)
  try {
    if (existsSync(target) && statSync(target).isFile()) {
      target = path.dirname(target)
    }
  } catch {
    // Keep resolved path when stat fails.
  }
  registeredRootPrefixes.add(ensureTrailingSep(target))
  try {
    if (existsSync(target)) {
      const real = realpathSync(target)
      registeredRootPrefixes.add(ensureTrailingSep(real))
    }
  } catch {
    // Best-effort symlink canonicalization.
  }
}

function isUnderRegisteredRoot(filePath: string): boolean {
  for (const prefix of registeredRootPrefixes) {
    if (filePath.startsWith(prefix)) {
      return true
    }
  }
  return false
}

/**
 * Installs a process-wide synchronous Node ESM resolve hook (Node >= 22.15) that
 * appends `?piframe_pi_reload=<generation>` to `.mjs`/`.js`/`.cjs` modules under
 * registered Pi extension roots after a resource reload.
 *
 * Without this, `jiti.import(...)` delegates `.mjs` Pi extensions to Node's native
 * `import(fileUrl)`, which V8 caches forever for the lifetime of the Electron process
 * even after npm updates or local rebuilds overwrite the file on disk.
 */
export function ensurePiExtensionReloadHookInstalled(): void {
  if (hookInstalled) return
  hookInstalled = true
  if (typeof registerHooks !== 'function') return

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      if (
        reloadGeneration === 0 ||
        !resolved.url ||
        !resolved.url.startsWith('file://') ||
        resolved.url.includes('?') ||
        resolved.url.includes('#')
      ) {
        return resolved
      }

      let filePath: string
      try {
        filePath = fileURLToPath(resolved.url)
      } catch {
        return resolved
      }

      const ext = path.extname(filePath).toLowerCase()
      if (!CACHE_BUSTABLE_EXTS.has(ext)) {
        return resolved
      }

      if (isUnderRegisteredRoot(filePath)) {
        return {
          ...resolved,
          url: `${resolved.url}?${RELOAD_QUERY_PARAM}=${reloadGeneration}`
        }
      }

      return resolved
    }
  })
}

/** Registers directories (or file paths whose parent dir is registered) eligible for reload cache-busting. */
export function registerPiExtensionReloadRoots(paths: Iterable<string | null | undefined>): void {
  for (const candidate of paths) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      addRootPrefix(candidate)
    }
  }
}

/** Increments the ESM cache-busting generation so subsequent Pi extension reloads read fresh code from disk. */
export function bumpPiExtensionReloadGeneration(): number {
  ensurePiExtensionReloadHookInstalled()
  reloadGeneration += 1
  return reloadGeneration
}
