import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import type { SpellcheckState } from '@shared/types'
import {
  Button,
  IconButton,
  Input,
  SettingsDivider,
  SettingsHeader,
  SettingsSection,
  SettingsStack,
  Switch
} from '@piframe/ui/react'

const EMPTY_STATE: SpellcheckState = { enabled: true, words: [] }

function formatWordCount(count: number): string {
  return `${count} ${count === 1 ? 'word' : 'words'}`
}

export default function DictionarySettingsTab(): JSX.Element {
  const [state, setState] = useState<SpellcheckState>(EMPTY_STATE)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [wordDraft, setWordDraft] = useState('')
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let receivedLiveUpdate = false
    const api = window.piframe?.spellcheck
    if (!api || typeof api.getState !== 'function') {
      setLoading(false)
      return undefined
    }

    const unsub =
      typeof api.onChanged === 'function'
        ? api.onChanged((next) => {
            if (!active) return
            receivedLiveUpdate = true
            setState(next)
            setLoading(false)
          })
        : undefined

    void api
      .getState()
      .then((next) => {
        if (!active || receivedLiveUpdate) return
        setState(next)
      })
      .catch((err: unknown) => {
        if (!active || receivedLiveUpdate) return
        setError((err as Error)?.message ?? 'Failed to load dictionary.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
      unsub?.()
    }
  }, [])

  const handleToggleEnabled = useCallback(async (checked: boolean): Promise<void> => {
    const api = window.piframe?.spellcheck
    if (!api || typeof api.setEnabled !== 'function') return
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const next = await api.setEnabled(checked)
      setState(next)
    } catch (err) {
      setError((err as Error)?.message ?? 'Failed to update spellcheck setting.')
    } finally {
      setBusy(false)
    }
  }, [])

  const handleAddSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault()
      const api = window.piframe?.spellcheck
      if (!api || typeof api.addWord !== 'function') return
      const trimmed = wordDraft.trim()
      if (!trimmed) return

      setError(null)
      setNotice(null)
      setBusy(true)
      try {
        const result = await api.addWord(trimmed)
        setState(result.state)
        if (!result.ok) {
          setError(result.error ?? 'Could not add word.')
          return
        }
        if (!result.added) {
          setNotice(`“${result.word ?? trimmed}” is already in your dictionary.`)
          return
        }
        setWordDraft('')
      } catch (err) {
        setError((err as Error)?.message ?? 'Failed to add word.')
      } finally {
        setBusy(false)
      }
    },
    [wordDraft]
  )

  const handleRemoveWord = useCallback(async (word: string): Promise<void> => {
    const api = window.piframe?.spellcheck
    if (!api || typeof api.removeWord !== 'function') return
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const next = await api.removeWord(word)
      setState(next)
    } catch (err) {
      setError((err as Error)?.message ?? 'Failed to remove word.')
    } finally {
      setBusy(false)
    }
  }, [])

  const filteredWords = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) return state.words
    return state.words.filter((word) => word.toLowerCase().includes(needle))
  }, [state.words, filter])

  return (
    <SettingsStack>
      <SettingsHeader
        title="Dictionary"
        lead="Global spellcheck and custom words shared across all projects."
      />

      <SettingsSection>
        <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
          <div style={{ flex: '1 1 0', minWidth: 0 }}>
            <div className="settings-card-title-row">
              <strong>Spellcheck</strong>
            </div>
            <p className="meta" style={{ margin: '0.15rem 0 0' }}>
              Underline misspelled words in prose editors and chat, and show corrections on
              right-click.
            </p>
          </div>
          <Switch
            checked={state.enabled}
            disabled={loading || busy}
            aria-label="Spellcheck"
            onCheckedChange={(checked) => void handleToggleEnabled(checked)}
          />
        </div>
      </SettingsSection>

      <SettingsDivider />

      <SettingsSection>
        <div className="settings-row-between">
          <div className="settings-card-title-row">
            <strong>Custom Dictionary</strong>
          </div>
          <span className="meta">{formatWordCount(state.words.length)}</span>
        </div>

        <form className="dictionary-add-form" onSubmit={(e) => void handleAddSubmit(e)}>
          <Input
            type="text"
            aria-label="Add word to custom dictionary"
            placeholder="Add a word…"
            value={wordDraft}
            disabled={loading || busy}
            spellCheck={false}
            onChange={(e) => {
              setWordDraft(e.target.value)
              if (error) setError(null)
              if (notice) setNotice(null)
            }}
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={loading || busy || wordDraft.trim().length === 0}
          >
            Add
          </Button>
        </form>

        {error && (
          <p className="dictionary-feedback dictionary-feedback-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="dictionary-feedback dictionary-feedback-notice" role="status">
            {notice}
          </p>
        )}

        {state.words.length > 0 && (
          <div className="dictionary-filter-input">
            <Input
              type="text"
              aria-label="Filter custom dictionary words"
              placeholder="Filter words…"
              value={filter}
              spellCheck={false}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        )}

        {loading ? (
          <p className="meta" style={{ margin: 0 }}>
            Loading…
          </p>
        ) : state.words.length === 0 ? (
          <p className="meta" style={{ margin: 0 }}>
            No custom words added yet. Right-click a misspelled word or add one above.
          </p>
        ) : filteredWords.length === 0 ? (
          <p className="meta" style={{ margin: 0 }}>
            No saved words match “{filter.trim()}”.
          </p>
        ) : (
          <div className="dictionary-word-list" role="list" aria-label="Custom dictionary words">
            {filteredWords.map((word) => (
              <div key={word} className="dictionary-word-row" role="listitem">
                <span className="dictionary-word-label">{word}</span>
                <IconButton
                  icon="trash"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Remove ${word}`}
                  tooltip={`Remove ${word}`}
                  onClick={() => void handleRemoveWord(word)}
                />
              </div>
            ))}
          </div>
        )}
      </SettingsSection>
    </SettingsStack>
  )
}
