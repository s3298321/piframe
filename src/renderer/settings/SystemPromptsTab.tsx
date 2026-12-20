import { useEffect, useRef, useState, type JSX } from 'react'
import {
  DEFAULT_SYSTEM_PROMPTS,
  MAX_SYSTEM_PROMPT_LENGTH,
  SYSTEM_PROMPT_KEYS,
  type SystemPromptKey
} from '@shared/prompts'
import type { SystemPrompts, VaultSettings } from '@shared/types'
import ActionButton from '../components/ActionButton'
import SettingsDisclosure from './SettingsDisclosure'

const FIELDS: Record<SystemPromptKey, { label: string; description: string; rows: number }> = {
  chat: {
    label: 'Chat instructions',
    description:
      'System instructions for regular chat sessions (also used by the background agent during voice delegation).',
    rows: 10
  },
  voice: {
    label: 'Voice mode instructions',
    description:
      'System instructions for the live full-duplex voice model. In-context files and recent chat turns are appended automatically at runtime.',
    rows: 10
  },
  title: {
    label: 'Tab title generation',
    description:
      'System instructions for generating short titles for new chat tabs after the first message.',
    rows: 6
  }
}

export interface SystemPromptsTabProps {
  vaultPath: string | null
  settings: VaultSettings | null
  onUpdateSettings: (patch: Partial<VaultSettings>) => Promise<void>
}

function promptsEqual(a: Readonly<SystemPrompts>, b: Readonly<SystemPrompts>): boolean {
  return SYSTEM_PROMPT_KEYS.every((key) => a[key] === b[key])
}

export default function SystemPromptsTab({
  vaultPath,
  settings,
  onUpdateSettings
}: SystemPromptsTabProps): JSX.Element {
  const stored = settings?.systemPrompts ?? DEFAULT_SYSTEM_PROMPTS
  const [draft, setDraft] = useState<SystemPrompts>(() => ({ ...stored }))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const prevVaultPathRef = useRef(vaultPath)
  const prevStoredRef = useRef<SystemPrompts>({ ...stored })

  useEffect(() => {
    const vaultChanged = prevVaultPathRef.current !== vaultPath
    const storedChanged = !promptsEqual(prevStoredRef.current, stored)
    const wasDirty = !promptsEqual(draft, prevStoredRef.current)

    prevVaultPathRef.current = vaultPath
    prevStoredRef.current = { ...stored }

    if (vaultChanged) {
      setDraft({ ...stored })
      setSaved(false)
      setError(null)
    } else if (storedChanged && !wasDirty) {
      setDraft({ ...stored })
    }
  }, [vaultPath, stored, draft])

  const dirty = !promptsEqual(draft, stored)
  const valid = SYSTEM_PROMPT_KEYS.every((key) => {
    const trimmed = draft[key].trim()
    return trimmed.length > 0 && trimmed.length <= MAX_SYSTEM_PROMPT_LENGTH
  })

  const save = async (): Promise<void> => {
    if (!settings || busy || !valid || !dirty) return
    setBusy(true)
    setError(null)
    setSaved(false)
    const nextPrompts: SystemPrompts = {
      chat: draft.chat.trim(),
      voice: draft.voice.trim(),
      title: draft.title.trim()
    }
    try {
      await onUpdateSettings({ systemPrompts: nextPrompts })
      setDraft(nextPrompts)
      setSaved(true)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>System Prompts</h3>
      <p className="settings-modal-lead">
        Customize the system instructions used for chats, voice mode, and tab title generation in
        this vault.
      </p>

      {!settings ? (
        <div className="settings-card">
          <p className="meta" style={{ margin: 0 }}>
            Open a vault to configure system prompts.
          </p>
        </div>
      ) : (
        <section className="settings-card settings-prompts-card">
          {SYSTEM_PROMPT_KEYS.map((key) => (
            <SettingsDisclosure
              key={key}
              title={FIELDS[key].label}
              className="settings-system-prompt"
              defaultExpanded={key === 'chat'}
            >
              <p className="meta" id={`system-prompt-${key}-help`}>
                {FIELDS[key].description}
              </p>
              <label>
                <span className="sr-only">{FIELDS[key].label}</span>
                <textarea
                  className="settings-key"
                  data-system-prompt={key}
                  aria-describedby={`system-prompt-${key}-help`}
                  value={draft[key]}
                  rows={FIELDS[key].rows}
                  maxLength={MAX_SYSTEM_PROMPT_LENGTH}
                  disabled={busy}
                  onChange={(event) => {
                    setDraft({ ...draft, [key]: event.target.value })
                    setSaved(false)
                    setError(null)
                  }}
                />
              </label>
              <div className="actions">
                <ActionButton
                  icon="reset"
                  className="secondary"
                  disabled={busy || draft[key] === DEFAULT_SYSTEM_PROMPTS[key]}
                  onClick={() => {
                    setDraft({ ...draft, [key]: DEFAULT_SYSTEM_PROMPTS[key] })
                    setSaved(false)
                    setError(null)
                  }}
                >
                  Restore default
                </ActionButton>
                <span className="meta">
                  {draft[key].length.toLocaleString()} /{' '}
                  {MAX_SYSTEM_PROMPT_LENGTH.toLocaleString()} characters
                </span>
              </div>
            </SettingsDisclosure>
          ))}

          {!valid && (
            <p className="import-note error">
              Each prompt needs text. Use Restore default to reset a prompt.
            </p>
          )}

          <div className="actions settings-prompts-footer">
            <ActionButton
              icon="save"
              className="settings-save-prompts"
              disabled={busy || !dirty || !valid}
              onClick={() => void save()}
            >
              Save prompts
            </ActionButton>
            <ActionButton
              icon="close"
              className="secondary"
              disabled={busy || !dirty}
              onClick={() => {
                setDraft({ ...stored })
                setSaved(false)
                setError(null)
              }}
            >
              Discard changes
            </ActionButton>
          </div>

          {saved && (
            <p className="import-note" role="status">
              System prompts saved.
            </p>
          )}
          {error && (
            <p className="import-note error" role="alert">
              {error}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
