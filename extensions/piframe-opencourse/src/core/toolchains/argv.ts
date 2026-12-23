/** Safe command tokenization for course-declared test commands (no shell metacharacters). */
export const SHELL_METACHARACTERS = /[|;&$><`"'\\(){}[\]*?~!#\n\r]/

export type Refusal = { ok: false; reason: string }

export function tokenizeCommand(command: string): { ok: true; tokens: string[] } | Refusal {
  const trimmed = command.trim()
  if (!trimmed) return { ok: false, reason: 'empty test command' }
  if (SHELL_METACHARACTERS.test(trimmed)) return { ok: false, reason: 'contains shell syntax' }
  return { ok: true, tokens: trimmed.split(/\s+/) }
}

const ALLOWED_FLAG =
  /^-(?:std=[a-z0-9+]+|W[A-Za-z0-9=,_-]*|f[A-Za-z0-9=,_-]+|g[0-9]?|O[0-3sz]?|D[A-Za-z_][A-Za-z0-9_]*(?:=[A-Za-z0-9_.-]+)?|pedantic(?:-errors)?)$/

export function safeFlags(flags: readonly string[]): { ok: true; flags: string[] } | Refusal {
  for (const flag of flags) {
    if (SHELL_METACHARACTERS.test(flag) || flag.includes('/')) {
      return { ok: false, reason: `unsafe flag ${JSON.stringify(flag)}` }
    }
    if (!ALLOWED_FLAG.test(flag)) {
      return { ok: false, reason: `flag not allowed in-app: ${JSON.stringify(flag)}` }
    }
  }
  return { ok: true, flags: [...flags] }
}
