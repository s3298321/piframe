import { useEffect, useState } from 'react'

export interface ComposerDraftMigration {
  from: string
  to: string
}

function persistKeyForTab(storageKey: string | undefined, tab: string | null): string | null {
  if (!storageKey || !tab || tab.startsWith('draft:')) return null
  return `${storageKey}:composer:${tab}`
}

function readPersistedDraft(key: string | null): string {
  if (!key) return ''
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

/** Keeps per-tab composer drafts in memory and persists drafts per session across reloads. */
export function useComposerDraft(
  tab: string | null,
  storageKey?: string,
  migration?: ComposerDraftMigration | null
) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const migratedText =
    tab && migration && migration.to === tab && migration.from !== tab
      ? drafts[migration.from]
      : undefined

  useEffect(() => {
    if (!tab || !migration || migration.to !== tab || migration.from === tab) return
    setDrafts((previous) => {
      const source = previous[migration.from]
      if (!source) return previous
      const next = { ...previous }
      delete next[migration.from]
      if (!next[migration.to]) next[migration.to] = source
      return next
    })
  }, [tab, migration])

  const key = persistKeyForTab(storageKey, tab)
  const text = tab ? (drafts[tab] ?? migratedText ?? readPersistedDraft(key)) : ''

  useEffect(() => {
    if (!key) return
    try {
      if (text) localStorage.setItem(key, text)
      else localStorage.removeItem(key)
    } catch {
      // Optional persistence.
    }
  }, [key, text])

  function setText(value: string | ((previous: string) => string), target = tab): void {
    if (!target) return
    setDrafts((previous) => {
      const current =
        previous[target] ??
        (migration && migration.to === target && migration.from !== target
          ? previous[migration.from]
          : undefined) ??
        readPersistedDraft(persistKeyForTab(storageKey, target))
      const nextValue = typeof value === 'function' ? value(current) : value
      const next: Record<string, string> = {
        ...previous,
        [target]: nextValue
      }
      if (migration && migration.to === target && migration.from !== target && migration.from in next) {
        delete next[migration.from]
      }
      return next
    })
  }

  return [text, setText] as const
}
