/**
 * High-level React hook orchestrating OpenAI Live voice-to-voice sessions in SideChatPanel.
 * Coordinates draft materialization, parallel WebRTC connection, pure timeline transcript
 * derivation, live background Pi client delegation, durable SessionManager persistence,
 * and graceful teardown.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PiChatMessage,
  PiSessionSummary,
  PiToolActivity,
  VoiceDelegationResult,
  VoiceProviderInfo
} from '@shared/types'
import {
  GoogleGeminiWsTransport,
  type GoogleGeminiWsTransportOptions
} from './google-live-transport'
import {
  buildVoiceTimeline,
  DELEGATION_OFFSET_TOLERANCE_MS,
  selectSettledPrefix,
  synthesizeDelegationTask,
  type TimelineDelegation,
  type TimelineTurn,
  toVoiceTurnCommit,
  type TranscriptFragment
} from './timeline'
import {
  cleanIpcErrorMessage,
  OpenAiWebRtcTransport,
  type OpenAiWebRtcTransportOptions,
  type VoiceAudioLevels,
  type VoiceTransportClient,
  type VoiceTransportEvent
} from './transport'

export type VoiceMode = 'idle' | 'entering' | 'active'
export type VoiceVisualState = 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error'

export interface VoiceOriginRect {
  left: number
  top: number
  width: number
  height: number
  paneWidth?: number
  paneHeight?: number
  paneLeft?: number
  paneTop?: number
}

export interface VoiceLiveTurn {
  id: string
  userItemId: string | null
  userText: string
  userTranscriptFinal: boolean
  assistantItemId: string | null
  preambleText: string
  assistantText: string
  assistantFinal: boolean
  tools: PiToolActivity[]
  delegating: boolean
  committed: boolean
  timestamp: number
}

export interface UseVoiceSessionOptions {
  activeId: string | null
  visible: boolean
  projectPath: string
  chatStreaming?: boolean
  voiceProviders?: readonly VoiceProviderInfo[]
  voiceProvider?: string | null
  voiceModel?: string | null
  voiceId?: string | null
  ensureMaterialized: (id: string, titleHint?: string) => Promise<PiSessionSummary>
  onSessionMessagesSynced?: (sessionId: string, messages: PiChatMessage[]) => void
  createTransport?: (options: OpenAiWebRtcTransportOptions) => VoiceTransportClient
  createGoogleTransport?: (options: GoogleGeminiWsTransportOptions) => VoiceTransportClient
}

export interface VoiceSessionState {
  mode: VoiceMode
  visualState: VoiceVisualState
  originRect: VoiceOriginRect | null
  activeSessionId: string | null
  muted: boolean
  statusText: string | null
  errorText: string | null
  turns: VoiceLiveTurn[]
  enter: (originRect?: VoiceOriginRect | null) => Promise<void>
  completeTransition: () => void
  hangUp: () => Promise<void>
  setMuted: (muted: boolean) => void
  toggleMute: () => void
  getLevels: () => VoiceAudioLevels
  clearError: () => void
}

const DEFAULT_LIVE_MODEL = 'gpt-live-1.2'
const VISUAL_STATE_POLL_MS = 120
const SPEAKING_OUTPUT_THRESHOLD = 0.03
const SPEAKING_RELEASE_MS = 350
const THINKING_THROTTLE_MS = 1_500
const ZERO_LEVELS: VoiceAudioLevels = { input: 0, output: 0 }

function upsertTool(list: PiToolActivity[], activity: PiToolActivity): PiToolActivity[] {
  const next = [...list]
  const idx = next.findIndex((item) => item.toolCallId === activity.toolCallId)
  if (idx >= 0) next[idx] = activity
  else next.push(activity)
  return next
}

/** Manages the complete voice-to-voice session lifecycle (OpenAI GPT-Live & Google Gemini Live). */
export function useVoiceSession({
  activeId,
  visible,
  projectPath,
  chatStreaming = false,
  voiceProviders = [],
  voiceProvider,
  voiceModel,
  voiceId,
  ensureMaterialized,
  onSessionMessagesSynced,
  createTransport,
  createGoogleTransport
}: UseVoiceSessionOptions): VoiceSessionState {
  const [mode, setMode] = useState<VoiceMode>('idle')
  const [visualState, setVisualState] = useState<VoiceVisualState>('connecting')
  const [originRect, setOriginRect] = useState<VoiceOriginRect | null>(null)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [muted, setMutedState] = useState(false)
  const [statusText, setStatusText] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [turns, setTurns] = useState<VoiceLiveTurn[]>([])

  const modeRef = useRef<VoiceMode>('idle')
  modeRef.current = mode
  const visualStateRef = useRef<VoiceVisualState>('connecting')
  visualStateRef.current = visualState
  const activeIdRef = useRef<string | null>(activeId)
  activeIdRef.current = activeId
  const mutedRef = useRef(muted)
  mutedRef.current = muted

  const ensureMaterializedRef = useRef(ensureMaterialized)
  ensureMaterializedRef.current = ensureMaterialized
  const onSyncedRef = useRef(onSessionMessagesSynced)
  onSyncedRef.current = onSessionMessagesSynced
  const createTransportRef = useRef(createTransport)
  createTransportRef.current = createTransport
  const createGoogleTransportRef = useRef(createGoogleTransport)
  createGoogleTransportRef.current = createGoogleTransport
  const voiceConfigRef = useRef({
    chatStreaming,
    voiceProviders,
    voiceProvider,
    voiceModel,
    voiceId
  })
  voiceConfigRef.current = {
    chatStreaming,
    voiceProviders,
    voiceProvider,
    voiceModel,
    voiceId
  }

  const generationRef = useRef(0)
  const materializingRef = useRef(false)
  const enteringFromIdRef = useRef<string | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const connectionIdRef = useRef<string | null>(null)
  const transportRef = useRef<VoiceTransportClient | null>(null)
  const unsubTransportRef = useRef<(() => void) | null>(null)
  const unsubEndedRef = useRef<(() => void) | null>(null)

  const resolvedProviderRef = useRef<string>('openai')
  const resolvedModelRef = useRef<string>(DEFAULT_LIVE_MODEL)

  const seqRef = useRef(0)
  const seenFragmentIdsRef = useRef(new Set<string>())
  const seenDelegationIdsRef = useRef(new Set<string>())
  const cancelledDelegationIdsRef = useRef(new Set<string>())
  const fragmentsRef = useRef<TranscriptFragment[]>([])
  const delegationsRef = useRef<TimelineDelegation[]>([])
  const committedTurnIdsRef = useRef(new Set<string>())
  const committingTurnIdsRef = useRef(new Set<string>())
  const turnTimestampsRef = useRef(new Map<string, number>())
  const activeDelegationCallIdRef = useRef<string | null>(null)
  const lastToolThinkingSentAtRef = useRef(0)
  const lastOutputActiveAtRef = useRef(0)
  const commitChainRef = useRef<Promise<void>>(Promise.resolve())

  const updateVisualState = useCallback((next: VoiceVisualState): void => {
    if (visualStateRef.current === next) return
    visualStateRef.current = next
    setVisualState(next)
  }, [])

  const rebuildTurns = useCallback((): TimelineTurn[] => {
    const built = buildVoiceTimeline(fragmentsRef.current, delegationsRef.current)
    const now = Date.now()
    const liveTurns: VoiceLiveTurn[] = built.map((turn, index) => {
      let timestamp = turnTimestampsRef.current.get(turn.id)
      if (timestamp === undefined) {
        timestamp = now
        turnTimestampsRef.current.set(turn.id, timestamp)
      }
      const committed = committedTurnIdsRef.current.has(turn.id)
      const committing = committingTurnIdsRef.current.has(turn.id)
      const hasAssistant = turn.assistantText.trim().length > 0
      return {
        id: turn.id,
        userItemId: turn.userItemId,
        userText: turn.userText,
        userTranscriptFinal:
          committed ||
          committing ||
          Boolean(turn.delegation) ||
          hasAssistant ||
          index < built.length - 1,
        assistantItemId: turn.assistantItemId,
        preambleText: turn.preambleText,
        assistantText: turn.assistantText,
        assistantFinal: committed || committing,
        tools: [...turn.tools],
        delegating: turn.delegating,
        committed,
        timestamp
      }
    })
    setTurns(liveTurns)
    return built
  }, [])

  const resetTracking = useCallback((): void => {
    seqRef.current = 0
    seenFragmentIdsRef.current.clear()
    seenDelegationIdsRef.current.clear()
    cancelledDelegationIdsRef.current.clear()
    fragmentsRef.current = []
    delegationsRef.current = []
    committedTurnIdsRef.current.clear()
    committingTurnIdsRef.current.clear()
    turnTimestampsRef.current.clear()
    activeDelegationCallIdRef.current = null
    lastToolThinkingSentAtRef.current = 0
    lastOutputActiveAtRef.current = 0
  }, [])

  const enqueueTurnCommit = useCallback(
    (
      targetSessionId: string,
      turn: TimelineTurn,
      options: {
        generation: number
        trackInSession: boolean
        provider: string
        model: string
        timestamp: number
      }
    ): void => {
      const commit = toVoiceTurnCommit(turn, options.provider, options.model, options.timestamp)
      if (!commit) {
        if (options.trackInSession && generationRef.current === options.generation) {
          committedTurnIdsRef.current.add(turn.id)
        }
        return
      }
      if (options.trackInSession) {
        committingTurnIdsRef.current.add(turn.id)
      }

      commitChainRef.current = commitChainRef.current
        .then(async () => {
          const synced = await window.piframe.voice.commitTurn({
            sessionId: targetSessionId,
            turn: commit
          })
          if (options.trackInSession && generationRef.current === options.generation) {
            committingTurnIdsRef.current.delete(turn.id)
            committedTurnIdsRef.current.add(turn.id)
          }
          onSyncedRef.current?.(targetSessionId, synced)
          if (
            options.trackInSession &&
            sessionIdRef.current === targetSessionId &&
            generationRef.current === options.generation
          ) {
            rebuildTurns()
          }
        })
        .catch(() => {
          if (options.trackInSession && generationRef.current === options.generation) {
            committingTurnIdsRef.current.delete(turn.id)
          }
        })
    },
    [rebuildTurns]
  )

  const commitSettledTurns = useCallback(
    (
      generation: number,
      targetSessionId: string,
      built: readonly TimelineTurn[],
      beforeTurnId?: string
    ): void => {
      const handled = new Set<string>([
        ...committedTurnIdsRef.current,
        ...committingTurnIdsRef.current
      ])
      const ready = selectSettledPrefix(built, handled, { beforeTurnId })
      const provider = resolvedProviderRef.current
      const model = resolvedModelRef.current
      for (const turn of ready) {
        const timestamp = turnTimestampsRef.current.get(turn.id) ?? Date.now()
        enqueueTurnCommit(targetSessionId, turn, {
          generation,
          trackInSession: true,
          provider,
          model,
          timestamp
        })
      }
    },
    [enqueueTurnCommit]
  )

  const runDelegation = useCallback(
    async (
      generation: number,
      targetSessionId: string,
      delegation: TimelineDelegation,
      task: string
    ): Promise<void> => {
      const delegationId = delegation.callId
      try {
        // Persist completed earlier voice turns before background child session seeds history.
        const builtBefore = buildVoiceTimeline(fragmentsRef.current, delegationsRef.current)
        const ownerTurn = builtBefore.find((turn) => turn.delegation?.callId === delegationId)
        commitSettledTurns(generation, targetSessionId, builtBefore, ownerTurn?.id)
        await commitChainRef.current
        if (
          generationRef.current !== generation ||
          activeDelegationCallIdRef.current !== delegationId
        ) {
          return
        }

        const result = await window.piframe.voice.delegate({
          sessionId: targetSessionId,
          callId: delegationId,
          task
        })
        if (
          generationRef.current !== generation ||
          activeDelegationCallIdRef.current !== delegationId
        ) {
          return
        }

        delegation.status = 'completed'
        delegation.result = result
        delegation.completedDurationMs = Math.max(0, Date.now() - delegation.createdWallMs)
        for (const child of result.childTools) {
          delegation.tools = upsertTool(delegation.tools, child)
        }
        activeDelegationCallIdRef.current = null
        setStatusText(null)
        updateVisualState('listening')
        rebuildTurns()
        transportRef.current?.sendCommentary(delegationId, result.outputForVoice)
      } catch (error) {
        if (
          generationRef.current !== generation ||
          activeDelegationCallIdRef.current !== delegationId
        ) {
          return
        }
        const message = cleanIpcErrorMessage(
          error instanceof Error ? error.message : String(error)
        )
        const settledAt = Date.now()
        const settledTools: PiToolActivity[] = delegation.tools
          .filter((tool) => tool.toolCallId !== delegationId && tool.toolName !== 'delegate_to_agent')
          .map((tool) =>
            tool.status === 'running'
              ? { ...tool, status: 'error', isError: true, endedAt: tool.endedAt ?? settledAt }
              : tool
          )
        const fallbackResult: VoiceDelegationResult = {
          ok: false,
          outputForVoice: `Background task failed: ${message}`,
          fullOutput: message,
          childTools: settledTools,
          backgroundProvider: null,
          backgroundModel: null,
          error: message
        }
        delegation.tools = settledTools
        delegation.status = 'completed'
        delegation.result = fallbackResult
        delegation.completedDurationMs = Math.max(0, settledAt - delegation.createdWallMs)
        activeDelegationCallIdRef.current = null
        setStatusText(null)
        updateVisualState('listening')
        rebuildTurns()
        transportRef.current?.sendCommentary(delegationId, fallbackResult.outputForVoice)
      }
    },
    [commitSettledTurns, rebuildTurns, updateVisualState]
  )

  const handleTransportEvent = useCallback(
    (generation: number, targetSessionId: string, event: VoiceTransportEvent): void => {
      if (generationRef.current !== generation) return

      switch (event.type) {
        case 'connected': {
          lastOutputActiveAtRef.current = 0
          updateVisualState('listening')
          setStatusText(null)
          setErrorText(null)
          break
        }

        case 'disconnected': {
          lastOutputActiveAtRef.current = 0
          if (modeRef.current !== 'idle' && event.reason) {
            setErrorText((prev) => prev ?? event.reason ?? null)
            updateVisualState('error')
            setStatusText(null)
          }
          break
        }

        case 'error': {
          setErrorText(event.message)
          if (!transportRef.current?.connected) {
            updateVisualState('error')
            setStatusText(null)
          }
          break
        }

        case 'input_transcript_delta': {
          if (seenFragmentIdsRef.current.has(event.eventId)) break
          seenFragmentIdsRef.current.add(event.eventId)
          fragmentsRef.current.push({
            eventId: event.eventId,
            role: 'user',
            delta: event.delta,
            startMs: event.startMs,
            endMs: event.endMs,
            seq: ++seqRef.current
          })
          const built = rebuildTurns()
          commitSettledTurns(generation, targetSessionId, built)
          break
        }

        case 'output_transcript_delta': {
          if (seenFragmentIdsRef.current.has(event.eventId)) break
          seenFragmentIdsRef.current.add(event.eventId)
          const fragment: TranscriptFragment = {
            eventId: event.eventId,
            role: 'assistant',
            delta: event.delta,
            startMs: event.startMs,
            endMs: event.endMs,
            seq: ++seqRef.current
          }
          fragmentsRef.current.push(fragment)

          // Any assistant speech observed while a delegation is still running is pre-delegation preamble.
          const activeCallId = activeDelegationCallIdRef.current
          if (activeCallId) {
            const activeDelegation = delegationsRef.current.find(
              (item) => item.callId === activeCallId && item.status === 'running'
            )
            if (activeDelegation) {
              activeDelegation.preambleCutoffEndMs = Math.max(
                activeDelegation.preambleCutoffEndMs ?? 0,
                fragment.endMs
              )
            }
          }

          const built = rebuildTurns()
          commitSettledTurns(generation, targetSessionId, built)
          break
        }

        case 'delegation_created': {
          if (seenDelegationIdsRef.current.has(event.delegationId)) break
          seenDelegationIdsRef.current.add(event.delegationId)

          // Immediately notify GPT-Live so it suppresses automatic timeout acknowledgments.
          transportRef.current?.sendThinking(
            event.delegationId,
            'Working on the user request with the background assistant.'
          )

          const prevCallId = activeDelegationCallIdRef.current
          if (prevCallId && prevCallId !== event.delegationId) {
            cancelledDelegationIdsRef.current.add(prevCallId)
            const prevDelegation = delegationsRef.current.find(
              (item) => item.callId === prevCallId
            )
            if (prevDelegation) {
              prevDelegation.status = 'cancelled'
            }
            void window.piframe.voice
              .cancelDelegation({ sessionId: targetSessionId, callId: prevCallId })
              .catch(() => {})
          }

          let preambleCutoffEndMs: number | undefined
          for (const frag of fragmentsRef.current) {
            if (frag.role !== 'assistant') continue
            if (
              event.offsetMs === 0 ||
              frag.endMs <= event.offsetMs + DELEGATION_OFFSET_TOLERANCE_MS
            ) {
              preambleCutoffEndMs = Math.max(preambleCutoffEndMs ?? 0, frag.endMs)
            }
          }

          const task =
            event.task && event.task.trim().length > 0
              ? event.task.trim()
              : synthesizeDelegationTask(fragmentsRef.current, event.offsetMs)
          const delegation: TimelineDelegation = {
            callId: event.delegationId,
            offsetMs: event.offsetMs,
            task,
            createdWallMs: Date.now(),
            seq: ++seqRef.current,
            status: 'running',
            preambleCutoffEndMs,
            tools: []
          }
          delegationsRef.current.push(delegation)
          activeDelegationCallIdRef.current = event.delegationId
          lastToolThinkingSentAtRef.current = 0
          updateVisualState('thinking')
          rebuildTurns()

          void runDelegation(generation, targetSessionId, delegation, task)
          break
        }

        case 'delegation_cancelled': {
          cancelledDelegationIdsRef.current.add(event.delegationId)
          const target = delegationsRef.current.find(
            (item) => item.callId === event.delegationId
          )
          if (target) {
            target.status = 'cancelled'
          }
          if (activeDelegationCallIdRef.current === event.delegationId) {
            activeDelegationCallIdRef.current = null
            setStatusText(null)
            updateVisualState('listening')
          }
          void window.piframe.voice
            .cancelDelegation({ sessionId: targetSessionId, callId: event.delegationId })
            .catch(() => {})
          rebuildTurns()
          break
        }

        case 'usage_updated':
          break
      }
    },
    [commitSettledTurns, rebuildTurns, runDelegation, updateVisualState]
  )

  const hangUp = useCallback(async (): Promise<void> => {
    const hadSession =
      modeRef.current !== 'idle' ||
      transportRef.current !== null ||
      connectionIdRef.current !== null
    if (!hadSession) return

    const closingGeneration = generationRef.current
    generationRef.current += 1

    const targetSessionId = sessionIdRef.current
    const connectionId = connectionIdRef.current
    const activeCallId = activeDelegationCallIdRef.current
    const pendingTurns = buildVoiceTimeline(fragmentsRef.current, delegationsRef.current)
    const alreadyHandled = new Set<string>([
      ...committedTurnIdsRef.current,
      ...committingTurnIdsRef.current
    ])
    const timestamps = new Map(turnTimestampsRef.current)
    const provider = resolvedProviderRef.current
    const model = resolvedModelRef.current

    activeDelegationCallIdRef.current = null

    unsubTransportRef.current?.()
    unsubTransportRef.current = null
    unsubEndedRef.current?.()
    unsubEndedRef.current = null

    const transport = transportRef.current
    transportRef.current = null

    connectionIdRef.current = null
    sessionIdRef.current = null
    enteringFromIdRef.current = null
    resetTracking()

    modeRef.current = 'idle'
    visualStateRef.current = 'connecting'
    setMode('idle')
    setVisualState('connecting')
    setOriginRect(null)
    setActiveSessionId(null)
    setMutedState(false)
    setStatusText(null)
    setErrorText(null)
    setTurns([])

    const closePromise = transport
      ? Promise.resolve(transport.close()).catch(() => {})
      : Promise.resolve()

    const cancelPromise =
      activeCallId && targetSessionId
        ? window.piframe.voice
            .cancelDelegation({ sessionId: targetSessionId, callId: activeCallId })
            .catch(() => {})
        : Promise.resolve()

    if (targetSessionId) {
      const toFlush = selectSettledPrefix(pendingTurns, alreadyHandled, { flushAll: true })
      for (const turn of toFlush) {
        enqueueTurnCommit(targetSessionId, turn, {
          generation: closingGeneration,
          trackInSession: false,
          provider,
          model,
          timestamp: timestamps.get(turn.id) ?? Date.now()
        })
      }
    }

    await Promise.all([closePromise, cancelPromise])

    if (connectionId) {
      await window.piframe.voice.end(connectionId).catch(() => {})
    }

    if (targetSessionId) {
      await commitChainRef.current.catch(() => {})
      try {
        const synced = await window.piframe.pi.getSessionMessages(targetSessionId)
        onSyncedRef.current?.(targetSessionId, synced)
      } catch {
        // Ignore refresh failures if project/session closed.
      }
    }
  }, [enqueueTurnCommit, resetTracking])

  const enter = useCallback(
    async (origin: VoiceOriginRect | null = null): Promise<void> => {
      if (modeRef.current !== 'idle') return
      if (voiceConfigRef.current.chatStreaming) {
        setErrorText('Wait for the current chat response to finish before starting voice mode.')
        return
      }
      const currentTabId = activeIdRef.current
      if (!currentTabId) return

      const generation = ++generationRef.current
      enteringFromIdRef.current = currentTabId
      resetTracking()

      modeRef.current = 'entering'
      visualStateRef.current = 'connecting'
      setMode('entering')
      setOriginRect(origin)
      setVisualState('connecting')
      setMutedState(false)
      setStatusText('Connecting…')
      setErrorText(null)
      setTurns([])

      const connectionId = crypto.randomUUID()
      connectionIdRef.current = connectionId

      try {
        materializingRef.current = true
        let session: PiSessionSummary
        try {
          session = await ensureMaterializedRef.current(currentTabId)
        } finally {
          materializingRef.current = false
        }
        if (generationRef.current !== generation) return
        const targetSessionId = session.id
        sessionIdRef.current = targetSessionId
        setActiveSessionId(targetSessionId)
        if (
          activeIdRef.current !== null &&
          activeIdRef.current !== targetSessionId &&
          activeIdRef.current !== currentTabId
        ) {
          void hangUp()
          return
        }

        const permission = await window.piframe.voice.begin(connectionId)
        if (generationRef.current !== generation) {
          void window.piframe.voice.end(connectionId).catch(() => {})
          return
        }
        if (!permission.granted) {
          throw new Error(permission.error || 'Allow microphone access to use voice mode.')
        }

        unsubEndedRef.current = window.piframe.voice.onEnded(() => {
          if (generationRef.current === generation) {
            void hangUp()
          }
        })

        const cfg = voiceConfigRef.current
        const preferredId = cfg.voiceProvider ?? null
        const providers = cfg.voiceProviders ?? []
        const targetProviderInfo = preferredId
          ? providers.find((p) => p.id === preferredId) ?? null
          : providers.find((p) => p.available) ?? providers[0] ?? null
        const useWebSocket = targetProviderInfo?.transport === 'websocket'

        let transport: VoiceTransportClient
        if (useWebSocket) {
          const result = await window.piframe.voice.connect(connectionId, {
            sessionId: targetSessionId,
            providerId: cfg.voiceProvider ?? undefined,
            model: cfg.voiceModel ?? undefined,
            voice: cfg.voiceId ?? undefined
          })
          if (generationRef.current !== generation) {
            void window.piframe.voice.end(connectionId).catch(() => {})
            return
          }
          if (result.transport !== 'websocket') {
            throw new Error(`Unsupported voice transport: ${result.transport}`)
          }
          resolvedProviderRef.current = result.providerId
          resolvedModelRef.current = result.model
          const googleFactory = createGoogleTransportRef.current
          const wsOpts: GoogleGeminiWsTransportOptions = {
            url: result.url,
            protocols: result.protocols,
            setupPayload: result.setupPayload
          }
          transport = googleFactory
            ? googleFactory(wsOpts)
            : new GoogleGeminiWsTransport(wsOpts)
        } else {
          const exchangeSdp = async (offerSdp: string): Promise<string> => {
            const latestCfg = voiceConfigRef.current
            const result = await window.piframe.voice.connect(connectionId, {
              sessionId: targetSessionId,
              providerId: latestCfg.voiceProvider ?? undefined,
              model: latestCfg.voiceModel ?? undefined,
              voice: latestCfg.voiceId ?? undefined,
              offerSdp
            })
            if (result.transport !== 'webrtc-sdp') {
              throw new Error(`Unsupported voice transport: ${result.transport}`)
            }
            resolvedProviderRef.current = result.providerId
            resolvedModelRef.current = result.model
            return result.answerSdp
          }

          const factory = createTransportRef.current
          transport = factory
            ? factory({ exchangeSdp })
            : new OpenAiWebRtcTransport({ exchangeSdp })
        }
        transportRef.current = transport

        unsubTransportRef.current = transport.onEvent((event) => {
          handleTransportEvent(generation, targetSessionId, event)
        })

        await transport.connect()
        if (generationRef.current !== generation) {
          void Promise.resolve(transport.close()).catch(() => {})
          return
        }
        if (mutedRef.current) {
          transport.setMuted(true)
        }
      } catch (error) {
        if (generationRef.current !== generation) return
        const message = cleanIpcErrorMessage(
          error instanceof Error ? error.message : String(error)
        )
        const failedTransport = transportRef.current
        transportRef.current = null
        if (failedTransport) {
          void Promise.resolve(failedTransport.close()).catch(() => {})
        }
        unsubTransportRef.current?.()
        unsubTransportRef.current = null
        unsubEndedRef.current?.()
        unsubEndedRef.current = null

        if (connectionIdRef.current === connectionId) {
          connectionIdRef.current = null
          void window.piframe.voice.end(connectionId).catch(() => {})
        }

        updateVisualState('error')
        setStatusText(null)
        setErrorText(message)
      }
    },
    [handleTransportEvent, hangUp, resetTracking, updateVisualState]
  )

  const completeTransition = useCallback((): void => {
    setMode((current) => {
      if (current === 'entering') {
        modeRef.current = 'active'
        return 'active'
      }
      return current
    })
  }, [])

  const setMuted = useCallback((next: boolean): void => {
    mutedRef.current = next
    setMutedState(next)
    transportRef.current?.setMuted(next)
  }, [])

  const toggleMute = useCallback((): void => {
    setMuted(!mutedRef.current)
  }, [setMuted])

  const getLevels = useCallback((): VoiceAudioLevels => {
    return transportRef.current?.getLevels() ?? ZERO_LEVELS
  }, [])

  const clearError = useCallback((): void => {
    setErrorText(null)
  }, [])

  // Derive speaking / listening / thinking smoothly from remote audio levels + delegation state.
  useEffect(() => {
    if (mode === 'idle') return
    const timer = setInterval(() => {
      const transport = transportRef.current
      if (!transport?.connected) return

      let next: VoiceVisualState
      if (activeDelegationCallIdRef.current !== null) {
        next = 'thinking'
      } else {
        const { output } = transport.getLevels()
        const now = Date.now()
        if (output > SPEAKING_OUTPUT_THRESHOLD) {
          lastOutputActiveAtRef.current = now
          next = 'speaking'
        } else if (
          lastOutputActiveAtRef.current > 0 &&
          now - lastOutputActiveAtRef.current < SPEAKING_RELEASE_MS
        ) {
          next = 'speaking'
        } else {
          next = 'listening'
        }
      }

      updateVisualState(next)
    }, VISUAL_STATE_POLL_MS)

    return () => clearInterval(timer)
  }, [mode, updateVisualState])

  // Subscribe to background Pi tool events while voice mode is live.
  useEffect(() => {
    if (mode === 'idle') return
    const unsubscribe = window.piframe.pi.onEvent((event) => {
      const targetSessionId = sessionIdRef.current
      if (!targetSessionId || event.sessionId !== targetSessionId) return
      if (
        event.type !== 'tool_start' &&
        event.type !== 'tool_update' &&
        event.type !== 'tool_end'
      ) {
        return
      }

      const activeCallId = activeDelegationCallIdRef.current
      if (!activeCallId) return
      const delegation = delegationsRef.current.find(
        (item) => item.callId === activeCallId && item.status === 'running'
      )
      if (!delegation) return

      // Ignore late/error tool events emitted for cancelled or superseded delegations,
      // and never surface the synthetic outer delegate_to_agent wrapper in the UI.
      if (cancelledDelegationIdsRef.current.has(event.activity.toolCallId)) return
      if (
        event.activity.toolName === 'delegate_to_agent' ||
        event.activity.toolCallId === activeCallId
      ) {
        return
      }
      if (
        (event.type === 'tool_update' || event.type === 'tool_end') &&
        !delegation.tools.some((item) => item.toolCallId === event.activity.toolCallId) &&
        delegationsRef.current.some(
          (other) =>
            other !== delegation &&
            other.tools.some((item) => item.toolCallId === event.activity.toolCallId)
        )
      ) {
        return
      }

      delegation.tools = upsertTool(delegation.tools, event.activity)
      if (event.type === 'tool_start') {
        const label = event.activity.label || event.activity.toolName
        const now = Date.now()
        if (now - lastToolThinkingSentAtRef.current >= THINKING_THROTTLE_MS) {
          lastToolThinkingSentAtRef.current = now
          transportRef.current?.sendThinking(activeCallId, `Running ${label}...`)
        }
      }
      rebuildTurns()
    })
    return unsubscribe
  }, [mode, rebuildTurns])

  // Hang up cleanly if side chat closes.
  useEffect(() => {
    if (!visible && modeRef.current !== 'idle') {
      void hangUp()
    }
  }, [visible, hangUp])

  // Hang up cleanly if user switches to a different tab (ignoring draft -> materialized rename).
  useEffect(() => {
    if (modeRef.current === 'idle' || materializingRef.current) return
    if (activeId !== sessionIdRef.current && activeId !== enteringFromIdRef.current) {
      void hangUp()
    }
  }, [activeId, hangUp])

  // Hang up cleanly on project change.
  const prevProjectRef = useRef(projectPath)
  useEffect(() => {
    if (prevProjectRef.current !== projectPath) {
      prevProjectRef.current = projectPath
      if (modeRef.current !== 'idle') {
        void hangUp()
      }
    }
  }, [projectPath, hangUp])

  // Hang up cleanly on unmount.
  useEffect(() => {
    return () => {
      if (
        modeRef.current !== 'idle' ||
        transportRef.current !== null ||
        connectionIdRef.current !== null
      ) {
        void hangUp()
      }
    }
  }, [hangUp])

  return {
    mode,
    visualState,
    originRect,
    activeSessionId,
    muted,
    statusText,
    errorText,
    turns,
    enter,
    completeTransition,
    hangUp,
    setMuted,
    toggleMute,
    getLevels,
    clearError
  }
}
