import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatAttachment,
  ChatQuote,
  PendingUserQuestions,
  PiChatMessage,
  PiModelInfo,
  PiProviderInfo,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiThinkingLevel,
  PiToolActivity,
  UserQuestionAnswers,
  UserQuestionProgress,
  UserQuestionStep,
  VoiceProviderInfo
} from '@shared/types'
import { isSessionActiveStatus, sessionOrderTimestamp } from './sessionListUtils'

function sortSessions(list: PiSessionSummary[]): PiSessionSummary[] {
  return [...list].sort((a, b) => {
    const diff = sessionOrderTimestamp(b) - sessionOrderTimestamp(a)
    if (diff !== 0) return diff
    return b.createdAt - a.createdAt
  })
}

/** Flush buffered streaming deltas every 100ms — smooth as typing without per-token React churn. */
const TICK_MS = 100
const DRAFT_PREFIX = 'draft:'
const OPTIMISTIC_PREFIX = 'optimistic:'
let draftCounter = 0
let optimisticCounter = 0

export const isDraftSession = (id: string | null | undefined): boolean => Boolean(id?.startsWith(DRAFT_PREFIX))

export interface PiChatState {
  sessions: PiSessionSummary[]
  activeId: string | null
  activeSession: PiSessionSummary | null
  messages: PiChatMessage[]
  streamingText: string | null
  streamingThinking: string | null
  liveTools: PiToolActivity[]
  pendingQuestions: PendingUserQuestions | null
  busy: ReadonlySet<string>
  streaming: boolean
  providers: PiProviderInfo[]
  models: PiModelInfo[]
  voiceProviders: VoiceProviderInfo[]
  loading: boolean
  error: string | null
  openSession: (id: string) => void
  startNew: () => void
  renameSession: (id: string, title: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  send: (text: string, quote?: ChatQuote, attachments?: ChatAttachment[]) => Promise<boolean>
  abort: () => Promise<void>
  advanceQuestion: (step: UserQuestionStep) => Promise<UserQuestionProgress>
  submitQuestions: (response: UserQuestionAnswers, revision: number) => Promise<boolean>
  setModel: (provider: string, modelId: string) => Promise<void>
  setThinkingLevel: (level: PiThinkingLevel) => Promise<void>
  ensureMaterialized: (id: string, titleHint?: string) => Promise<PiSessionSummary>
  syncSessionMessages: (sessionId: string, messages: PiChatMessage[]) => void
  refreshSessions: () => Promise<PiSessionSummary[]>
  searchSessions: (query: string) => Promise<PiSessionSearchMatch[]>
  setViewedSession: (sessionId: string | null) => Promise<void>
  refreshCatalog: () => Promise<void>
  clearError: () => void
}

function readSavedActiveSession(storageKey: string): string | null {
  try {
    const saved = localStorage.getItem(storageKey)
    return saved && saved.length > 0 ? saved : null
  } catch {
    return null
  }
}

export function usePiChat(
  vaultPath: string,
  defaultProvider: string | null,
  defaultModel: string | null,
  defaultThinkingLevel: PiThinkingLevel,
  visible: boolean
): PiChatState {
  const storageKey = `piframe:active-session:${vaultPath}`
  const [sessions, setSessions] = useState<PiSessionSummary[]>([])
  const sessionsRef = useRef<PiSessionSummary[]>([])
  sessionsRef.current = sessions
  const [draft, setDraft] = useState<PiSessionSummary | null>(null)
  const draftRef = useRef<PiSessionSummary | null>(null)
  const draftCustomizedRef = useRef(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeRef = useRef<string | null>(null)
  activeRef.current = activeId

  const [messagesBySession, setMessagesBySession] = useState<ReadonlyMap<string, PiChatMessage[]>>(() => new Map())
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const [streamingText, setStreamingText] = useState<string | null>(null)
  const [streamingThinking, setStreamingThinking] = useState<string | null>(null)
  const [liveTools, setLiveTools] = useState<PiToolActivity[]>([])
  const [pendingQuestions, setPendingQuestions] = useState<PendingUserQuestions | null>(null)
  const [providers, setProviders] = useState<PiProviderInfo[]>([])
  const [models, setModels] = useState<PiModelInfo[]>([])
  const [voiceProviders, setVoiceProviders] = useState<VoiceProviderInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const textBuffers = useRef(new Map<string, string>())
  const thinkingBuffers = useRef(new Map<string, string>())
  const toolsBySession = useRef(new Map<string, PiToolActivity[]>())
  const pendingQuestionsBySession = useRef(new Map<string, PendingUserQuestions>())
  const sendingRef = useRef(false)
  const viewedSessionIdRef = useRef<string | null>(null)

  const setCurrentDraft = useCallback((next: PiSessionSummary | null, customized = false): void => {
    draftRef.current = next
    draftCustomizedRef.current = next ? customized : false
    setDraft(next)
  }, [])

  const makeDraft = useCallback((): PiSessionSummary => {
    const id = `${DRAFT_PREFIX}${Date.now().toString(36)}-${++draftCounter}`
    const now = Date.now()
    return {
      id,
      sessionFile: '',
      title: 'New chat',
      createdAt: now,
      updatedAt: now,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: defaultProvider,
      modelId: defaultModel,
      thinkingLevel: defaultThinkingLevel,
      status: 'idle'
    }
  }, [defaultProvider, defaultModel, defaultThinkingLevel])

  // Keep an untouched draft session in sync when vault default model settings change.
  useEffect(() => {
    const current = draftRef.current
    if (!current || draftCustomizedRef.current) return
    if (
      current.provider !== defaultProvider ||
      current.modelId !== defaultModel ||
      current.thinkingLevel !== defaultThinkingLevel
    ) {
      setCurrentDraft(
        {
          ...current,
          provider: defaultProvider,
          modelId: defaultModel,
          thinkingLevel: defaultThinkingLevel
        },
        false
      )
    }
  }, [defaultProvider, defaultModel, defaultThinkingLevel, setCurrentDraft])

  const loadPendingQuestions = useCallback(async (sessionId: string): Promise<void> => {
    if (isDraftSession(sessionId)) return
    const getter = window.piframe.pi.getPendingQuestions
    if (typeof getter !== 'function') return
    try {
      const pending = await getter(sessionId)
      if (pending) pendingQuestionsBySession.current.set(sessionId, pending)
      else pendingQuestionsBySession.current.delete(sessionId)
      if (activeRef.current === sessionId) {
        setPendingQuestions(pending)
      }
    } catch {
      // Non-fatal during vault switches or teardown.
    }
  }, [])

  const loadMessages = useCallback(async (sessionId: string): Promise<void> => {
    if (isDraftSession(sessionId)) return
    try {
      const list = await window.piframe.pi.getSessionMessages(sessionId)
      setMessagesBySession((current) => {
        const next = new Map(current)
        next.set(sessionId, list)
        return next
      })
    } catch (err) {
      if (activeRef.current === sessionId) setError((err as Error).message)
    }
  }, [])

  const refreshSessions = useCallback(async (): Promise<PiSessionSummary[]> => {
    const list = sortSessions(await window.piframe.pi.listSessions())
    const listIds = new Set(list.map((s) => s.id))
    setSessions(list)
    setBusy((current) => {
      const next = new Set<string>()
      for (const id of current) {
        if (listIds.has(id)) next.add(id)
      }
      for (const s of list) {
        if (isSessionActiveStatus(s.status)) next.add(s.id)
        else if (!textBuffers.current.has(s.id)) next.delete(s.id)
      }
      return next
    })
    return list
  }, [])

  const searchSessions = useCallback(async (query: string): Promise<PiSessionSearchMatch[]> => {
    return window.piframe.pi.searchSessions(query)
  }, [])

  const setViewedSession = useCallback(async (sessionId: string | null): Promise<void> => {
    const normalized = sessionId && !isDraftSession(sessionId) ? sessionId : null
    if (viewedSessionIdRef.current === normalized) return
    viewedSessionIdRef.current = normalized
    if (normalized) {
      setSessions((current) => {
        let changed = false
        const next = current.map((s) => {
          if (s.id === normalized && s.status === 'unread') {
            changed = true
            return { ...s, status: 'idle' as const }
          }
          return s
        })
        return changed ? next : current
      })
    }
    try {
      await window.piframe.pi.setViewedSession(normalized)
    } catch {
      // Non-fatal during vault switches or teardown.
    }
  }, [])

  const refreshCatalog = useCallback(async (): Promise<void> => {
    try {
      const [prov, mods, voiceProv] = await Promise.all([
        window.piframe.pi.listProviders(),
        window.piframe.pi.listModels(),
        window.piframe.voice?.listProviders
          ? window.piframe.voice.listProviders().catch(() => [] as VoiceProviderInfo[])
          : Promise.resolve([] as VoiceProviderInfo[])
      ])
      setProviders(prov)
      setModels(mods)
      setVoiceProviders(voiceProv)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])

  const syncSessionMessages = useCallback(
    (sessionId: string, list: PiChatMessage[]): void => {
      setMessagesBySession((current) => {
        const next = new Map(current)
        next.set(sessionId, list)
        return next
      })
      void refreshSessions().catch(() => undefined)
    },
    [refreshSessions]
  )

  const openSession = useCallback(
    (id: string): void => {
      if (!isDraftSession(id) && draftRef.current) {
        setCurrentDraft(null)
      }
      activeRef.current = id
      setActiveId(id)
      setStreamingText(textBuffers.current.get(id) ?? null)
      setStreamingThinking(thinkingBuffers.current.get(id) ?? null)
      setLiveTools(toolsBySession.current.get(id) ?? [])
      setPendingQuestions(pendingQuestionsBySession.current.get(id) ?? null)
      setError(null)
      if (!isDraftSession(id)) {
        void loadMessages(id)
        void loadPendingQuestions(id)
      }
    },
    [loadMessages, loadPendingQuestions, setCurrentDraft]
  )

  const startNew = useCallback((): void => {
    const nextDraft = makeDraft()
    setCurrentDraft(nextDraft, false)
    openSession(nextDraft.id)
  }, [makeDraft, setCurrentDraft, openSession])

  // Initial load for this vault.
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    textBuffers.current.clear()
    thinkingBuffers.current.clear()
    toolsBySession.current.clear()
    pendingQuestionsBySession.current.clear()
    viewedSessionIdRef.current = null
    setCurrentDraft(null)
    setStreamingText(null)
    setStreamingThinking(null)
    setLiveTools([])
    setPendingQuestions(null)

    void (async () => {
      try {
        const [rawList, prov, mods, voiceProv] = await Promise.all([
          window.piframe.pi.listSessions(),
          window.piframe.pi.listProviders(),
          window.piframe.pi.listModels(),
          window.piframe.voice?.listProviders
            ? window.piframe.voice.listProviders().catch(() => [] as VoiceProviderInfo[])
            : Promise.resolve([] as VoiceProviderInfo[])
        ])
        if (cancelled) return
        const list = sortSessions(rawList)
        setSessions(list)
        setBusy(new Set(list.filter((s) => isSessionActiveStatus(s.status)).map((s) => s.id)))
        setProviders(prov)
        setModels(mods)
        setVoiceProviders(voiceProv)
        const validIds = new Set(list.map((s) => s.id))
        const savedActive = readSavedActiveSession(storageKey)
        if (savedActive && validIds.has(savedActive)) {
          activeRef.current = savedActive
          setActiveId(savedActive)
          void loadMessages(savedActive)
          void loadPendingQuestions(savedActive)
        } else if (list.length > 0) {
          const first = list[0]!.id
          activeRef.current = first
          setActiveId(first)
          void loadMessages(first)
          void loadPendingQuestions(first)
        } else {
          const nextDraft = makeDraft()
          setCurrentDraft(nextDraft, false)
          activeRef.current = nextDraft.id
          setActiveId(nextDraft.id)
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [vaultPath, storageKey, loadMessages, loadPendingQuestions, makeDraft, setCurrentDraft])

  // Refresh providers/models whenever side chat becomes visible.
  useEffect(() => {
    if (visible) void refreshCatalog()
  }, [visible, refreshCatalog])

  // Persist the active persisted session ID for this vault.
  useEffect(() => {
    if (loading) return
    try {
      if (activeId && !isDraftSession(activeId)) {
        localStorage.setItem(storageKey, activeId)
      } else {
        localStorage.removeItem(storageKey)
      }
    } catch {
      // Optional storage.
    }
  }, [storageKey, loading, activeId])

  // Subscribe to pi streaming events.
  useEffect(() => {
    const unsubscribe = window.piframe.pi.onEvent((event) => {
      if (event.type === 'auth_flow') return
      const { sessionId } = event

      switch (event.type) {
        case 'agent_start': {
          textBuffers.current.set(sessionId, '')
          thinkingBuffers.current.set(sessionId, '')
          toolsBySession.current.set(sessionId, [])
          pendingQuestionsBySession.current.delete(sessionId)
          setBusy((current) => new Set(current).add(sessionId))
          setSessions((current) =>
            current.map((s) => (s.id === sessionId ? { ...s, status: 'working' } : s))
          )
          if (activeRef.current === sessionId) {
            setStreamingText('')
            setStreamingThinking('')
            setLiveTools([])
            setPendingQuestions(null)
            setError(null)
          }
          break
        }
        case 'text_delta': {
          const next = (textBuffers.current.get(sessionId) ?? '') + event.delta
          textBuffers.current.set(sessionId, next)
          break
        }
        case 'thinking_delta': {
          const next = (thinkingBuffers.current.get(sessionId) ?? '') + event.delta
          thinkingBuffers.current.set(sessionId, next)
          break
        }
        case 'tool_start':
        case 'tool_update':
        case 'tool_end': {
          // Ignore out-of-band tool events (e.g. background voice delegation) outside an active text turn.
          if (!textBuffers.current.has(sessionId)) break
          const list = [...(toolsBySession.current.get(sessionId) ?? [])]
          const index = list.findIndex((item) => item.toolCallId === event.activity.toolCallId)
          if (index >= 0) list[index] = event.activity
          else list.push(event.activity)
          toolsBySession.current.set(sessionId, list)
          if (activeRef.current === sessionId) setLiveTools(list)
          break
        }
        case 'questions_pending': {
          if (event.pending) {
            pendingQuestionsBySession.current.set(sessionId, event.pending)
          } else {
            pendingQuestionsBySession.current.delete(sessionId)
          }
          if (activeRef.current === sessionId) {
            setPendingQuestions(event.pending)
          }
          break
        }
        case 'questions_answered': {
          setMessagesBySession((current) => {
            const existing = current.get(sessionId) ?? []
            const matchIdx = existing.findIndex(
              (m) =>
                m.role === 'assistant' &&
                m.toolCalls?.some((tc) => tc.toolCallId === event.toolCallId)
            )
            let updated: PiChatMessage[]
            if (matchIdx >= 0) {
              updated = existing.map((m, i) => {
                if (i !== matchIdx) return m
                const prev = m.questions ?? []
                const nextRecords = prev.some((r) => r.batch.id === event.record.batch.id)
                  ? prev.map((r) => (r.batch.id === event.record.batch.id ? event.record : r))
                  : [...prev, event.record]
                return { ...m, questions: nextRecords }
              })
            } else {
              updated = [
                ...existing,
                {
                  id: `questions:${event.toolCallId}`,
                  role: 'assistant',
                  text: '',
                  questions: [event.record],
                  timestamp: Date.now()
                }
              ]
            }
            const next = new Map(current)
            next.set(sessionId, updated)
            return next
          })
          break
        }
        case 'message_start':
        case 'message_end': {
          // Assistant messages stream via textBuffers/thinkingBuffers and commit on message_end.
          if (event.type === 'message_start' && event.message.role === 'assistant') {
            break
          }
          setMessagesBySession((current) => {
            const existing = current.get(sessionId) ?? []
            const idx = existing.findIndex((m) => m.id === event.message.id)
            const optimisticIdx =
              idx < 0 && event.message.role === 'user'
                ? existing.findIndex((m) => m.role === 'user' && m.id.startsWith(OPTIMISTIC_PREFIX))
                : -1
            const replaceIdx = idx >= 0 ? idx : optimisticIdx
            const updated =
              replaceIdx >= 0
                ? existing.map((m, i) => (i === replaceIdx ? event.message : m))
                : [...existing, event.message]
            const next = new Map(current)
            next.set(sessionId, updated)
            return next
          })
          if (event.type === 'message_end' && event.message.role === 'assistant') {
            textBuffers.current.set(sessionId, '')
            thinkingBuffers.current.set(sessionId, '')
            const hasToolCalls = Boolean(event.message.toolCalls?.length)
            if (!hasToolCalls) {
              toolsBySession.current.set(sessionId, [])
            }
            if (activeRef.current === sessionId) {
              setStreamingText('')
              setStreamingThinking('')
              if (!hasToolCalls) {
                setLiveTools([])
              }
            }
          }
          break
        }
        case 'agent_end': {
          textBuffers.current.delete(sessionId)
          thinkingBuffers.current.delete(sessionId)
          toolsBySession.current.delete(sessionId)
          pendingQuestionsBySession.current.delete(sessionId)
          setBusy((current) => {
            const next = new Set(current)
            next.delete(sessionId)
            return next
          })
          if (activeRef.current === sessionId) {
            setStreamingText(null)
            setStreamingThinking(null)
            setLiveTools([])
            setPendingQuestions(null)
          }
          void loadMessages(sessionId)
          void refreshSessions()
          break
        }
        case 'session_updated': {
          setSessions((current) => {
            const exists = current.some((s) => s.id === event.session.id)
            const next = exists
              ? current.map((s) => (s.id === event.session.id ? event.session : s))
              : [event.session, ...current]
            return sortSessions(next)
          })
          setBusy((current) => {
            const active = isSessionActiveStatus(event.session.status)
            if (active === current.has(event.session.id)) return current
            if (!active && textBuffers.current.has(event.session.id)) return current
            const next = new Set(current)
            if (active) next.add(event.session.id)
            else next.delete(event.session.id)
            return next
          })
          break
        }
        case 'error': {
          textBuffers.current.delete(sessionId)
          thinkingBuffers.current.delete(sessionId)
          toolsBySession.current.delete(sessionId)
          pendingQuestionsBySession.current.delete(sessionId)
          setBusy((current) => {
            const next = new Set(current)
            next.delete(sessionId)
            return next
          })
          if (activeRef.current === sessionId) {
            setStreamingText(null)
            setStreamingThinking(null)
            setLiveTools([])
            setPendingQuestions(null)
            setError(event.message)
          }
          void loadMessages(sessionId)
          void refreshSessions()
          break
        }
      }
    })
    return unsubscribe
  }, [loadMessages, refreshSessions])

  // 100ms throttled flush for live streaming deltas.
  useEffect(() => {
    if (!busy.size) return
    const timer = window.setInterval(() => {
      const id = activeRef.current
      if (!id) return
      const text = textBuffers.current.get(id)
      const thinking = thinkingBuffers.current.get(id)
      if (text !== undefined) setStreamingText(text)
      if (thinking !== undefined) setStreamingThinking(thinking)
    }, TICK_MS)
    return () => window.clearInterval(timer)
  }, [busy])

  const replaceDraft = useCallback(
    (draftId: string, created: PiSessionSummary): void => {
      if (draftRef.current?.id === draftId) {
        setCurrentDraft(null)
      }
      setSessions((current) => sortSessions([created, ...current.filter((s) => s.id !== created.id)]))
      if (activeRef.current === draftId) {
        activeRef.current = created.id
        setActiveId(created.id)
      }
    },
    [setCurrentDraft]
  )

  const ensureMaterialized = useCallback(
    async (id: string, titleHint?: string): Promise<PiSessionSummary> => {
      if (!isDraftSession(id)) {
        const found = sessions.find((s) => s.id === id)
        if (found) return found
      }
      const currentDraft = draftRef.current?.id === id ? draftRef.current : null
      let created = await window.piframe.pi.createSession(titleHint)
      if (
        currentDraft?.provider &&
        currentDraft?.modelId &&
        (currentDraft.provider !== created.provider || currentDraft.modelId !== created.modelId)
      ) {
        created = await window.piframe.pi
          .setModel(created.id, currentDraft.provider, currentDraft.modelId)
          .catch(() => created)
      }
      if (currentDraft?.thinkingLevel && currentDraft.thinkingLevel !== created.thinkingLevel) {
        created = await window.piframe.pi
          .setThinkingLevel(created.id, currentDraft.thinkingLevel)
          .catch(() => created)
      }
      replaceDraft(id, created)
      return created
    },
    [sessions, replaceDraft]
  )

  const send = useCallback(
    async (text: string, quote?: ChatQuote, attachments?: ChatAttachment[]): Promise<boolean> => {
      const trimmed = text.trim()
      const attachedMedia = attachments && attachments.length > 0 ? attachments : undefined
      const supersedingQuestions = activeId !== null && pendingQuestionsBySession.current.has(activeId)
      if (
        !activeId ||
        (!trimmed && !attachedMedia) ||
        sendingRef.current ||
        (busy.has(activeId) && !supersedingQuestions)
      ) {
        return false
      }
      sendingRef.current = true
      setError(null)
      let targetId: string | null = null
      let optimisticId: string | null = null
      try {
        const session = await ensureMaterialized(activeId)
        targetId = session.id
        if (activeRef.current === targetId) {
          await setViewedSession(targetId)
        }

        // Optimistically insert user turn so message-send animates immediately.
        const sentAt = Date.now()
        optimisticId = `${OPTIMISTIC_PREFIX}${sentAt}-${++optimisticCounter}`
        const optimistic: PiChatMessage = {
          id: optimisticId,
          role: 'user',
          text: trimmed,
          quote,
          ...(attachedMedia ? { attachments: attachedMedia } : {}),
          timestamp: sentAt
        }
        setMessagesBySession((current) => {
          const next = new Map(current)
          next.set(targetId!, [...(next.get(targetId!) ?? []), optimistic])
          return next
        })
        setSessions((current) =>
          sortSessions(
            current.map((s) =>
              s.id === targetId
                ? { ...s, lastUserMessageAt: sentAt, status: 'working' }
                : s
            )
          )
        )
        if (!supersedingQuestions) {
          textBuffers.current.set(targetId, '')
          thinkingBuffers.current.set(targetId, '')
          toolsBySession.current.set(targetId, [])
          setBusy((current) => new Set(current).add(targetId!))
          if (activeRef.current === targetId) {
            setStreamingText('')
            setStreamingThinking('')
            setLiveTools([])
          }
        }

        if (attachedMedia) {
          await window.piframe.pi.sendMessage(targetId, trimmed, quote, attachedMedia)
        } else {
          await window.piframe.pi.sendMessage(targetId, trimmed, quote)
        }
        return true
      } catch (err) {
        setError((err as Error).message)
        if (targetId && optimisticId) {
          const failedTarget = targetId
          const failedOptimistic = optimisticId
          setMessagesBySession((current) => {
            const existing = current.get(failedTarget)
            if (!existing) return current
            const filtered = existing.filter((m) => m.id !== failedOptimistic)
            if (filtered.length === existing.length) return current
            const next = new Map(current)
            next.set(failedTarget, filtered)
            return next
          })
        }
        if (!supersedingQuestions) {
          const cleanupId = targetId ?? activeRef.current
          if (cleanupId) {
            textBuffers.current.delete(cleanupId)
            thinkingBuffers.current.delete(cleanupId)
            toolsBySession.current.delete(cleanupId)
            setBusy((current) => {
              const next = new Set(current)
              next.delete(cleanupId)
              return next
            })
            if (activeRef.current === cleanupId) {
              setStreamingText(null)
              setStreamingThinking(null)
              setLiveTools([])
            }
          }
        }
        if (targetId) {
          void refreshSessions().catch(() => undefined)
        }
        return false
      } finally {
        sendingRef.current = false
      }
    },
    [activeId, busy, ensureMaterialized, refreshSessions, setViewedSession]
  )

  const abort = useCallback(async (): Promise<void> => {
    if (!activeId || isDraftSession(activeId)) return
    try {
      await window.piframe.pi.abort(activeId)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [activeId])

  const advanceQuestion = useCallback(
    async (step: UserQuestionStep): Promise<UserQuestionProgress> => {
      if (!activeId || isDraftSession(activeId)) {
        throw new Error('Those questions are no longer pending.')
      }
      return window.piframe.pi.advanceQuestion(activeId, step)
    },
    [activeId]
  )

  const submitQuestions = useCallback(
    async (response: UserQuestionAnswers, revision: number): Promise<boolean> => {
      if (!activeId || isDraftSession(activeId)) {
        throw new Error('Those questions are no longer pending.')
      }
      return window.piframe.pi.submitQuestions(activeId, response, revision)
    },
    [activeId]
  )

  const setModel = useCallback(
    async (provider: string, modelId: string): Promise<void> => {
      if (!activeId) return
      if (isDraftSession(activeId)) {
        if (draftRef.current?.id === activeId) {
          setCurrentDraft({ ...draftRef.current, provider, modelId }, true)
        }
        return
      }
      try {
        const updated = await window.piframe.pi.setModel(activeId, provider, modelId)
        setSessions((current) => current.map((s) => (s.id === updated.id ? updated : s)))
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [activeId, setCurrentDraft]
  )

  const setThinkingLevel = useCallback(
    async (level: PiThinkingLevel): Promise<void> => {
      if (!activeId) return
      if (isDraftSession(activeId)) {
        if (draftRef.current?.id === activeId) {
          setCurrentDraft({ ...draftRef.current, thinkingLevel: level }, true)
        }
        return
      }
      try {
        const updated = await window.piframe.pi.setThinkingLevel(activeId, level)
        setSessions((current) => current.map((s) => (s.id === updated.id ? updated : s)))
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [activeId, setCurrentDraft]
  )

  const renameSession = useCallback(async (id: string, title: string): Promise<void> => {
    const trimmed = title.trim()
    if (!trimmed || isDraftSession(id)) return
    try {
      const updated = await window.piframe.pi.renameSession(id, trimmed)
      setSessions((current) => current.map((s) => (s.id === updated.id ? updated : s)))
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      textBuffers.current.delete(id)
      thinkingBuffers.current.delete(id)
      toolsBySession.current.delete(id)
      pendingQuestionsBySession.current.delete(id)
      if (activeRef.current === id) {
        setPendingQuestions(null)
      }
      if (viewedSessionIdRef.current === id) {
        viewedSessionIdRef.current = null
      }
      setBusy((current) => {
        if (!current.has(id)) return current
        const next = new Set(current)
        next.delete(id)
        return next
      })
      const wasActive = activeRef.current === id
      if (isDraftSession(id)) {
        if (draftRef.current?.id === id) setCurrentDraft(null)
        if (wasActive) {
          const fallback = sessionsRef.current[0]
          if (fallback) openSession(fallback.id)
          else startNew()
        }
        return
      }
      if (wasActive) {
        const fallback = sessionsRef.current.find((s) => s.id !== id)
        if (fallback) openSession(fallback.id)
        else startNew()
      }
      try {
        await window.piframe.pi.deleteSession(id)
        setMessagesBySession((current) => {
          const next = new Map(current)
          next.delete(id)
          return next
        })
        await refreshSessions()
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [openSession, startNew, setCurrentDraft, refreshSessions]
  )

  const activeSession = useMemo(
    () =>
      activeId
        ? sessions.find((s) => s.id === activeId) ?? (draft?.id === activeId ? draft : null)
        : null,
    [activeId, sessions, draft]
  )

  const messages = useMemo(
    () => (activeId && !isDraftSession(activeId) ? messagesBySession.get(activeId) ?? [] : []),
    [activeId, messagesBySession]
  )

  const streaming = activeId !== null && busy.has(activeId)

  return {
    sessions,
    activeId,
    activeSession,
    messages,
    streamingText,
    streamingThinking,
    liveTools,
    pendingQuestions,
    busy,
    streaming,
    providers,
    models,
    voiceProviders,
    loading,
    error,
    openSession,
    startNew,
    renameSession,
    deleteSession,
    send,
    abort,
    advanceQuestion,
    submitQuestions,
    setModel,
    setThinkingLevel,
    ensureMaterialized,
    syncSessionMessages,
    refreshSessions,
    searchSessions,
    setViewedSession,
    refreshCatalog,
    clearError: () => setError(null)
  }
}
