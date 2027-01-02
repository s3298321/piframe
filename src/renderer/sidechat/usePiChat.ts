import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatAttachment,
  ChatBlockResponse,
  ChatQuote,
  DictationProviderInfo,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  ExtensionNotification,
  PendingChatBlockRequest,
  PendingExtensionDialog,
  PiChatMessage,
  PiEnvironmentInfo,
  PiLiveState,
  PiModelInfo,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiStreamingBehavior,
  PiThinkingLevel,
  PiToolActivity,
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

const TICK_MS = 100
const DRAFT_PREFIX = 'draft:'
const OPTIMISTIC_PREFIX = 'optimistic:'
const QUEUED_STEER_PREFIX = 'queued-steer:'
const QUEUED_FOLLOWUP_PREFIX = 'queued-followup:'
let draftCounter = 0
let optimisticCounter = 0

function matchesQueuedText(msg: PiChatMessage, raw: string): boolean {
  if (msg.text === raw) return true
  const trimmed = msg.text.trim()
  if (trimmed.length > 0 && raw.endsWith(trimmed)) return true
  return false
}

function reconcileQueuedMessages(
  prev: PiChatMessage[],
  incoming: readonly string[],
  prefix: string,
  fallbackPool: readonly PiChatMessage[] = []
): PiChatMessage[] {
  if (incoming.length === 0) return prev.length === 0 ? prev : []
  const usedPrev = new Set<number>()
  const usedFallback = new Set<number>()
  const now = Date.now()
  const result: PiChatMessage[] = []

  for (let i = 0; i < incoming.length; i += 1) {
    const raw = incoming[i]!
    let matched: PiChatMessage | null = null

    for (let j = 0; j < prev.length; j += 1) {
      if (usedPrev.has(j)) continue
      if (matchesQueuedText(prev[j]!, raw)) {
        usedPrev.add(j)
        matched = prev[j]!
        break
      }
    }

    if (!matched && fallbackPool.length > 0) {
      for (let j = 0; j < fallbackPool.length; j += 1) {
        if (usedFallback.has(j)) continue
        if (matchesQueuedText(fallbackPool[j]!, raw)) {
          usedFallback.add(j)
          matched = {
            ...fallbackPool[j]!,
            id: `${prefix}${++optimisticCounter}`
          }
          break
        }
      }
    }

    if (matched) {
      result.push(matched)
    } else {
      result.push({
        id: `${prefix}${++optimisticCounter}`,
        role: 'user',
        text: raw,
        timestamp: now + i
      })
    }
  }
  return result
}

export const isDraftSession = (id: string | null | undefined): boolean =>
  Boolean(id?.startsWith(DRAFT_PREFIX))

const DEFAULT_PI_ENVIRONMENT: PiEnvironmentInfo = {
  agentDir: '',
  sdkVersion: '',
  trust: {
    state: 'not_needed',
    detectedPaths: []
  },
  loadedExtensionCount: 0,
  loadedSkillCount: 0,
  loadedPromptCount: 0,
  diagnostics: []
}

export interface PiChatState {
  currentWindowId?: number | null
  piEnvironment: PiEnvironmentInfo
  liveState: PiLiveState | null
  sessions: PiSessionSummary[]
  activeId: string | null
  activeSession: PiSessionSummary | null
  lastMaterialized?: { from: string; to: string } | null
  messages: PiChatMessage[]
  queuedSteering: PiChatMessage[]
  queuedFollowUp: PiChatMessage[]
  streamingText: string | null
  streamingThinking: string | null
  liveTools: PiToolActivity[]
  pendingExtensionDialog: PendingExtensionDialog | null
  pendingChatBlockRequest: PendingChatBlockRequest | null
  extensionNotifications: ExtensionNotification[]
  extensionStatuses: Record<string, string>
  extensionWidgets: Record<string, { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' }>
  extensionCommands: ExtensionCommandInfo[]
  busy: ReadonlySet<string>
  streaming: boolean
  models: PiModelInfo[]
  voiceProviders: VoiceProviderInfo[]
  dictationProviders?: DictationProviderInfo[]
  loading: boolean
  error: string | null
  openSession: (id: string) => void
  startNew: () => void
  ensureMaterialized: (id: string, titleHint?: string) => Promise<PiSessionSummary>
  syncSessionMessages: (sessionId: string, messages: PiChatMessage[]) => void
  renameSession: (id: string, title: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  send: (
    text: string,
    quote?: ChatQuote,
    attachments?: ChatAttachment[],
    streamingBehavior?: PiStreamingBehavior,
    onTarget?: (id: string) => void
  ) => Promise<boolean>
  abort: () => Promise<void>
  removeQueuedFollowUp: (index: number) => Promise<PiChatMessage | null>
  promoteQueuedFollowUp: (index: number) => Promise<boolean>
  respondExtensionDialog: (requestId: string, response: ExtensionDialogResponse) => Promise<boolean>
  respondChatBlockRequest: (requestId: string, response: ChatBlockResponse) => Promise<boolean>
  dismissExtensionNotification: (id: string) => void
  setModel: (provider: string, modelId: string) => Promise<void>
  setThinkingLevel: (level: PiThinkingLevel) => Promise<void>
  reloadResources: () => Promise<void>
  setProjectTrust: (decision: 'approved' | 'denied' | null) => Promise<void>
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

export interface UsePiChatOptions {
  windowId?: number | null
  isSecondaryWindow?: boolean
}

function isOwnedByOtherWindow(
  session: Pick<PiSessionSummary, 'ownerWindowId'>,
  currentWindowId: number | null
): boolean {
  return (
    session.ownerWindowId != null &&
    currentWindowId != null &&
    session.ownerWindowId !== currentWindowId
  )
}

export function usePiChat(
  projectPath: string,
  visible: boolean,
  options?: UsePiChatOptions
): PiChatState {
  const currentWindowId = options?.windowId ?? null
  const isSecondaryWindow = Boolean(options?.isSecondaryWindow)
  const currentWindowIdRef = useRef<number | null>(currentWindowId)
  currentWindowIdRef.current = currentWindowId
  const isSecondaryWindowRef = useRef(isSecondaryWindow)
  isSecondaryWindowRef.current = isSecondaryWindow
  const storageKey = `piframe:active-session:${projectPath}`
  const [piEnvironment, setPiEnvironment] = useState<PiEnvironmentInfo>(DEFAULT_PI_ENVIRONMENT)
  const [liveState, setLiveState] = useState<PiLiveState | null>(null)
  const [sessions, setSessions] = useState<PiSessionSummary[]>([])
  const sessionsRef = useRef<PiSessionSummary[]>([])
  sessionsRef.current = sessions
  const [draft, setDraft] = useState<PiSessionSummary | null>(null)
  const draftRef = useRef<PiSessionSummary | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeRef = useRef<string | null>(null)
  activeRef.current = activeId
  const [lastMaterialized, setLastMaterialized] = useState<{ from: string; to: string } | null>(null)
  const materializingRef = useRef(new Map<string, Promise<PiSessionSummary>>())

  const [messagesBySession, setMessagesBySession] = useState<
    ReadonlyMap<string, PiChatMessage[]>
  >(() => new Map())
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const busyRef = useRef<ReadonlySet<string>>(busy)
  busyRef.current = busy
  const [streamingText, setStreamingText] = useState<string | null>(null)
  const [streamingThinking, setStreamingThinking] = useState<string | null>(null)
  const [liveTools, setLiveTools] = useState<PiToolActivity[]>([])
  const [queuedSteering, setQueuedSteering] = useState<PiChatMessage[]>([])
  const [queuedFollowUp, setQueuedFollowUp] = useState<PiChatMessage[]>([])
  const [pendingExtensionDialog, setPendingExtensionDialog] =
    useState<PendingExtensionDialog | null>(null)
  const [pendingChatBlockRequest, setPendingChatBlockRequest] =
    useState<PendingChatBlockRequest | null>(null)
  const [extensionNotifications, setExtensionNotifications] = useState<ExtensionNotification[]>([])
  const [extensionStatuses, setExtensionStatuses] = useState<Record<string, string>>({})
  const [extensionWidgets, setExtensionWidgets] = useState<
    Record<string, { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' }>
  >({})
  const [extensionCommands, setExtensionCommands] = useState<ExtensionCommandInfo[]>([])
  const [models, setModels] = useState<PiModelInfo[]>([])
  const [voiceProviders, setVoiceProviders] = useState<VoiceProviderInfo[]>([])
  const [dictationProviders, setDictationProviders] = useState<DictationProviderInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const textBuffers = useRef(new Map<string, string>())
  const thinkingBuffers = useRef(new Map<string, string>())
  const toolsBySession = useRef(new Map<string, PiToolActivity[]>())
  const queuedSteeringBySession = useRef(new Map<string, PiChatMessage[]>())
  const queuedFollowUpBySession = useRef(new Map<string, PiChatMessage[]>())
  const queueEpochBySession = useRef(new Map<string, number>())
  const activeTextRuns = useRef(new Set<string>())
  const streamStartSeqRef = useRef(new Map<string, number>())
  const streamStartCounterRef = useRef(0)
  const pendingDialogsBySession = useRef(new Map<string, PendingExtensionDialog>())
  const pendingChatBlocksBySession = useRef(new Map<string, PendingChatBlockRequest>())
  const notificationsBySession = useRef(new Map<string, ExtensionNotification[]>())
  const statusesBySession = useRef(new Map<string, Record<string, string>>())
  const widgetsBySession = useRef(
    new Map<string, Record<string, { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' }>>()
  )
  const notificationTimers = useRef(new Map<string, number>())
  const sendingRef = useRef(false)
  const viewedSessionIdRef = useRef<string | null>(null)

  const setCurrentDraft = useCallback((next: PiSessionSummary | null): void => {
    draftRef.current = next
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
      provider: liveState?.model?.provider ?? null,
      modelId: liveState?.model?.id ?? null,
      thinkingLevel: liveState?.thinkingLevel ?? 'medium',
      status: 'idle'
    }
  }, [liveState?.model?.provider, liveState?.model?.id, liveState?.thinkingLevel])

  const loadPendingExtensionDialog = useCallback(async (sessionId: string): Promise<void> => {
    if (isDraftSession(sessionId)) return
    try {
      const [pendingDialog, pendingBlock] = await Promise.all([
        window.piframe.pi.getPendingExtensionDialog(sessionId),
        window.piframe.pi.getPendingChatBlockRequest(sessionId)
      ])
      if (pendingDialog) pendingDialogsBySession.current.set(sessionId, pendingDialog)
      else pendingDialogsBySession.current.delete(sessionId)
      if (pendingBlock) pendingChatBlocksBySession.current.set(sessionId, pendingBlock)
      else pendingChatBlocksBySession.current.delete(sessionId)
      if (activeRef.current === sessionId) {
        setPendingExtensionDialog(pendingDialog)
        setPendingChatBlockRequest(pendingBlock)
      }
    } catch {
      // Non-fatal during project switches.
    }
  }, [])

  const messageRequests = useRef(new Map<string, symbol>())
  const loadMessages = useCallback(async (sessionId: string): Promise<void> => {
    if (isDraftSession(sessionId)) return
    const token = Symbol()
    messageRequests.current.set(sessionId, token)
    try {
      const list = await window.piframe.pi.getSessionMessages(sessionId)
      if (messageRequests.current.get(sessionId) !== token) return
      setMessagesBySession((current) => {
        const next = new Map(current)
        next.set(sessionId, list)
        return next
      })
    } catch (err) {
      if (messageRequests.current.get(sessionId) === token && activeRef.current === sessionId) {
        setError((err as Error).message)
      }
    } finally {
      if (messageRequests.current.get(sessionId) === token) messageRequests.current.delete(sessionId)
    }
  }, [])

  const setSessionQueues = useCallback(
    (sid: string, steering: PiChatMessage[], followUp: PiChatMessage[]): void => {
      queueEpochBySession.current.set(sid, (queueEpochBySession.current.get(sid) ?? 0) + 1)
      if (steering.length > 0) queuedSteeringBySession.current.set(sid, steering)
      else queuedSteeringBySession.current.delete(sid)
      if (followUp.length > 0) queuedFollowUpBySession.current.set(sid, followUp)
      else queuedFollowUpBySession.current.delete(sid)
      if (activeRef.current === sid) {
        setQueuedSteering(steering)
        setQueuedFollowUp(followUp)
      }
    },
    []
  )

  const clearStreamBuffers = useCallback((sid: string): void => {
    activeTextRuns.current.delete(sid)
    textBuffers.current.delete(sid)
    thinkingBuffers.current.delete(sid)
    toolsBySession.current.delete(sid)
    queueEpochBySession.current.set(sid, (queueEpochBySession.current.get(sid) ?? 0) + 1)
    queuedSteeringBySession.current.delete(sid)
    queuedFollowUpBySession.current.delete(sid)
    if (activeRef.current === sid) {
      setStreamingText((current) => (current === null ? current : null))
      setStreamingThinking((current) => (current === null ? current : null))
      setLiveTools((current) => (current.length === 0 ? current : []))
      setQueuedSteering((current) => (current.length === 0 ? current : []))
      setQueuedFollowUp((current) => (current.length === 0 ? current : []))
    }
  }, [])

  const clearSessionStreamState = useCallback(
    (sid: string): void => {
      clearStreamBuffers(sid)
      setBusy((current) => {
        if (!current.has(sid)) return current
        const next = new Set(current)
        next.delete(sid)
        return next
      })
    },
    [clearStreamBuffers]
  )

  const refreshSessions = useCallback(async (): Promise<PiSessionSummary[]> => {
    const snapshotSeq = streamStartCounterRef.current
    const list = sortSessions(await window.piframe.pi.listSessions())
    const listIds = new Set(list.map((s) => s.id))
    const activeFromBackend = new Set<string>()
    for (const s of list) {
      if (isSessionActiveStatus(s.status)) {
        activeFromBackend.add(s.id)
      } else if ((streamStartSeqRef.current.get(s.id) ?? 0) <= snapshotSeq) {
        clearStreamBuffers(s.id)
      }
    }
    const trackedStreamIds = new Set([
      ...activeTextRuns.current,
      ...toolsBySession.current.keys(),
      ...textBuffers.current.keys(),
      ...thinkingBuffers.current.keys()
    ])
    for (const sid of trackedStreamIds) {
      if (!listIds.has(sid) && (streamStartSeqRef.current.get(sid) ?? 0) <= snapshotSeq) {
        clearStreamBuffers(sid)
      }
    }
    setSessions(list)
    setBusy((current) => {
      const next = new Set<string>(activeFromBackend)
      for (const id of current) {
        if (listIds.has(id) && (streamStartSeqRef.current.get(id) ?? 0) > snapshotSeq) {
          next.add(id)
        }
      }
      return next
    })
    return list
  }, [clearStreamBuffers])

  const refreshLiveCatalog = useCallback(
    async (envOverride?: PiEnvironmentInfo, sessionId?: string): Promise<void> => {
      const env = envOverride ?? (await window.piframe.pi.getEnvironment())
      setPiEnvironment(env)
      const targetId = sessionId && !isDraftSession(sessionId) ? sessionId : undefined
      const queueEpochBefore = targetId ? (queueEpochBySession.current.get(targetId) ?? 0) : 0
      const [modelList, cmds, live, voiceList, dictationList] = await Promise.all([
        window.piframe.pi.listModels(targetId).catch(() => [] as PiModelInfo[]),
        window.piframe.pi.listCommands(targetId).catch(() => [] as ExtensionCommandInfo[]),
        window.piframe.pi.getLiveState(targetId).catch(() => null),
        typeof window.piframe.voice?.listProviders === 'function'
          ? window.piframe.voice.listProviders().catch(() => [] as VoiceProviderInfo[])
          : Promise.resolve([] as VoiceProviderInfo[]),
        typeof window.piframe.dictation?.listProviders === 'function'
          ? window.piframe.dictation.listProviders().catch(() => [] as DictationProviderInfo[])
          : Promise.resolve([] as DictationProviderInfo[])
      ])
      setModels(modelList)
      setExtensionCommands(cmds)
      if (live) {
        setLiveState(live)
        if (
          targetId &&
          live.sessionId === targetId &&
          (queueEpochBySession.current.get(targetId) ?? 0) === queueEpochBefore &&
          (live.queuedSteering !== undefined || live.queuedFollowUp !== undefined)
        ) {
          const prevSteering = queuedSteeringBySession.current.get(targetId) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(targetId) ?? []
          const nextSteering = reconcileQueuedMessages(
            prevSteering,
            live.queuedSteering ?? [],
            QUEUED_STEER_PREFIX,
            prevFollowUp
          )
          const nextFollowUp = reconcileQueuedMessages(
            prevFollowUp,
            live.queuedFollowUp ?? [],
            QUEUED_FOLLOWUP_PREFIX
          )
          setSessionQueues(targetId, nextSteering, nextFollowUp)
        }
      }
      setVoiceProviders(voiceList)
      setDictationProviders(dictationList)
    },
    [setSessionQueues]
  )

  const refreshCatalog = useCallback(async (): Promise<void> => {
    try {
      await refreshLiveCatalog(undefined, activeRef.current ?? undefined)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [refreshLiveCatalog])

  const reloadResources = useCallback(async (): Promise<void> => {
    setError(null)
    try {
      const env = await window.piframe.pi.reloadResources()
      await refreshLiveCatalog(env, activeRef.current ?? undefined)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [refreshLiveCatalog])

  const setProjectTrust = useCallback(
    async (decision: 'approved' | 'denied' | null): Promise<void> => {
      setError(null)
      try {
        const env = await window.piframe.pi.setProjectTrust(decision)
        await refreshLiveCatalog(env, activeRef.current ?? undefined)
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [refreshLiveCatalog]
  )

  const syncVisibleStream = useCallback((id: string | null): void => {
    if (!id) {
      setStreamingText(null)
      setStreamingThinking(null)
      setLiveTools([])
      setQueuedSteering([])
      setQueuedFollowUp([])
      setPendingExtensionDialog(null)
      setPendingChatBlockRequest(null)
      setExtensionNotifications([])
      setExtensionStatuses({})
      setExtensionWidgets({})
      return
    }
    setStreamingText(textBuffers.current.get(id) ?? null)
    setStreamingThinking(thinkingBuffers.current.get(id) ?? null)
    setLiveTools(toolsBySession.current.get(id) ?? [])
    setQueuedSteering(queuedSteeringBySession.current.get(id) ?? [])
    setQueuedFollowUp(queuedFollowUpBySession.current.get(id) ?? [])
    setPendingExtensionDialog(pendingDialogsBySession.current.get(id) ?? null)
    setPendingChatBlockRequest(pendingChatBlocksBySession.current.get(id) ?? null)
    setExtensionNotifications(notificationsBySession.current.get(id) ?? [])
    setExtensionStatuses(statusesBySession.current.get(id) ?? {})
    setExtensionWidgets(widgetsBySession.current.get(id) ?? {})
  }, [])

  // Initial load on project mount.
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const [env, list] = await Promise.all([
          window.piframe.pi.getEnvironment(),
          window.piframe.pi.listSessions()
        ])
        if (cancelled) return

        setPiEnvironment(env)
        const sorted = sortSessions(list)
        setSessions(sorted)

        const winId = currentWindowIdRef.current
        const secondary = isSecondaryWindowRef.current
        const saved = secondary ? null : readSavedActiveSession(storageKey)
        const candidate = secondary
          ? null
          : saved
            ? sorted.find((s) => s.id === saved && !isOwnedByOtherWindow(s, winId)) ?? null
            : sorted.find((s) => !isOwnedByOtherWindow(s, winId)) ?? null

        let chosen: PiSessionSummary | null = candidate
        if (chosen && typeof window.piframe.pi.claimSession === 'function') {
          const claim = await window.piframe.pi.claimSession(chosen.id).catch(() => ({
            claimed: true,
            ownerWindowId: winId
          }))
          if (cancelled) return
          if (!claim.claimed) {
            chosen = null
          }
        }

        if (chosen) {
          setCurrentDraft(null)
          setActiveId(chosen.id)
          activeRef.current = chosen.id
          await loadMessages(chosen.id)
          await loadPendingExtensionDialog(chosen.id)
        } else {
          const nextDraft = makeDraft()
          setCurrentDraft(nextDraft)
          setActiveId(nextDraft.id)
          activeRef.current = nextDraft.id
        }

        if (visible) {
          await refreshLiveCatalog(env, activeRef.current ?? undefined)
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath])

  // Lazily fetch live models/commands when chat becomes visible.
  useEffect(() => {
    if (!visible) return
    if (models.length > 0 && liveState !== null) return
    void refreshLiveCatalog(piEnvironment, activeRef.current ?? undefined)
  }, [visible, piEnvironment, models.length, liveState, refreshLiveCatalog])

  // Subscribe to streaming pi events from main process.
  useEffect(() => {
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleFlush = (sessionId: string): void => {
      if (activeRef.current !== sessionId) return
      if (flushTimer) return
      flushTimer = setTimeout(() => {
        flushTimer = null
        const cur = activeRef.current
        if (!cur) return
        setStreamingText(textBuffers.current.get(cur) ?? null)
        setStreamingThinking(thinkingBuffers.current.get(cur) ?? null)
      }, TICK_MS)
    }

    const unsubscribe = window.piframe.pi.onEvent((event) => {
      const sid = event.sessionId

      switch (event.type) {
        case 'environment_changed':
          setPiEnvironment(event.environment)
          break

        case 'state_changed':
          if (!sid || activeRef.current === sid) {
            setLiveState(event.state)
          }
          break

        case 'agent_start':
          messageRequests.current.delete(sid)
          streamStartSeqRef.current.set(sid, ++streamStartCounterRef.current)
          activeTextRuns.current.add(sid)
          textBuffers.current.set(sid, '')
          thinkingBuffers.current.set(sid, '')
          toolsBySession.current.set(sid, [])
          setBusy((current) => {
            const next = new Set(current)
            next.add(sid)
            return next
          })
          if (activeRef.current === sid) {
            setStreamingText('')
            setStreamingThinking('')
            setLiveTools([])
          }
          break

        case 'text_delta': {
          const prev = textBuffers.current.get(sid) ?? ''
          textBuffers.current.set(sid, prev + event.delta)
          scheduleFlush(sid)
          break
        }

        case 'thinking_delta': {
          const prev = thinkingBuffers.current.get(sid) ?? ''
          thinkingBuffers.current.set(sid, prev + event.delta)
          scheduleFlush(sid)
          break
        }

        case 'tool_start':
        case 'tool_update':
        case 'tool_end': {
          // Ignore out-of-band tool events (e.g. background voice delegation) outside an active text turn.
          if (!activeTextRuns.current.has(sid)) break
          const existing = toolsBySession.current.get(sid) ?? []
          const idx = existing.findIndex((t) => t.toolCallId === event.activity.toolCallId)
          const nextTools =
            idx >= 0
              ? existing.map((t, i) => (i === idx ? event.activity : t))
              : [...existing, event.activity]
          toolsBySession.current.set(sid, nextTools)
          if (activeRef.current === sid) {
            setLiveTools(nextTools)
          }
          setMessagesBySession((current) => {
            const list = current.get(sid)
            if (!list || list.length === 0) return current
            let changed = false
            const updatedList = list.map((msg) => {
              if (msg.role !== 'assistant' || !msg.toolCalls?.length) return msg
              let msgChanged = false
              const nextCalls = msg.toolCalls.map((tc) => {
                if (tc.toolCallId !== event.activity.toolCallId) return tc
                msgChanged = true
                return {
                  ...tc,
                  ...event.activity,
                  args: event.activity.args ?? tc.args,
                  details:
                    event.activity.details !== undefined ? event.activity.details : tc.details,
                  outputPreview: event.activity.outputPreview ?? tc.outputPreview,
                  outputTruncated:
                    event.activity.outputPreview !== undefined
                      ? event.activity.outputTruncated
                      : tc.outputTruncated
                }
              })
              if (!msgChanged) return msg
              changed = true
              return { ...msg, toolCalls: nextCalls }
            })
            if (!changed) return current
            const next = new Map(current)
            next.set(sid, updatedList)
            return next
          })
          break
        }

        case 'message_end': {
          const rawMsg = event.message
          const sessionTools = toolsBySession.current.get(sid) ?? []
          const msg: PiChatMessage =
            rawMsg.role === 'assistant' && rawMsg.toolCalls?.length && sessionTools.length > 0
              ? {
                  ...rawMsg,
                  toolCalls: rawMsg.toolCalls.map((tc) => {
                    const live = sessionTools.find((t) => t.toolCallId === tc.toolCallId)
                    if (!live) return tc
                    return {
                      ...tc,
                      ...live,
                      args: live.args ?? tc.args,
                      details: live.details !== undefined ? live.details : tc.details,
                      outputPreview: live.outputPreview ?? tc.outputPreview,
                      outputTruncated:
                        live.outputPreview !== undefined
                          ? live.outputTruncated
                          : tc.outputTruncated
                    }
                  })
                }
              : rawMsg
          setMessagesBySession((current) => {
            const list = current.get(sid) ?? []
            // Replace optimistic user message if a matching real user message arrives.
            const filtered =
              msg.role === 'user'
                ? list.filter((m) => !m.id.startsWith(OPTIMISTIC_PREFIX))
                : list
            const next = new Map(current)
            next.set(sid, [...filtered, msg])
            return next
          })
          if (msg.role === 'assistant') {
            textBuffers.current.delete(sid)
            thinkingBuffers.current.delete(sid)
            if (activeRef.current === sid) {
              setStreamingText(null)
              setStreamingThinking(null)
            }
          }
          break
        }

        case 'agent_end': {
          clearSessionStreamState(sid)
          void loadMessages(sid)
          break
        }

        case 'queue_update': {
          const prevSteering = queuedSteeringBySession.current.get(sid) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(sid) ?? []
          const nextSteering = reconcileQueuedMessages(
            prevSteering,
            event.steering,
            QUEUED_STEER_PREFIX,
            prevFollowUp
          )
          const nextFollowUp = reconcileQueuedMessages(
            prevFollowUp,
            event.followUp,
            QUEUED_FOLLOWUP_PREFIX
          )
          setSessionQueues(sid, nextSteering, nextFollowUp)
          break
        }

        case 'extension_dialog': {
          if (event.pending) {
            pendingDialogsBySession.current.set(sid, event.pending)
          } else {
            pendingDialogsBySession.current.delete(sid)
          }
          if (activeRef.current === sid) {
            setPendingExtensionDialog(event.pending)
          }
          break
        }

        case 'extension_chat_block_request': {
          if (event.pending) {
            pendingChatBlocksBySession.current.set(sid, event.pending)
          } else {
            pendingChatBlocksBySession.current.delete(sid)
          }
          if (activeRef.current === sid) {
            setPendingChatBlockRequest(event.pending)
          }
          break
        }

        case 'extension_notify': {
          const note = event.notification
          const prev = notificationsBySession.current.get(sid) ?? []
          const next = [...prev.slice(-4), note]
          notificationsBySession.current.set(sid, next)
          if (activeRef.current === sid) {
            setExtensionNotifications(next)
          }
          const timer = window.setTimeout(() => {
            notificationTimers.current.delete(note.id)
            const curList = notificationsBySession.current.get(sid) ?? []
            const pruned = curList.filter((n) => n.id !== note.id)
            notificationsBySession.current.set(sid, pruned)
            if (activeRef.current === sid) setExtensionNotifications(pruned)
          }, 8000)
          notificationTimers.current.set(note.id, timer)
          break
        }

        case 'extension_ui_state': {
          const { patch } = event
          if (patch.statuses) {
            const cur = { ...(statusesBySession.current.get(sid) ?? {}) }
            for (const [k, v] of Object.entries(patch.statuses)) {
              if (v === null) delete cur[k]
              else cur[k] = v
            }
            statusesBySession.current.set(sid, cur)
            if (activeRef.current === sid) setExtensionStatuses(cur)
          }
          if (patch.widgets) {
            const cur = { ...(widgetsBySession.current.get(sid) ?? {}) }
            for (const [k, v] of Object.entries(patch.widgets)) {
              if (v === null) delete cur[k]
              else cur[k] = v
            }
            widgetsBySession.current.set(sid, cur)
            if (activeRef.current === sid) setExtensionWidgets(cur)
          }
          break
        }

        case 'session_updated': {
          const updated = event.session
          setSessions((current) => {
            const exists = current.some((s) => s.id === updated.id)
            const next = exists
              ? current.map((s) => (s.id === updated.id ? updated : s))
              : [updated, ...current]
            return sortSessions(next)
          })
          if (isSessionActiveStatus(updated.status)) {
            setBusy((current) => {
              if (current.has(updated.id)) return current
              const next = new Set(current)
              next.add(updated.id)
              return next
            })
          } else {
            clearSessionStreamState(updated.id)
          }
          break
        }

        // Disk summaries can be for a different CLI branch. Only a local
        // change or explicitly opening the chat should replace this transcript.
        case 'transcript_changed':
          if (sid === activeRef.current && !activeTextRuns.current.has(sid)) void loadMessages(sid)
          break

        case 'session_deleted': {
          messageRequests.current.delete(sid)
          activeTextRuns.current.delete(sid)
          textBuffers.current.delete(sid)
          thinkingBuffers.current.delete(sid)
          toolsBySession.current.delete(sid)
          pendingDialogsBySession.current.delete(sid)
          pendingChatBlocksBySession.current.delete(sid)
          setBusy((current) => {
            if (!current.has(sid)) return current
            const next = new Set(current)
            next.delete(sid)
            return next
          })
          setSessions((current) => current.filter((s) => s.id !== sid))
          setMessagesBySession((current) => {
            if (!current.has(sid)) return current
            const next = new Map(current)
            next.delete(sid)
            return next
          })
          if (activeRef.current === sid) {
            const nextDraft = makeDraft()
            setCurrentDraft(nextDraft)
            setActiveId(nextDraft.id)
            activeRef.current = nextDraft.id
            syncVisibleStream(nextDraft.id)
          }
          break
        }

        case 'attachments_cleaned': {
          setMessagesBySession((current) => {
            let changed = false
            const next = new Map(current)
            const targetIds =
              event.scope === 'all' ? Array.from(current.keys()) : sid ? [sid] : []
            for (const targetSessionId of targetIds) {
              const list = current.get(targetSessionId)
              if (!list || list.length === 0) continue
              let sessionChanged = false
              const updatedList = list.map((msg) => {
                if (!msg.attachments || msg.attachments.length === 0) return msg
                let msgChanged = false
                const nextAttachments = msg.attachments.map((att) => {
                  if (att.kind === 'file' && att.source === 'staged' && !att.missing) {
                    msgChanged = true
                    return { ...att, missing: true }
                  }
                  return att
                })
                if (!msgChanged) return msg
                sessionChanged = true
                return { ...msg, attachments: nextAttachments }
              })
              if (sessionChanged) {
                next.set(targetSessionId, updatedList)
                changed = true
              }
            }
            return changed ? next : current
          })
          break
        }

        case 'error':
          if (!sid || activeRef.current === sid) {
            setError(event.message)
          }
          break

        default:
          break
      }
    })

    return () => {
      unsubscribe()
      if (flushTimer) clearTimeout(flushTimer)
      for (const timer of notificationTimers.current.values()) {
        clearTimeout(timer)
      }
      notificationTimers.current.clear()
    }
  }, [clearSessionStreamState, loadMessages, makeDraft, setCurrentDraft, setSessionQueues, syncVisibleStream])

  const startNew = useCallback((): void => {
    setError(null)
    setLastMaterialized(null)
    if (typeof window.piframe.pi.claimSession === 'function') {
      void window.piframe.pi.claimSession(null).catch(() => undefined)
    }
    const nextDraft = makeDraft()
    setCurrentDraft(nextDraft)
    setActiveId(nextDraft.id)
    activeRef.current = nextDraft.id
    syncVisibleStream(nextDraft.id)
  }, [makeDraft, setCurrentDraft, syncVisibleStream])

  const openSession = useCallback(
    (id: string): void => {
      const target = sessionsRef.current.find((s) => s.id === id)
      if (target && isOwnedByOtherWindow(target, currentWindowIdRef.current)) {
        return
      }
      setError(null)
      setLastMaterialized(null)
      setCurrentDraft(null)
      setActiveId(id)
      activeRef.current = id
      try {
        localStorage.setItem(storageKey, id)
      } catch {
        // Ignore storage errors.
      }
      syncVisibleStream(id)
      if (typeof window.piframe.pi.claimSession === 'function') {
        void window.piframe.pi
          .claimSession(id)
          .then((result) => {
            if (!result.claimed) {
              if (activeRef.current === id) {
                startNew()
              }
              void refreshSessions().catch(() => undefined)
            }
          })
          .catch(() => undefined)
      }
      void loadMessages(id)
      void loadPendingExtensionDialog(id)
      if (typeof window.piframe.pi.getLiveState === 'function') {
        const openSeq = streamStartCounterRef.current
        const openQueueEpoch = queueEpochBySession.current.get(id) ?? 0
        void window.piframe.pi
          .getLiveState(id)
          .then((live) => {
            if (live && !live.isStreaming && (streamStartSeqRef.current.get(id) ?? 0) <= openSeq) {
              clearSessionStreamState(id)
            }
            if (
              live &&
              (queueEpochBySession.current.get(id) ?? 0) === openQueueEpoch &&
              (live.queuedSteering !== undefined || live.queuedFollowUp !== undefined)
            ) {
              const prevSteering = queuedSteeringBySession.current.get(id) ?? []
              const prevFollowUp = queuedFollowUpBySession.current.get(id) ?? []
              const nextSteering = reconcileQueuedMessages(
                prevSteering,
                live.queuedSteering ?? [],
                QUEUED_STEER_PREFIX,
                prevFollowUp
              )
              const nextFollowUp = reconcileQueuedMessages(
                prevFollowUp,
                live.queuedFollowUp ?? [],
                QUEUED_FOLLOWUP_PREFIX
              )
              setSessionQueues(id, nextSteering, nextFollowUp)
            }
            if (live && activeRef.current === id) {
              setLiveState(live)
            }
          })
          .catch(() => undefined)
      }
    },
    [
      storageKey,
      setCurrentDraft,
      syncVisibleStream,
      startNew,
      refreshSessions,
      loadMessages,
      loadPendingExtensionDialog,
      clearSessionStreamState,
      setSessionQueues
    ]
  )

  const ensureMaterialized = useCallback(
    async (id: string, titleHint?: string): Promise<PiSessionSummary> => {
      if (!isDraftSession(id)) {
        const existing = sessionsRef.current.find((s) => s.id === id)
        if (existing) return existing
      }
      const inFlight = materializingRef.current.get(id)
      if (inFlight) return inFlight

      const promise = (async (): Promise<PiSessionSummary> => {
        const created = await window.piframe.pi.createSession(titleHint)
        setCurrentDraft(null)
        setSessions((current) => {
          const filtered = current.filter((s) => s.id !== created.id)
          return sortSessions([created, ...filtered])
        })
        if (created.id !== id) {
          setLastMaterialized({ from: id, to: created.id })
        }
        setActiveId(created.id)
        activeRef.current = created.id
        try {
          localStorage.setItem(storageKey, created.id)
        } catch {
          // Ignore storage errors.
        }
        return created
      })()

      materializingRef.current.set(id, promise)
      try {
        return await promise
      } finally {
        materializingRef.current.delete(id)
      }
    },
    [setCurrentDraft, storageKey]
  )

  const syncSessionMessages = useCallback(
    (sessionId: string, syncedMessages: PiChatMessage[]): void => {
      messageRequests.current.delete(sessionId)
      if (!activeTextRuns.current.has(sessionId)) {
        toolsBySession.current.delete(sessionId)
        if (activeRef.current === sessionId) {
          setLiveTools([])
        }
      }
      setMessagesBySession((current) => {
        const next = new Map(current)
        next.set(sessionId, syncedMessages)
        return next
      })
    },
    []
  )

  const renameSession = useCallback(async (id: string, title: string): Promise<void> => {
    if (isDraftSession(id)) return
    setError(null)
    try {
      const updated = await window.piframe.pi.renameSession(id, title)
      setSessions((current) =>
        sortSessions(current.map((s) => (s.id === updated.id ? updated : s)))
      )
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      if (isDraftSession(id)) return
      setError(null)
      try {
        await window.piframe.pi.deleteSession(id)
        activeTextRuns.current.delete(id)
        textBuffers.current.delete(id)
        thinkingBuffers.current.delete(id)
        toolsBySession.current.delete(id)
        pendingDialogsBySession.current.delete(id)
        pendingChatBlocksBySession.current.delete(id)
        setBusy((current) => {
          if (!current.has(id)) return current
          const next = new Set(current)
          next.delete(id)
          return next
        })
        const remaining = sessionsRef.current.filter((s) => s.id !== id)
        setSessions(remaining)
        setMessagesBySession((current) => {
          const next = new Map(current)
          next.delete(id)
          return next
        })
        if (activeRef.current === id) {
          const nextSession =
            remaining.find((s) => !isOwnedByOtherWindow(s, currentWindowIdRef.current)) ?? null
          if (nextSession) {
            openSession(nextSession.id)
          } else {
            startNew()
          }
        }
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [openSession, startNew]
  )

  const send = useCallback(
    async (
      text: string,
      quote?: ChatQuote,
      attachments?: ChatAttachment[],
      streamingBehavior?: PiStreamingBehavior,
      onTarget?: (id: string) => void
    ): Promise<boolean> => {
      if (sendingRef.current) return false
      const currentId = activeRef.current
      if (!currentId) return false
      const optimisticPrefix =
        streamingBehavior === 'steer'
          ? QUEUED_STEER_PREFIX
          : streamingBehavior === 'followUp'
            ? QUEUED_FOLLOWUP_PREFIX
            : OPTIMISTIC_PREFIX
      const optimisticId = `${optimisticPrefix}${++optimisticCounter}`
      let targetId = currentId
      sendingRef.current = true
      setError(null)

      try {
        const wasDraft = isDraftSession(currentId)
        const session = await ensureMaterialized(currentId)
        targetId = session.id
        onTarget?.(targetId)
        if (wasDraft) {
          viewedSessionIdRef.current = targetId
          await window.piframe.pi.setViewedSession(targetId).catch(() => undefined)
        }

        messageRequests.current.delete(targetId)
        const optimisticMessage: PiChatMessage = {
          id: optimisticId,
          role: 'user',
          text,
          ...(quote ? { quote } : {}),
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          timestamp: Date.now()
        }

        if (streamingBehavior === 'steer') {
          const prevSteering = queuedSteeringBySession.current.get(targetId) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(targetId) ?? []
          setSessionQueues(targetId, [...prevSteering, optimisticMessage], prevFollowUp)
        } else if (streamingBehavior === 'followUp') {
          const prevSteering = queuedSteeringBySession.current.get(targetId) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(targetId) ?? []
          setSessionQueues(targetId, prevSteering, [...prevFollowUp, optimisticMessage])
        } else {
          setMessagesBySession((current) => {
            const next = new Map(current)
            next.set(targetId, [...(current.get(targetId) ?? []), optimisticMessage])
            return next
          })
        }

        await window.piframe.pi.sendMessage(
          targetId,
          text,
          quote,
          attachments,
          streamingBehavior
        )
        return true
      } catch (err) {
        if (streamingBehavior === 'steer') {
          const prevSteering = queuedSteeringBySession.current.get(targetId) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(targetId) ?? []
          setSessionQueues(
            targetId,
            prevSteering.filter((message) => message.id !== optimisticId),
            prevFollowUp
          )
        } else if (streamingBehavior === 'followUp') {
          const prevSteering = queuedSteeringBySession.current.get(targetId) ?? []
          const prevFollowUp = queuedFollowUpBySession.current.get(targetId) ?? []
          setSessionQueues(
            targetId,
            prevSteering,
            prevFollowUp.filter((message) => message.id !== optimisticId)
          )
        } else {
          setMessagesBySession(current => {
            const list = current.get(targetId)
            if (!list) return current
            return new Map(current).set(targetId, list.filter(message => message.id !== optimisticId))
          })
        }
        setError((err as Error).message)
        return false
      } finally {
        sendingRef.current = false
      }
    },
    [ensureMaterialized, setSessionQueues]
  )

  const removeQueuedFollowUp = useCallback(
    async (index: number): Promise<PiChatMessage | null> => {
      const id = activeRef.current
      if (!id || isDraftSession(id)) return null
      const updater = window.piframe.pi.updateQueuedFollowUp
      if (typeof updater !== 'function') return null
      const localItem = (queuedFollowUpBySession.current.get(id) ?? [])[index] ?? null
      try {
        const result = await updater(id, index, 'remove')
        const prevSteering = queuedSteeringBySession.current.get(id) ?? []
        const prevFollowUp = queuedFollowUpBySession.current.get(id) ?? []
        setSessionQueues(
          id,
          reconcileQueuedMessages(prevSteering, result.steering, QUEUED_STEER_PREFIX, prevFollowUp),
          reconcileQueuedMessages(prevFollowUp, result.followUp, QUEUED_FOLLOWUP_PREFIX)
        )
        if (result.removedText === null) return null
        return (
          localItem ?? {
            id: `${QUEUED_FOLLOWUP_PREFIX}${++optimisticCounter}`,
            role: 'user',
            text: result.removedText,
            timestamp: Date.now()
          }
        )
      } catch (err) {
        setError((err as Error).message)
        return null
      }
    },
    [setSessionQueues]
  )

  const promoteQueuedFollowUp = useCallback(
    async (index: number): Promise<boolean> => {
      const id = activeRef.current
      if (!id || isDraftSession(id)) return false
      const updater = window.piframe.pi.updateQueuedFollowUp
      if (typeof updater !== 'function') return false
      const localItem = (queuedFollowUpBySession.current.get(id) ?? [])[index] ?? null
      try {
        const result = await updater(id, index, 'steer')
        const prevSteering = queuedSteeringBySession.current.get(id) ?? []
        const prevFollowUp = queuedFollowUpBySession.current.get(id) ?? []
        const fallbackPool = localItem ? [localItem, ...prevFollowUp] : prevFollowUp
        setSessionQueues(
          id,
          reconcileQueuedMessages(prevSteering, result.steering, QUEUED_STEER_PREFIX, fallbackPool),
          reconcileQueuedMessages(prevFollowUp, result.followUp, QUEUED_FOLLOWUP_PREFIX)
        )
        return result.removedText !== null
      } catch (err) {
        setError((err as Error).message)
        return false
      }
    },
    [setSessionQueues]
  )

  const abort = useCallback(async (): Promise<void> => {
    const id = activeRef.current
    if (!id || isDraftSession(id)) return
    try {
      await window.piframe.pi.abort(id)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])

  const respondExtensionDialog = useCallback(
    async (requestId: string, response: ExtensionDialogResponse): Promise<boolean> => {
      const id = activeRef.current
      if (!id || isDraftSession(id)) return false
      try {
        return await window.piframe.pi.respondExtensionDialog(id, requestId, response)
      } catch (err) {
        setError((err as Error).message)
        return false
      }
    },
    []
  )

  const respondChatBlockRequest = useCallback(
    async (requestId: string, response: ChatBlockResponse): Promise<boolean> => {
      const id = activeRef.current
      if (!id || isDraftSession(id)) return false
      try {
        return await window.piframe.pi.respondChatBlockRequest(id, requestId, response)
      } catch (err) {
        setError((err as Error).message)
        return false
      }
    },
    []
  )

  const dismissExtensionNotification = useCallback((noteId: string): void => {
    const id = activeRef.current
    if (!id) return
    const timer = notificationTimers.current.get(noteId)
    if (timer) {
      clearTimeout(timer)
      notificationTimers.current.delete(noteId)
    }
    const cur = notificationsBySession.current.get(id) ?? []
    const next = cur.filter((n) => n.id !== noteId)
    notificationsBySession.current.set(id, next)
    setExtensionNotifications(next)
  }, [])

  const setModel = useCallback(
    async (provider: string, modelId: string): Promise<void> => {
      const id = activeRef.current
      if (!id || busyRef.current.has(id) || activeTextRuns.current.has(id)) return
      setError(null)
      try {
        const session = await ensureMaterialized(id)
        const updated = await window.piframe.pi.setModel(session.id, provider, modelId)
        setSessions((current) =>
          sortSessions(current.map((s) => (s.id === updated.id ? updated : s)))
        )
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [ensureMaterialized]
  )

  const setThinkingLevel = useCallback(
    async (level: PiThinkingLevel): Promise<void> => {
      const id = activeRef.current
      if (!id || busyRef.current.has(id) || activeTextRuns.current.has(id)) return
      setError(null)
      try {
        const session = await ensureMaterialized(id)
        const updated = await window.piframe.pi.setThinkingLevel(session.id, level)
        setSessions((current) =>
          sortSessions(current.map((s) => (s.id === updated.id ? updated : s)))
        )
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [ensureMaterialized]
  )

  const searchSessions = useCallback(async (query: string): Promise<PiSessionSearchMatch[]> => {
    return window.piframe.pi.searchSessions(query)
  }, [])

  const setViewedSession = useCallback(async (sessionId: string | null): Promise<void> => {
    if (viewedSessionIdRef.current === sessionId) return
    viewedSessionIdRef.current = sessionId
    if (sessionId) {
      setSessions((current) =>
        current.map((s) => (s.id === sessionId && s.status === 'unread' ? { ...s, status: 'idle' } : s))
      )
    }
    await window.piframe.pi.setViewedSession(sessionId).catch(() => undefined)
  }, [])

  const activeSession = useMemo<PiSessionSummary | null>(() => {
    if (!activeId) return null
    if (draft && draft.id === activeId) return draft
    return sessions.find((s) => s.id === activeId) ?? null
  }, [activeId, draft, sessions])

  const messages = useMemo<PiChatMessage[]>(
    () => (activeId ? messagesBySession.get(activeId) ?? [] : []),
    [activeId, messagesBySession]
  )

  const streaming = activeId !== null && (busy.has(activeId) || streamingText !== null)

  return {
    currentWindowId,
    piEnvironment,
    liveState,
    sessions,
    activeId,
    activeSession,
    lastMaterialized,
    messages,
    queuedSteering,
    queuedFollowUp,
    streamingText,
    streamingThinking,
    liveTools,
    pendingExtensionDialog,
    pendingChatBlockRequest,
    extensionNotifications,
    extensionStatuses,
    extensionWidgets,
    extensionCommands,
    busy,
    streaming,
    models,
    voiceProviders,
    dictationProviders,
    loading,
    error,
    openSession,
    startNew,
    ensureMaterialized,
    syncSessionMessages,
    renameSession,
    deleteSession,
    send,
    abort,
    removeQueuedFollowUp,
    promoteQueuedFollowUp,
    respondExtensionDialog,
    respondChatBlockRequest,
    dismissExtensionNotification,
    setModel,
    setThinkingLevel,
    reloadResources,
    setProjectTrust,
    refreshSessions,
    searchSessions,
    setViewedSession,
    refreshCatalog,
    clearError: () => setError(null)
  }
}
