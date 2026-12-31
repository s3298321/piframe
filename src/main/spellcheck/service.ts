/**
 * Main-process spellcheck and global custom dictionary service.
 * Synchronizes `~/.piframe/dictionary.json` and global `spellcheckEnabled`
 * with Electron's session spellchecker.
 */

import type { SpellcheckAddWordResult, SpellcheckState } from '../../shared/types'
import { DictionaryStore, normalizeDictionaryWords, validateDictionaryWord } from './store'

export interface SpellcheckSessionAdapter {
  setSpellCheckerEnabled(enable: boolean): void
  addWordToSpellCheckerDictionary(word: string): boolean
  removeWordFromSpellCheckerDictionary(word: string): boolean
  listWordsInSpellCheckerDictionary(): Promise<string[]>
}

export interface SpellcheckServiceOptions {
  session: SpellcheckSessionAdapter
  piframeHomeDir?: string
  getEnabled: () => boolean
  setEnabled: (enabled: boolean) => void
  onChanged?: (state: SpellcheckState) => void
}

export class SpellcheckService {
  private readonly session: SpellcheckSessionAdapter
  private readonly store: DictionaryStore
  private readonly getEnabledPref: () => boolean
  private readonly setEnabledPref: (enabled: boolean) => void
  private readonly onChanged?: (state: SpellcheckState) => void
  private readonly existedAtBoot: boolean
  private words: string[] = []

  constructor(options: SpellcheckServiceOptions) {
    this.session = options.session
    this.store = new DictionaryStore(options.piframeHomeDir)
    this.getEnabledPref = options.getEnabled
    this.setEnabledPref = options.setEnabled
    this.onChanged = options.onChanged
    this.existedAtBoot = this.store.exists()
    this.words = this.existedAtBoot ? this.store.read() : []
  }

  async init(): Promise<SpellcheckState> {
    const enabled = Boolean(this.getEnabledPref())
    try {
      this.session.setSpellCheckerEnabled(enabled)
    } catch {
      // Ignore session errors in restricted/test environments.
    }

    let sessionWords: string[] = []
    try {
      const listed = await this.session.listWordsInSpellCheckerDictionary()
      if (Array.isArray(listed)) {
        sessionWords = normalizeDictionaryWords(listed)
      }
    } catch {
      sessionWords = []
    }

    const sessionSet = new Set(sessionWords)

    if (!this.existedAtBoot) {
      const merged = normalizeDictionaryWords([...sessionWords, ...this.words])
      const changed =
        merged.length !== this.words.length || merged.some((w, idx) => w !== this.words[idx])
      if (merged.length > 0 && (!this.store.exists() || changed)) {
        this.words = this.store.write(merged)
      } else {
        this.words = merged
      }
      if (changed) {
        this.onChanged?.(this.getState())
      }
    }

    for (const word of this.words) {
      if (!sessionSet.has(word)) {
        try {
          this.session.addWordToSpellCheckerDictionary(word)
        } catch {
          // Best-effort sync for non-persistent sessions.
        }
      }
    }

    return this.getState()
  }

  getState(): SpellcheckState {
    return {
      enabled: Boolean(this.getEnabledPref()),
      words: [...this.words]
    }
  }

  setEnabled(enabled: boolean): SpellcheckState {
    const next = Boolean(enabled)
    this.setEnabledPref(next)
    try {
      this.session.setSpellCheckerEnabled(next)
    } catch {
      // Ignore session errors in restricted/test environments.
    }
    const state = this.getState()
    this.onChanged?.(state)
    return state
  }

  syncEnabledFromSettings(): SpellcheckState {
    const next = Boolean(this.getEnabledPref())
    try {
      this.session.setSpellCheckerEnabled(next)
    } catch {
      // Ignore session errors.
    }
    const state = this.getState()
    this.onChanged?.(state)
    return state
  }

  addWord(rawWord: string): SpellcheckAddWordResult {
    const validated = validateDictionaryWord(rawWord)
    if (!validated.ok) {
      return {
        ok: false,
        added: false,
        error: validated.error,
        state: this.getState()
      }
    }

    const { word } = validated
    if (this.words.includes(word)) {
      try {
        this.session.addWordToSpellCheckerDictionary(word)
      } catch {
        // Best-effort defensive sync.
      }
      return {
        ok: true,
        added: false,
        word,
        state: this.getState()
      }
    }

    this.words = this.store.write([...this.words, word])
    try {
      this.session.addWordToSpellCheckerDictionary(word)
    } catch {
      // Still persisted in dictionary.json even if session is non-persistent.
    }
    const state = this.getState()
    this.onChanged?.(state)
    return {
      ok: true,
      added: true,
      word,
      state
    }
  }

  removeWord(word: string): SpellcheckState {
    if (!this.words.includes(word)) {
      return this.getState()
    }
    const nextWords = this.words.filter((entry) => entry !== word)
    this.words = this.store.write(nextWords)
    try {
      this.session.removeWordFromSpellCheckerDictionary(word)
    } catch {
      // Best-effort sync.
    }
    const state = this.getState()
    this.onChanged?.(state)
    return state
  }
}
