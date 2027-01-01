/**
 * Atomic plain-JSON persistence for the global piframe custom dictionary
 * (`~/.piframe/dictionary.json`, honoring `PIFRAME_HOME`).
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolvePiframeHomeDir } from '../project/piframe-store'

const DICTIONARY_FILENAME = 'dictionary.json'
const MAX_WORD_LENGTH = 128

export type WordValidationResult =
  | { ok: true; word: string }
  | { ok: false; error: string }

interface PersistedDictionaryFile {
  version: 1
  words: string[]
}

export function getDictionaryPath(piframeHomeDir?: string): string {
  return path.join(resolvePiframeHomeDir(piframeHomeDir), DICTIONARY_FILENAME)
}

export function validateDictionaryWord(raw: string): WordValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Word must be text.' }
  }
  const word = raw.trim()
  if (word.length === 0) {
    return { ok: false, error: 'Word cannot be empty.' }
  }
  if (/\s/.test(word)) {
    return { ok: false, error: 'Enter a single word without spaces.' }
  }
  if (/\p{Cc}/u.test(word)) {
    return { ok: false, error: 'Word contains invalid control characters.' }
  }
  if (word.length > MAX_WORD_LENGTH) {
    return { ok: false, error: 'Word is too long.' }
  }
  return { ok: true, word }
}

export function compareDictionaryWords(a: string, b: string): number {
  const cmp = a.localeCompare(b, undefined, { sensitivity: 'base' })
  if (cmp !== 0) return cmp
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function normalizeDictionaryWords(words: readonly unknown[]): string[] {
  const seen = new Set<string>()
  for (const raw of words) {
    if (typeof raw !== 'string') continue
    const validated = validateDictionaryWord(raw)
    if (validated.ok) {
      seen.add(validated.word)
    }
  }
  return [...seen].sort(compareDictionaryWords)
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, filePath)
}

export class DictionaryStore {
  private readonly filePath: string

  constructor(piframeHomeDir?: string) {
    this.filePath = getDictionaryPath(piframeHomeDir)
  }

  getPath(): string {
    return this.filePath
  }

  exists(): boolean {
    return existsSync(this.filePath)
  }

  read(): string[] {
    if (!existsSync(this.filePath)) return []
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return []
      }
      const words = (parsed as { words?: unknown }).words
      if (!Array.isArray(words)) return []
      return normalizeDictionaryWords(words)
    } catch {
      return []
    }
  }

  write(words: readonly string[]): string[] {
    const normalized = normalizeDictionaryWords(words)
    const payload: PersistedDictionaryFile = {
      version: 1,
      words: normalized
    }
    writeJsonAtomic(this.filePath, payload)
    return normalized
  }
}
