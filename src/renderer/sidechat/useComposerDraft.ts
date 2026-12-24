import { useEffect, useState } from 'react'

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
export function useComposerDraft(tab: string | null, storageKey?: string) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const key = persistKeyForTab(storageKey, tab)
  const text = tab ? (drafts[tab] ?? readPersistedDraft(key)) : ''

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
    setDrafts((previous) => ({
      ...previous,
      [target]: typeof value === 'function'
        ? value(previous[target] ?? readPersistedDraft(persistKeyForTab(storageKey, target)))
        : value
    }))
  }

  return [text, setText] as const
}
