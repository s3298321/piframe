import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

function resolveClosestReal(target: string): string | null {
  let current = resolve(target)
  const tail: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return null
    tail.unshift(basename(current))
    current = parent
  }
  try {
    return resolve(realpathSync(current), ...tail)
  } catch {
    return null
  }
}

/** Returns the real file path inside `root`, or null if it escapes or is not a file. */
export function resolveInside(root: string, relPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(relPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null

  const candidate = resolve(join(root, decoded))
  if (!existsSync(root) || !existsSync(candidate)) return null

  const realRoot = realpathSync(root)
  const real = realpathSync(candidate)
  if (real !== realRoot && !real.startsWith(realRoot + sep)) return null
  if (!statSync(real).isFile()) return null
  return real
}

/** Directory-safe containment resolving symlinks as far up the chain as currently exists. */
export function isInside(root: string, candidate: string): boolean {
  if (!root || root.includes('\0') || candidate.includes('\0')) return false

  const realRoot = resolveClosestReal(root)
  const resolved = resolveClosestReal(candidate)
  if (!realRoot || !resolved) return false

  return resolved === realRoot || resolved.startsWith(realRoot + sep)
}
