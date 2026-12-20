import { useEffect, useState } from 'react'

/** Keeps per-tab composer drafts in memory and persists the active vault draft across reloads. */
export function useComposerDraft(tab: string | null, storageKey?: string) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [initial] = useState(() => {
    try {
      return storageKey ? localStorage.getItem(`${storageKey}:composer`) ?? '' : ''
    } catch {
      return ''
    }
  })
  const [firstTab, setFirstTab] = useState(tab)
  if (tab && !firstTab) setFirstTab(tab)
  const text = tab ? drafts[tab] ?? (tab === firstTab ? initial : '') : ''

  useEffect(() => {
    if (tab && storageKey) {
      try {
        localStorage.setItem(`${storageKey}:composer`, text)
      } catch {
        // Optional persistence.
      }
    }
  }, [storageKey, tab, text])

  function setText(value: string | ((previous: string) => string)): void {
    if (!tab) return
    setDrafts((previous) => ({
      ...previous,
      [tab]: typeof value === 'function' ? value(previous[tab] ?? text) : value
    }))
  }

  return [text, setText] as const
}
