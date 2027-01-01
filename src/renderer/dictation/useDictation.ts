/**
 * React hook wrapping Dictation for the side-chat composer.
 * Preserves existing typed draft text by appending dictated speech cleanly.
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  createWindowDictationTransport,
  Dictation,
  type DictationPhase,
  type DictationTransport
} from './dictation'

const DEFAULT_DRAFT_LIMIT = 16_000

export interface UseDictationOptions {
  enabled: boolean
  scope: string | null
  draft: string
  setDraft: (text: string) => void
  field: RefObject<HTMLTextAreaElement | null>
  limit?: number
  transport?: DictationTransport
}

export interface DictationState {
  phase: DictationPhase
  speaking: boolean
  notice: string
  clearNotice: () => void
  start: () => void
  stop: () => void
  toggle: () => void
  locked: () => boolean
}

/** Joins a pre-existing composer draft with dictated text, adding a single space if needed. */
export function appendDictatedText(baseDraft: string, dictated: string, limit: number): string {
  if (!dictated) return baseDraft.slice(0, limit)
  if (!baseDraft) return dictated.slice(0, limit)
  const separator = /\s$/.test(baseDraft) ? '' : ' '
  return `${baseDraft}${separator}${dictated}`.slice(0, limit)
}

/** Manages live microphone dictation lifecycle, draft appending, focus restoration, and teardown. */
export function useDictation({
  enabled,
  scope,
  draft,
  setDraft,
  field,
  limit = DEFAULT_DRAFT_LIMIT,
  transport
}: UseDictationOptions): DictationState {
  const resolvedTransport = useMemo(
    () => transport ?? createWindowDictationTransport(),
    [transport]
  )

  const sessionRef = useRef<Dictation | null>(null)
  const focusAtEndRef = useRef(false)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const setDraftRef = useRef(setDraft)
  setDraftRef.current = setDraft

  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [speaking, setSpeaking] = useState(false)
  const [notice, setNotice] = useState('')

  const cancel = useCallback((): void => {
    focusAtEndRef.current = false
    const previous = sessionRef.current
    sessionRef.current = null
    previous?.close()
    setPhase('idle')
    setSpeaking(false)
    setNotice('')
  }, [])

  useLayoutEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.hidden) cancel()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', cancel)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [enabled, scope, cancel])

  useLayoutEffect(() => {
    if (phase === 'idle') return
    const input = field.current
    if (input) {
      input.scrollTop = input.scrollHeight
    }
  }, [phase, draft, field])

  useLayoutEffect(() => {
    if (phase !== 'idle' || !focusAtEndRef.current) return
    focusAtEndRef.current = false
    const input = field.current
    if (input) {
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
      input.scrollTop = input.scrollHeight
    }
  }, [phase, field])

  const start = useCallback((): void => {
    if (!enabled || !scope || sessionRef.current || document.hidden) return
    if (window.isSecureContext === false || !navigator.mediaDevices?.getUserMedia) {
      setNotice('Microphone access requires a supported browser on HTTPS or localhost.')
      return
    }

    const baseDraft = draftRef.current
    const prefixLength = baseDraft
      ? baseDraft.length + (/\s$/.test(baseDraft) ? 0 : 1)
      : 0
    const remainingLimit = Math.max(0, limit - prefixLength)
    if (remainingLimit === 0) {
      setNotice('Draft is at the character limit.')
      return
    }

    setNotice('')
    const current = new Dictation(resolvedTransport, remainingLimit, {
      phase: setPhase,
      draft: (dictated) => {
        setDraftRef.current(appendDictatedText(baseDraft, dictated, limit))
      },
      speech: setSpeaking,
      done: (status) => {
        if (sessionRef.current !== current) return
        sessionRef.current = null
        focusAtEndRef.current = true
        setPhase('idle')
        setSpeaking(false)
        setNotice(status)
      }
    })
    sessionRef.current = current
    void current.start()
  }, [enabled, scope, limit, resolvedTransport])

  const stop = useCallback((): void => {
    sessionRef.current?.stop()
  }, [])

  const toggle = useCallback((): void => {
    if (sessionRef.current) {
      sessionRef.current.stop()
    } else {
      start()
    }
  }, [start])

  const clearNotice = useCallback((): void => {
    setNotice('')
  }, [])

  const locked = useCallback((): boolean => sessionRef.current !== null, [])

  return {
    phase,
    speaking,
    notice,
    clearNotice,
    start,
    stop,
    toggle,
    locked
  }
}
