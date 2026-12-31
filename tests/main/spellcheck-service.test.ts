import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DictionaryStore,
  SpellcheckService,
  getDictionaryPath,
  normalizeDictionaryWords,
  validateDictionaryWord,
  type SpellcheckSessionAdapter
} from '../../src/main/spellcheck'
import type { SpellcheckState } from '../../src/shared/types'

function createMockSession(initialWords: string[] = []): {
  session: SpellcheckSessionAdapter
  words: Set<string>
  enabledCalls: boolean[]
  addedCalls: string[]
  removedCalls: string[]
} {
  const words = new Set<string>(initialWords)
  const enabledCalls: boolean[] = []
  const addedCalls: string[] = []
  const removedCalls: string[] = []

  const session: SpellcheckSessionAdapter = {
    setSpellCheckerEnabled: vi.fn((enable: boolean) => {
      enabledCalls.push(enable)
    }),
    addWordToSpellCheckerDictionary: vi.fn((word: string) => {
      addedCalls.push(word)
      words.add(word)
      return true
    }),
    removeWordFromSpellCheckerDictionary: vi.fn((word: string) => {
      removedCalls.push(word)
      words.delete(word)
      return true
    }),
    listWordsInSpellCheckerDictionary: vi.fn(async () => [...words])
  }

  return { session, words, enabledCalls, addedCalls, removedCalls }
}

describe('validateDictionaryWord & normalizeDictionaryWords', () => {
  it('trims valid words, preserves case, and rejects empty, whitespace, control, or overlong words', () => {
    expect(validateDictionaryWord('  piframe  ')).toEqual({ ok: true, word: 'piframe' })
    expect(validateDictionaryWord("don't")).toEqual({ ok: true, word: "don't" })
    expect(validateDictionaryWord('piframe-ui')).toEqual({ ok: true, word: 'piframe-ui' })
    expect(validateDictionaryWord('PostgreSQL')).toEqual({ ok: true, word: 'PostgreSQL' })

    expect(validateDictionaryWord('   ').ok).toBe(false)
    expect(validateDictionaryWord('two words').ok).toBe(false)
    expect(validateDictionaryWord('bad\nword').ok).toBe(false)
    expect(validateDictionaryWord('bad\u0007word').ok).toBe(false)
    expect(validateDictionaryWord('a'.repeat(129)).ok).toBe(false)
    expect(validateDictionaryWord('a'.repeat(128))).toEqual({ ok: true, word: 'a'.repeat(128) })
  })

  it('deduplicates exact matches and sorts case-insensitively with deterministic tie-break', () => {
    expect(
      normalizeDictionaryWords([
        'zebra',
        'Apple',
        'apple',
        'piframe',
        'Apple',
        '  trimmed  ',
        'invalid two',
        '',
        42,
        null
      ])
    ).toEqual(['Apple', 'apple', 'piframe', 'trimmed', 'zebra'])
  })
})

describe('SpellcheckService', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('seeds dictionary.json from Electron session on first run when file does not exist', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    const { session, enabledCalls } = createMockSession(['Zebra', 'piframe'])
    let enabled = true
    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => enabled,
      setEnabled: (v) => {
        enabled = v
      }
    })

    const state = await service.init()
    expect(enabledCalls).toEqual([true])
    expect(state).toEqual({ enabled: true, words: ['piframe', 'Zebra'] })

    const dictPath = getDictionaryPath(homeDir)
    expect(existsSync(dictPath)).toBe(true)
    expect(JSON.parse(readFileSync(dictPath, 'utf8'))).toEqual({
      version: 1,
      words: ['piframe', 'Zebra']
    })
  })

  it('syncs existing dictionary.json into Electron session on startup without removing unknown OS words', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    new DictionaryStore(homeDir).write(['piframe', 'PostgreSQL'])
    const { session, words, addedCalls, removedCalls } = createMockSession([
      'piframe',
      'SomeOtherOsWord'
    ])

    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {}
    })

    const state = await service.init()
    expect(state.words).toEqual(['piframe', 'PostgreSQL'])
    // Only missing word registered; existing OS words never deleted on startup
    expect(addedCalls).toEqual(['PostgreSQL'])
    expect(removedCalls).toEqual([])
    expect(words.has('SomeOtherOsWord')).toBe(true)
    expect(words.has('PostgreSQL')).toBe(true)
  })

  it('handles corrupt or malformed dictionary.json gracefully without throwing', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    writeFileSync(getDictionaryPath(homeDir), '{ not valid json', 'utf8')
    const { session } = createMockSession()
    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {}
    })

    const state = await service.init()
    expect(state).toEqual({ enabled: true, words: [] })

    writeFileSync(
      getDictionaryPath(homeDir),
      JSON.stringify({ version: 1, words: ['good', 123, 'two words', '  Clean  ', 'good'] }),
      'utf8'
    )
    const service2 = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {}
    })
    const state2 = await service2.init()
    expect(state2.words).toEqual(['Clean', 'good'])
  })

  it('handles rejecting listWordsInSpellCheckerDictionary() and false addWord returns gracefully', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    const session: SpellcheckSessionAdapter = {
      setSpellCheckerEnabled: vi.fn(),
      addWordToSpellCheckerDictionary: vi.fn(() => false),
      removeWordFromSpellCheckerDictionary: vi.fn(() => false),
      listWordsInSpellCheckerDictionary: vi.fn(async () => {
        throw new Error('non-persistent session')
      })
    }

    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {}
    })

    const initState = await service.init()
    expect(initState).toEqual({ enabled: true, words: [] })

    const addRes = service.addWord('piframe')
    expect(addRes.ok).toBe(true)
    expect(addRes.added).toBe(true)
    expect(addRes.state.words).toEqual(['piframe'])
    expect(new DictionaryStore(homeDir).read()).toEqual(['piframe'])
  })

  it('adds, deduplicates, removes words, toggles enabled, persists atomically, and notifies onChanged', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    const { session, addedCalls, removedCalls, enabledCalls } = createMockSession()
    let enabled = true
    const changes: SpellcheckState[] = []
    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => enabled,
      setEnabled: (v) => {
        enabled = v
      },
      onChanged: (next) => changes.push(next)
    })

    await service.init()

    const invalid = service.addWord('bad word')
    expect(invalid.ok).toBe(false)
    expect(invalid.added).toBe(false)
    expect(invalid.error).toBeTruthy()
    expect(changes).toHaveLength(0)

    const added1 = service.addWord('  PostgreSQL ')
    expect(added1).toEqual({
      ok: true,
      added: true,
      word: 'PostgreSQL',
      state: { enabled: true, words: ['PostgreSQL'] }
    })
    expect(addedCalls).toEqual(['PostgreSQL'])
    expect(changes).toHaveLength(1)

    const dup = service.addWord('PostgreSQL')
    expect(dup).toEqual({
      ok: true,
      added: false,
      word: 'PostgreSQL',
      state: { enabled: true, words: ['PostgreSQL'] }
    })
    expect(changes).toHaveLength(1)

    const added2 = service.addWord('piframe')
    expect(added2.state.words).toEqual(['piframe', 'PostgreSQL'])
    expect(changes).toHaveLength(2)

    const afterRemove = service.removeWord('PostgreSQL')
    expect(afterRemove.words).toEqual(['piframe'])
    expect(removedCalls).toEqual(['PostgreSQL'])
    expect(changes).toHaveLength(3)

    // Removing absent word is a no-op
    service.removeWord('missing')
    expect(changes).toHaveLength(3)

    const afterToggle = service.setEnabled(false)
    expect(afterToggle).toEqual({ enabled: false, words: ['piframe'] })
    expect(enabled).toBe(false)
    expect(enabledCalls).toEqual([true, false])
    expect(changes).toHaveLength(4)

    // Re-read from disk to confirm atomic persistence
    expect(new DictionaryStore(homeDir).read()).toEqual(['piframe'])
  })

  it('hydrates existing dictionary.json immediately so early getState/addWord/removeWord before init() resolves never wipe words', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)
    new DictionaryStore(homeDir).write(['existingA', 'existingB'])

    let resolveList!: (words: string[]) => void
    const listPromise = new Promise<string[]>((resolve) => {
      resolveList = resolve
    })
    const session: SpellcheckSessionAdapter = {
      setSpellCheckerEnabled: vi.fn(),
      addWordToSpellCheckerDictionary: vi.fn(() => true),
      removeWordFromSpellCheckerDictionary: vi.fn(() => true),
      listWordsInSpellCheckerDictionary: vi.fn(() => listPromise)
    }

    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {}
    })

    // Before init() even resolves, existing words must already be loaded
    const initPromise = service.init()
    expect(service.getState().words).toEqual(['existingA', 'existingB'])

    // Adding a word mid-init must NOT overwrite existingA/existingB
    const res = service.addWord('earlyWord')
    expect(res.ok).toBe(true)
    expect(res.state.words).toEqual(['earlyWord', 'existingA', 'existingB'])

    // Removing a word mid-init must also work
    service.removeWord('existingA')
    expect(service.getState().words).toEqual(['earlyWord', 'existingB'])

    resolveList(['existingB'])
    const finalState = await initPromise
    expect(finalState.words).toEqual(['earlyWord', 'existingB'])
    expect(new DictionaryStore(homeDir).read()).toEqual(['earlyWord', 'existingB'])
  })

  it('merges words added during first-run init() with seeded Electron words and emits onChanged', async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-spell-'))
    dirs.push(homeDir)

    let resolveList!: (words: string[]) => void
    const listPromise = new Promise<string[]>((resolve) => {
      resolveList = resolve
    })
    const session: SpellcheckSessionAdapter = {
      setSpellCheckerEnabled: vi.fn(),
      addWordToSpellCheckerDictionary: vi.fn(() => true),
      removeWordFromSpellCheckerDictionary: vi.fn(() => true),
      listWordsInSpellCheckerDictionary: vi.fn(() => listPromise)
    }
    const changes: SpellcheckState[] = []
    const service = new SpellcheckService({
      session,
      piframeHomeDir: homeDir,
      getEnabled: () => true,
      setEnabled: () => {},
      onChanged: (next) => changes.push(next)
    })

    const initPromise = service.init()
    service.addWord('addedEarly')
    resolveList(['seededFromOs'])

    const finalState = await initPromise
    expect(finalState.words).toEqual(['addedEarly', 'seededFromOs'])
    expect(new DictionaryStore(homeDir).read()).toEqual(['addedEarly', 'seededFromOs'])
    expect(changes[changes.length - 1]?.words).toEqual(['addedEarly', 'seededFromOs'])
  })
})
