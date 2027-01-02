import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  DragEvent as ReactDragEvent,
  JSX,
  PointerEvent as ReactPointerEvent
} from 'react'
import type {
  ChatAttachment,
  ChatAttachmentStorageStats,
  ChatQuote,
  PiChatMessage,
  PiLiveState,
  PiModelInfo,
  PiQueueMode,
  PiSessionSummary,
  PiStreamingBehavior,
  PiThinkingLevel,
  PiToolActivity,
  ProviderSubscriptionLimits,
  ThemeState
} from '@shared/types'
import { Button, IconButton } from '@piframe/ui/react'
import { highlightCodeBlocks, quoteSelectionText, renderMarkdown, resolveProjectFileHref } from '../../core'
import ActionButton, { Icon } from '../components/ActionButton'
import ConfirmDialog, { type ConfirmRequest } from '../components/ConfirmDialog'
import Menu, { type MenuItem } from '../components/Menu'
import { ProviderLogo } from '../components/ProviderLogo'
import { ToolActivityIcon } from '../components/ToolActivityIcon'
import Tooltip from '../components/Tooltip'
import {
  createExtensionRpcApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ChatBlockContext,
  type ExtensionModuleLoader
} from '../extensions/ExtensionHost'
import type { ExtensionRegistryState } from '../extensions/useExtensions'
import type { SettingsTab } from '../settings/SettingsModal'
import { useAutoGrow } from './useAutoGrow'
import { useChatScroll } from './useChatScroll'
import { useComposerDraft } from './useComposerDraft'
import { isDraftSession, type PiChatState } from './usePiChat'
import SessionsView from './SessionsView'
import ExtensionDialog from './ExtensionDialog'
import {
  DictationSpinnerIcon,
  DictationStopIcon,
  MicIcon,
  VoiceModeIcon
} from '../voice/VoiceIcons'
import { VoiceBottomBar } from '../voice/VoiceBottomBar'
import { VoiceTransitionOverlay, warmVoiceTransition } from '../voice/VoiceTransitionOverlay'
import { warmWebRtcFactory } from '../voice/transport'
import { useDictation } from '../dictation/useDictation'
import { useVoiceSession, type VoiceLiveTurn } from '../voice/useVoiceSession'

export interface SideChatPanelProps {
  projectPath: string
  visible: boolean
  width: number
  expanded?: boolean
  sessionsWidth?: number
  textScale: number
  chat: PiChatState
  voiceProvider?: string | null
  voiceModel?: string | null
  voiceId?: string | null
  dictationProvider?: string | null
  dictationModel?: string | null
  quote: ChatQuote | null
  extensions?: ExtensionRegistryState
  themeState?: ThemeState
  moduleLoader?: ExtensionModuleLoader
  onQuoteClear: () => void
  onAskAbout: (quote: ChatQuote) => void
  onWidthChange: (width: number) => void
  onSessionsWidthChange?: (width: number) => void
  onOpenSettings: (tab?: SettingsTab) => void
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}

const MIN_WIDTH = 320
const MIN_CONTENT = 300
const MIN_SESSIONS_WIDTH = 220
const MAX_SESSIONS_WIDTH = 600

const THINKING_LABELS: Record<PiThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

function formatLimitReset(resetAt: number, now = Date.now()): string {
  const diffMs = resetAt - now
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Resetting'
  const totalMinutes = Math.ceil(diffMs / 60_000)
  if (totalMinutes < 60) return `resets in ${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours < 24) {
    return minutes > 0 ? `resets in ${hours}h ${minutes}m` : `resets in ${hours}h`
  }
  const date = new Date(resetAt)
  const weekday = date.toLocaleDateString(undefined, { weekday: 'short' })
  const time = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
  return `resets ${weekday} ${time}`
}

function hasExpiredLimitWindow(limits: ProviderSubscriptionLimits, now = Date.now()): boolean {
  return limits.windows.some((w) => w.resetAt !== undefined && w.resetAt <= now)
}

const STANDARD_THINKING_LEVELS: PiThinkingLevel[] = ['off', 'low', 'medium', 'high']

function ChatHeaderTitle({
  sessionId,
  title
}: {
  sessionId: string | null
  title: string
}): JSX.Element {
  const ref = useRef<HTMLSpanElement | null>(null)
  const previous = useRef<{ sessionId: string | null; title: string } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    const before = previous.current
    previous.current = { sessionId, title }
    if (
      !el ||
      !before ||
      before.sessionId !== sessionId ||
      before.title === title ||
      typeof el.animate !== 'function' ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    ) {
      return
    }
    const reveal = el.animate(
      [
        { opacity: 0, transform: 'translateY(4px)', filter: 'blur(2px)' },
        { opacity: 1, transform: 'translateY(0)', filter: 'blur(0)' }
      ],
      { duration: 240, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' }
    )
    return () => reveal.cancel()
  }, [sessionId, title])

  return (
    <span ref={ref} className="sidechat-title" title={title}>
      {title}
    </span>
  )
}

function formatTimestamp(ms: number): { short: string; full: string } {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return { short: '', full: '' }
  const today = date.toDateString() === new Date().toDateString()
  const short = new Intl.DateTimeFormat(undefined, {
    ...(today ? {} : { month: 'short', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(date)
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' }).format(date)
  return { short, full }
}

export function quoteLabelText(quote: ChatQuote): string {
  if (quote.source === 'answer') return 'From an answer'
  const file = quote.filePath ? quote.filePath.split('/').pop() ?? quote.filePath : null
  if (file) {
    const lines =
      quote.lineStart !== undefined
        ? quote.lineEnd && quote.lineEnd !== quote.lineStart
          ? `:${quote.lineStart}-${quote.lineEnd}`
          : `:${quote.lineStart}`
        : ''
    return `${file}${lines}`
  }
  const metaLabel = typeof quote.meta?.['label'] === 'string' ? quote.meta['label'].trim() : ''
  if (metaLabel) return metaLabel
  return 'From selection'
}

/** Attached passage card: the same in the composer (with `onRemove`) and in the sent message. */
function QuoteCard({ quote, onRemove }: { quote: ChatQuote; onRemove?: () => void }): JSX.Element {
  return (
    <div className="sidechat-quote">
      <div className="sidechat-quote-head">
        <div className="sidechat-quote-title">
          <span className="sidechat-quote-label">{quoteLabelText(quote)}</span>
        </div>
        {onRemove && (
          <IconButton
            icon="close"
            size="sm"
            aria-label="Remove attached passage"
            tooltip="Remove attached passage"
            onClick={onRemove}
          />
        )}
      </div>
      <blockquote>{quote.text}</blockquote>
    </div>
  )
}

function SendIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M8 13V3.5M3.5 7.5 8 3l4.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function StopIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

function ThinkIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M8 1.9a4.2 4.2 0 0 0-2.55 7.55c.45.35.7.85.7 1.4v.6h3.7v-.6c0-.55.25-1.05.7-1.4A4.2 4.2 0 0 0 8 1.9ZM6.4 13.9h3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function AttachIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
      <path
        d="M11.6 4.7 6.3 10a1.65 1.65 0 1 1-2.33-2.33l5.7-5.7a2.85 2.85 0 0 1 4.03 4.03l-6 6a4.05 4.05 0 0 1-5.73-5.73l5.15-5.15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true
  return /mac/i.test(navigator.platform || navigator.userAgent || '')
}

function QueueSteerIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d="M3 8h10M9 4l4 4-4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function QueueEditIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d="M11.5 2.5a1.5 1.5 0 0 1 2.12 2.12L6.2 12.04l-3 .78.78-3 7.52-7.32Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function QueueDeleteIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d="M3.2 4.5h9.6M6 4.5V3.1c0-.33.27-.6.6-.6h2.8c.33 0 .6.27.6.6v1.4m-5.2 0 .5 8.1c.02.5.43.9.93.9h3.54c.5 0 .91-.4.93-.9l.5-8.1M6.8 7.2v4M9.2 7.2v4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function QueueChevronIcon({ expanded }: { expanded: boolean }): JSX.Element {
  return (
    <svg
      className={`sidechat-queue-chevron${expanded ? ' expanded' : ''}`}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.5 4.25 6 7.75l3.5-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function QueuedFollowUpPill({
  items,
  onSteer,
  onEdit,
  onDelete
}: {
  items: PiChatMessage[]
  onSteer: (index: number) => void
  onEdit: (index: number) => void
  onDelete: (index: number) => void
}): JSX.Element | null {
  const [expanded, setExpanded] = useState(true)
  if (items.length === 0) return null

  return (
    <div className="sidechat-queue-pill" role="region" aria-label="Queued follow-up messages">
      <button
        type="button"
        className="sidechat-queue-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="sidechat-queue-title">Queued Messages</span>
        <span className="sidechat-queue-count">{items.length}</span>
        <span className="sidechat-queue-hint">Sends after agent finishes working</span>
        <QueueChevronIcon expanded={expanded} />
      </button>
      {expanded && (
        <div className="sidechat-queue-list">
          {items.map((item, index) => {
            const label =
              item.text.trim() ||
              (item.attachments && item.attachments.length > 0
                ? `[${item.attachments.length} attachment${item.attachments.length === 1 ? '' : 's'}]`
                : item.quote
                  ? item.quote.text
                  : '(Empty message)')
            return (
              <div key={item.id} className="sidechat-queue-item">
                <span className="sidechat-queue-text" title={label}>
                  {label}
                </span>
                <div className="sidechat-queue-actions">
                  <button
                    type="button"
                    className="sidechat-queue-btn"
                    title="Send as steering message"
                    aria-label="Send as steering message"
                    onClick={() => onSteer(index)}
                  >
                    <QueueSteerIcon />
                  </button>
                  <button
                    type="button"
                    className="sidechat-queue-btn"
                    title="Edit queued message"
                    aria-label="Edit queued message"
                    onClick={() => onEdit(index)}
                  >
                    <QueueEditIcon />
                  </button>
                  <button
                    type="button"
                    className="sidechat-queue-btn danger"
                    title="Remove queued message"
                    aria-label="Remove queued message"
                    onClick={() => onDelete(index)}
                  >
                    <QueueDeleteIcon />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function formatAttachmentSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024)
    return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  return `${bytes} B`
}

function hasMediaDragPayload(event: ReactDragEvent): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return types.includes('Files') || types.includes('text/x-piframe-entry')
}

function getFileAttachmentIconName(name: string): 'fileCode' | 'fileText' | 'file' {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
  if (
    /^(ts|tsx|js|jsx|mjs|cjs|py|json|yaml|yml|toml|sh|bash|zsh|css|scss|html|sql|go|rs|java|c|cpp|h|hpp|rb|php|swift|kt)$/.test(
      ext
    )
  ) {
    return 'fileCode'
  }
  if (/^(md|markdown|txt|csv|tsv|log|pdf|doc|docx|rtf|xml)$/.test(ext)) {
    return 'fileText'
  }
  return 'file'
}

function ComposerAttachments({
  attachments,
  supportsImages,
  onRemove
}: {
  attachments: ChatAttachment[]
  supportsImages: boolean
  onRemove: (attachment: ChatAttachment) => void
}): JSX.Element | null {
  if (attachments.length === 0) return null
  return (
    <div className="sidechat-attachments" aria-label="Attached files">
      {attachments.map((att) => {
        const isImage = att.kind === 'image'
        const unsupported = isImage && !supportsImages
        const subText = unsupported
          ? 'Unsupported by model'
          : att.kind === 'file' && att.source === 'project'
            ? `${formatAttachmentSize(att.size)} · Project`
            : formatAttachmentSize(att.size)
        const tooltip =
          att.kind === 'file' && att.filePath
            ? `${att.filePath} (${formatAttachmentSize(att.size)})`
            : `${att.name} (${formatAttachmentSize(att.size)})`
        return (
          <div
            key={att.id}
            className={`sidechat-attachment-chip ${isImage ? 'image' : 'file'}${unsupported ? ' unsupported' : ''}`}
            title={tooltip}
          >
            {isImage ? (
              <img className="sidechat-attachment-thumb" src={att.url} alt={att.name} />
            ) : (
              <span className="sidechat-attachment-file-icon" aria-hidden="true">
                <Icon name={getFileAttachmentIconName(att.name)} size={16} />
              </span>
            )}
            <div className="sidechat-attachment-meta">
              <span className="sidechat-attachment-name">{att.name}</span>
              <span className="sidechat-attachment-sub">{subText}</span>
            </div>
            <button
              type="button"
              className="sidechat-attachment-remove"
              title={`Remove ${att.name}`}
              aria-label={`Remove ${att.name}`}
              onClick={() => onRemove(att)}
            >
              ✕
            </button>
          </div>
        )
      })}
    </div>
  )
}

function MessageAttachments({
  attachments,
  onOpenImage,
  onOpenProjectFile
}: {
  attachments: ChatAttachment[]
  onOpenImage: (attachment: ChatAttachment) => void
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}): JSX.Element | null {
  if (attachments.length === 0) return null
  return (
    <div className="chat-message-attachments">
      {attachments.map((att) => {
        if (att.kind === 'image') {
          return (
            <button
              key={att.id}
              type="button"
              className="chat-attachment-image-btn"
              title={att.name}
              aria-label={`View image ${att.name}`}
              onClick={() => onOpenImage(att)}
            >
              <img src={att.url} alt={att.name} loading="lazy" />
            </button>
          )
        }
        const isMissing = Boolean(att.missing)
        const isProject = att.source === 'project'
        const metaParts: string[] = []
        if (isMissing) {
          metaParts.push('Cleaned up')
        } else {
          if (att.size > 0) metaParts.push(formatAttachmentSize(att.size))
          if (isProject) metaParts.push('Project')
        }
        const subText = metaParts.join(' · ')
        const tooltip = isMissing
          ? `${att.name} (Cleaned up from disk)`
          : isProject
            ? `Open ${att.filePath ?? att.name}`
            : `Reveal ${att.name}`
        return (
          <button
            key={att.id}
            type="button"
            className={`chat-attachment-file-btn${isMissing ? ' missing' : ''}`}
            disabled={isMissing}
            title={tooltip}
            aria-label={isMissing ? `${att.name} (Cleaned up)` : tooltip}
            onClick={() => {
              if (isMissing || !att.filePath) return
              if (isProject) {
                void onOpenProjectFile?.(att.filePath)
              } else {
                void window.piframe?.pi?.revealAttachment?.(att.filePath).catch(() => undefined)
              }
            }}
          >
            <span className="chat-attachment-file-icon" aria-hidden="true">
              <Icon name={getFileAttachmentIconName(att.name)} size={15} />
            </span>
            <span className="chat-attachment-file-info">
              <span className="chat-attachment-file-name">{att.name}</span>
              {subText && <span className="chat-attachment-file-sub">{subText}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

const AssistantMarkdown = memo(function AssistantMarkdown({
  source,
  projectPath,
  onOpenProjectFile
}: {
  source: string
  projectPath?: string
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdown(source, { projectPath }), [source, projectPath])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    void highlightCodeBlocks(el)
  }, [html])

  return (
    <div
      ref={ref}
      className="chat-body prose"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(event) => {
        const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
        if (!anchor) return
        const href = anchor.getAttribute('href') ?? ''
        event.preventDefault()
        if (/^https?:\/\//i.test(href)) {
          void window.piframe.app.openExternal(href)
          return
        }
        if (!onOpenProjectFile || !projectPath) return
        const relPath = resolveProjectFileHref(href, projectPath)
        if (relPath) {
          void onOpenProjectFile(relPath)
        }
      }}
    />
  )
})

function ToolChevronIcon({ expanded }: { expanded: boolean }): JSX.Element {
  return (
    <svg
      className={`chat-tool-chevron${expanded ? ' expanded' : ''}`}
      viewBox="0 0 12 12"
      width="11"
      height="11"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4.25 2.5 7.75 6l-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function getTopLevelTools(tools: readonly PiToolActivity[]): PiToolActivity[] {
  if (!tools.length) return []
  const byId = new Map<string, PiToolActivity>()
  const order: string[] = []
  for (const tool of tools) {
    if (!byId.has(tool.toolCallId)) order.push(tool.toolCallId)
    byId.set(tool.toolCallId, tool)
  }
  const deduped = order.map((id) => byId.get(id)!)
  const childIds = new Set<string>()
  for (const tool of deduped) {
    if (tool.childTools) {
      for (const child of tool.childTools) {
        childIds.add(child.toolCallId)
      }
    }
  }
  return deduped.filter((tool) => !childIds.has(tool.toolCallId))
}

function filterRunningTools(tools: readonly PiToolActivity[]): PiToolActivity[] {
  const result: PiToolActivity[] = []
  for (const tool of tools) {
    const runningChildren = tool.childTools?.length ? filterRunningTools(tool.childTools) : []
    if (tool.status === 'running' || runningChildren.length > 0) {
      if (tool.childTools?.length) {
        const { childTools: _allChildren, ...rest } = tool
        result.push(runningChildren.length > 0 ? { ...rest, childTools: runningChildren } : rest)
      } else {
        result.push(tool)
      }
    }
  }
  return result
}

function ToolActivityCard({
  activity,
  sessionId
}: {
  activity: PiToolActivity
  sessionId?: string | null
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [fullOutput, setFullOutput] = useState<string | null>(null)
  const [loadingFullOutput, setLoadingFullOutput] = useState(false)

  useEffect(() => {
    setFullOutput(null)
    setLoadingFullOutput(false)
  }, [sessionId, activity.toolCallId])

  useEffect(() => {
    if (
      !expanded ||
      !activity.outputTruncated ||
      activity.status === 'running' ||
      fullOutput !== null ||
      !sessionId ||
      isDraftSession(sessionId)
    ) {
      return
    }
    const loader = window.piframe?.pi?.getToolResultOutput
    if (typeof loader !== 'function') return

    let cancelled = false
    setLoadingFullOutput(true)
    void loader(sessionId, activity.toolCallId)
      .then((text) => {
        if (!cancelled && typeof text === 'string' && text.length > 0) {
          setFullOutput(text)
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingFullOutput(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    expanded,
    activity.outputTruncated,
    activity.status,
    activity.toolCallId,
    fullOutput,
    sessionId
  ])

  const displayedOutput = fullOutput ?? activity.outputPreview
  const hasDetails = Boolean(
    (activity.args && Object.keys(activity.args).length > 0) || displayedOutput
  )
  const title = activity.label || activity.toolName
  const statusLabel =
    activity.status === 'running'
      ? 'Running'
      : activity.status === 'blocked'
        ? 'Blocked'
        : activity.status === 'error'
          ? 'Error'
          : 'Done'

  return (
    <div className={`project-tool-card ${activity.status}`}>
      <button
        type="button"
        className={`project-tool-activity${activity.status === 'running' ? ' running' : ''}${hasDetails ? ' expandable' : ''}`}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={() => {
          if (hasDetails) setExpanded((open) => !open)
        }}
      >
        <ToolActivityIcon />
        <span title={title}>{title}</span>
        <span className="project-tool-status">{statusLabel}</span>
        {hasDetails && <ToolChevronIcon expanded={expanded} />}
      </button>
      {expanded && hasDetails && (
        <div className="project-tool-body">
          {activity.args && Object.keys(activity.args).length > 0 && (
            <div className="project-tool-body-section">
              <span className="project-tool-body-label">Arguments</span>
              {JSON.stringify(activity.args, null, 2)}
            </div>
          )}
          {displayedOutput && (
            <div className="project-tool-body-section">
              <span className="project-tool-body-label">
                Output{loadingFullOutput ? ' · Loading…' : ''}
              </span>
              {displayedOutput}
            </div>
          )}
        </div>
      )}
      {activity.childTools && activity.childTools.length > 0 && (
        <div
          className="project-tool-children"
          style={{
            padding: '0 0.45rem 0.45rem 0.85rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.3rem'
          }}
        >
          {activity.childTools.map((child) => (
            <ToolActivityCard key={child.toolCallId} activity={child} sessionId={sessionId} />
          ))}
        </div>
      )}
    </div>
  )
}

function ToolActivityList({
  tools,
  sessionId
}: {
  tools: PiToolActivity[]
  sessionId?: string | null
}): JSX.Element | null {
  const topLevel = useMemo(() => getTopLevelTools(tools), [tools])
  if (!topLevel.length) return null

  return (
    <div className="project-tool-list" data-ask="none">
      {topLevel.map((tool) => (
        <ToolActivityCard key={tool.toolCallId} activity={tool} sessionId={sessionId} />
      ))}
    </div>
  )
}

function MessageToolCalls({
  tools,
  sessionId
}: {
  tools: PiToolActivity[]
  sessionId: string | null
}): JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  const topLevel = useMemo(() => getTopLevelTools(tools), [tools])
  if (!topLevel.length) return null

  const label = topLevel.length === 1 ? '1 tool call' : `${topLevel.length} tool calls`

  return (
    <div className={`chat-tool-summary${expanded ? ' expanded' : ''}`} data-ask="none">
      <button
        type="button"
        className="chat-tool-summary-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <ToolActivityIcon />
        <span>{label}</span>
        <ToolChevronIcon expanded={expanded} />
      </button>
      {expanded && <ToolActivityList tools={topLevel} sessionId={sessionId} />}
    </div>
  )
}

function formatThinkingDuration(ms?: number): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

function ThinkingBlock({
  thinking,
  durationMs,
  streaming = false,
  expandedOverride,
  onToggleExpanded,
  projectPath,
  onOpenProjectFile
}: {
  thinking: string
  durationMs?: number
  streaming?: boolean
  expandedOverride?: boolean
  onToggleExpanded?: (nextExpanded: boolean) => void
  projectPath?: string
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}): JSX.Element | null {
  const trimmed = thinking.trim()
  const [localExpanded, setLocalExpanded] = useState(
    expandedOverride !== undefined ? expandedOverride : Boolean(streaming)
  )
  const [measuredDurationMs, setMeasuredDurationMs] = useState<number | undefined>(undefined)
  const streamStartRef = useRef<number | null>(streaming ? Date.now() : null)
  const userToggledRef = useRef(false)
  const pinnedRef = useRef(true)
  const bodyRef = useRef<HTMLDivElement>(null)
  const expanded = expandedOverride !== undefined ? expandedOverride : localExpanded

  useEffect(() => {
    if (streaming) {
      if (streamStartRef.current === null) {
        streamStartRef.current = Date.now()
      }
    } else if (streamStartRef.current !== null) {
      setMeasuredDurationMs(Math.max(1, Date.now() - streamStartRef.current))
      streamStartRef.current = null
    }
    if (expandedOverride === undefined && !userToggledRef.current) {
      setLocalExpanded(Boolean(streaming))
    }
  }, [streaming, expandedOverride])

  useEffect(() => {
    if (!streaming || !expanded) return
    const el = bodyRef.current
    if (!el || !pinnedRef.current) return
    el.scrollTop = el.scrollHeight
  }, [trimmed, streaming, expanded])

  if (!trimmed) return null

  const durationText = formatThinkingDuration(durationMs ?? measuredDurationMs)
  const label = streaming ? 'Thinking…' : durationText ? `Thought for ${durationText}` : 'Thought'

  return (
    <div
      className={`chat-thinking${expanded ? ' expanded' : ''}${streaming ? ' streaming' : ''}`}
      data-ask="none"
    >
      <button
        type="button"
        className="chat-thinking-toggle"
        aria-expanded={expanded}
        onClick={() => {
          const next = !expanded
          userToggledRef.current = true
          setLocalExpanded(next)
          onToggleExpanded?.(next)
        }}
      >
        <span className="chat-thinking-label">{label}</span>
        <ToolChevronIcon expanded={expanded} />
      </button>
      {expanded && (
        <div
          ref={bodyRef}
          className="chat-thinking-body"
          onScroll={(event) => {
            const el = event.currentTarget
            pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
          }}
        >
          <AssistantMarkdown
            source={trimmed}
            projectPath={projectPath}
            onOpenProjectFile={onOpenProjectFile}
          />
        </div>
      )}
    </div>
  )
}

interface DisplayTurn {
  key: string
  message: PiChatMessage
  messageIndex: number
  tools: PiToolActivity[]
  thinking?: string
  thinkingDurationMs?: number
}

function joinThinking(parts: readonly string[]): string | undefined {
  const nonEmpty = parts.map((part) => part.trim()).filter(Boolean)
  return nonEmpty.length > 0 ? nonEmpty.join('\n\n') : undefined
}

function buildDisplayTurns(
  messages: readonly PiChatMessage[],
  extensions: ExtensionRegistryState | undefined,
  pendingToolCallId: string | undefined,
  answering: boolean
): DisplayTurn[] {
  const turns: DisplayTurn[] = []
  let pendingTools: PiToolActivity[] = []
  let pendingThinking: string[] = []
  let pendingThinkingDurationMs = 0
  let pendingAnchor: { message: PiChatMessage; index: number } | null = null

  const flushPending = (): void => {
    if ((pendingTools.length > 0 || pendingThinking.length > 0) && pendingAnchor) {
      const thinking = joinThinking(pendingThinking)
      turns.push({
        key: pendingAnchor.message.id,
        message: pendingAnchor.message,
        messageIndex: pendingAnchor.index,
        tools: getTopLevelTools(pendingTools),
        ...(thinking ? { thinking } : {}),
        ...(thinking && pendingThinkingDurationMs > 0
          ? { thinkingDurationMs: pendingThinkingDurationMs }
          : {})
      })
    }
    pendingTools = []
    pendingThinking = []
    pendingThinkingDurationMs = 0
    pendingAnchor = null
  }

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!
    if (message.role === 'toolResult') continue

    if (message.role === 'user') {
      flushPending()
      turns.push({ key: message.id, message, messageIndex: i, tools: [] })
      continue
    }

    if (message.role === 'custom') {
      const hasCustomBlock = Boolean(
        message.customType && extensions?.findChatBlockForCustomType(message.customType)
      )
      if (hasCustomBlock || message.text.trim().length > 0) {
        flushPending()
        turns.push({ key: message.id, message, messageIndex: i, tools: [] })
      }
      continue
    }

    const rawTools = message.toolCalls ?? []
    let hasCustomToolBlock = false
    const regularTools: PiToolActivity[] = []
    for (const tool of rawTools) {
      if (pendingToolCallId && tool.toolCallId === pendingToolCallId) continue
      if (extensions?.findChatBlockForTool(tool.toolName)) {
        hasCustomToolBlock = true
        continue
      }
      regularTools.push(tool)
    }

    const messageThinking = message.thinking?.trim()
    const messageThinkingDuration =
      typeof message.thinkingDurationMs === 'number' &&
      Number.isFinite(message.thinkingDurationMs) &&
      message.thinkingDurationMs > 0
        ? message.thinkingDurationMs
        : 0
    const hasVisibleContent =
      message.text.trim().length > 0 ||
      Boolean(message.errorMessage) ||
      message.stopReason === 'aborted' ||
      hasCustomToolBlock

    if (!hasVisibleContent) {
      if (regularTools.length > 0 || messageThinking) {
        if (regularTools.length > 0) pendingTools.push(...regularTools)
        if (messageThinking) {
          pendingThinking.push(messageThinking)
          pendingThinkingDurationMs += messageThinkingDuration
        }
        pendingAnchor = { message, index: i }
      }
      continue
    }

    const combinedTools = getTopLevelTools([...pendingTools, ...regularTools])
    const combinedThinking = joinThinking([
      ...pendingThinking,
      ...(messageThinking ? [messageThinking] : [])
    ])
    const combinedThinkingDurationMs =
      pendingThinkingDurationMs + (messageThinking ? messageThinkingDuration : 0)
    pendingTools = []
    pendingThinking = []
    pendingThinkingDurationMs = 0
    pendingAnchor = null
    turns.push({
      key: message.id,
      message,
      messageIndex: i,
      tools: combinedTools,
      ...(combinedThinking ? { thinking: combinedThinking } : {}),
      ...(combinedThinking && combinedThinkingDurationMs > 0
        ? { thinkingDurationMs: combinedThinkingDurationMs }
        : {})
    })
  }

  if (!answering) {
    flushPending()
  }

  return turns
}

function MessageMeta({
  message,
  providerLabel
}: {
  message: PiChatMessage
  providerLabel?: string
}): JSX.Element | null {
  const { short, full } = formatTimestamp(message.timestamp)
  const thinkingLabel = message.thinkingLevel
    ? message.thinkingLevel === 'off'
      ? 'Thinking off'
      : `${THINKING_LABELS[message.thinkingLevel]} thinking`
    : undefined
  const generationParts = [providerLabel, message.modelId, thinkingLabel].filter(
    (part): part is string => Boolean(part)
  )
  if (!short && generationParts.length === 0) return null
  return (
    <div className="chat-message-meta" data-ask="none">
      <div className="chat-message-meta-list">
        {short && (
          <span className="chat-message-meta-item">
            <Tooltip label={full}>
              <time dateTime={new Date(message.timestamp).toISOString()} aria-label={full}>
                {short}
              </time>
            </Tooltip>
          </span>
        )}
        {generationParts.map((part, idx) => (
          <span key={`${idx}-${part}`} className="chat-message-meta-item chat-generation-part">
            {part}
          </span>
        ))}
      </div>
    </div>
  )
}

const ChatTurn = memo(function ChatTurn({
  message,
  tools,
  thinking,
  thinkingDurationMs,
  thinkingExpanded,
  onToggleThinking,
  sessionId,
  projectPath,
  providerLabel,
  fresh,
  pendingToolCallId,
  extensions,
  themeState,
  moduleLoader,
  onOpenImage,
  onOpenProjectFile
}: {
  message: PiChatMessage
  tools?: PiToolActivity[]
  thinking?: string
  thinkingDurationMs?: number
  thinkingExpanded?: boolean
  onToggleThinking?: (nextExpanded: boolean) => void
  sessionId: string | null
  projectPath: string
  providerLabel?: string
  fresh: boolean
  pendingToolCallId?: string
  extensions?: ExtensionRegistryState
  themeState?: ThemeState
  moduleLoader?: ExtensionModuleLoader
  onOpenImage: (attachment: ChatAttachment) => void
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}): JSX.Element | null {
  if (message.role === 'toolResult') return null

  if (message.role === 'user') {
    const hasAttachments = Boolean(message.attachments && message.attachments.length > 0)
    const hasText = message.text.trim().length > 0
    return (
      <div className={`chat-turn user${fresh ? ' enter' : ''}`}>
        <div className="chat-bubble">
          {message.quote && <QuoteCard quote={message.quote} />}
          {hasAttachments && (
            <MessageAttachments
              attachments={message.attachments!}
              onOpenImage={onOpenImage}
              onOpenProjectFile={onOpenProjectFile}
            />
          )}
          {hasText && <div className="chat-body">{message.text}</div>}
        </div>
        <MessageMeta message={message} />
      </div>
    )
  }

  if (message.role === 'custom') {
    const customBlock = message.customType
      ? extensions?.findChatBlockForCustomType(message.customType) ?? null
      : null
    if (customBlock) {
      const ctx: ChatBlockContext = {
        kind: 'chatBlock',
        extensionId: customBlock.extensionId,
        mode: 'custom',
        sessionId,
        customType: message.customType,
        customData: message.customData,
        text: message.text,
        theme: themeState,
        rpc: createExtensionRpcApi(customBlock.extensionId),
        settings: createExtensionSettingsApi(customBlock.extensionId)
      }
      return (
        <div className={`chat-turn assistant custom-extension-message${fresh ? ' enter' : ''}`}>
          <ExtensionMount
            entryUrl={customBlock.entryUrl}
            label={customBlock.id}
            context={ctx}
            mountKey={`custom:${customBlock.extensionId}:${message.id}`}
            className="chat-extension-block"
            moduleLoader={moduleLoader}
          />
          <MessageMeta message={message} />
        </div>
      )
    }

    if (!message.text.trim()) return null
    return (
      <div className={`chat-turn assistant custom-extension-message${fresh ? ' enter' : ''}`}>
        <div className="chat-answer" data-ask="answer">
          {message.customType && (
            <div style={{ marginBottom: '0.25rem' }}>
              <span className="plugin-chip" style={{ fontSize: '0.7rem' }}>
                {message.customType}
              </span>
            </div>
          )}
          <AssistantMarkdown
            source={message.text}
            projectPath={projectPath}
            onOpenProjectFile={onOpenProjectFile}
          />
        </div>
        <MessageMeta message={message} />
      </div>
    )
  }

  const customToolBlocks = (message.toolCalls ?? [])
    .filter((tool) => !pendingToolCallId || tool.toolCallId !== pendingToolCallId)
    .map((tool) => {
      const block = extensions?.findChatBlockForTool(tool.toolName) ?? null
      return block ? { tool, block } : null
    })
    .filter((entry): entry is { tool: PiToolActivity; block: NonNullable<ReturnType<ExtensionRegistryState['findChatBlockForTool']>> } => entry !== null)

  const hasText = message.text.trim().length > 0
  const hasSummaryTools = Boolean(tools && tools.length > 0)
  const effectiveThinking = (thinking ?? message.thinking)?.trim() ?? ''
  const hasThinking = effectiveThinking.length > 0
  if (
    !hasText &&
    !hasThinking &&
    !message.errorMessage &&
    message.stopReason !== 'aborted' &&
    customToolBlocks.length === 0 &&
    !hasSummaryTools
  ) {
    return null
  }

  return (
    <div className="chat-turn assistant">
      {hasThinking && (
        <ThinkingBlock
          thinking={effectiveThinking}
          durationMs={thinkingDurationMs ?? message.thinkingDurationMs}
          expandedOverride={thinkingExpanded}
          onToggleExpanded={onToggleThinking}
          projectPath={projectPath}
          onOpenProjectFile={onOpenProjectFile}
        />
      )}
      {customToolBlocks.map(({ tool, block }) => {
        const ctx: ChatBlockContext = {
          kind: 'chatBlock',
          extensionId: block.extensionId,
          mode: 'tool',
          sessionId,
          toolCallId: tool.toolCallId,
          toolName: tool.toolName,
          args: tool.args,
          details: tool.details,
          status: tool.status,
          theme: themeState,
          rpc: createExtensionRpcApi(block.extensionId),
          settings: createExtensionSettingsApi(block.extensionId)
        }
        return (
          <ExtensionMount
            key={`${block.extensionId}:${tool.toolCallId}`}
            entryUrl={block.entryUrl}
            label={block.id}
            context={ctx}
            mountKey={`tool:${block.extensionId}:${tool.toolCallId}:${tool.status}:${tool.endedAt ?? ''}`}
            className="chat-extension-block"
            moduleLoader={moduleLoader}
          />
        )
      })}
      {hasText && (
        <div className="chat-answer" data-ask="answer">
          <AssistantMarkdown
            source={message.text}
            projectPath={projectPath}
            onOpenProjectFile={onOpenProjectFile}
          />
        </div>
      )}
      {message.errorMessage && (
        <div className="sidechat-error" role="alert" data-ask="none">
          {message.errorMessage}
        </div>
      )}
      {message.stopReason === 'aborted' && (
        <p className="meta" data-ask="none">
          Stopped · partial response
        </p>
      )}
      {hasSummaryTools && <MessageToolCalls tools={tools!} sessionId={sessionId} />}
      <MessageMeta message={message} providerLabel={providerLabel} />
    </div>
  )
})

/** Renders a single live voice turn in chronological order: user -> preamble -> active tools -> final answer. */
export function VoiceTurnView({
  turn,
  thinking,
  projectPath,
  onOpenProjectFile
}: {
  turn: VoiceLiveTurn
  thinking: boolean
  projectPath?: string
  onOpenProjectFile?: (relPath: string) => void | Promise<boolean | void>
}): JSX.Element | null {
  const userText = turn.userText.trim()
  const preambleText = turn.preambleText.trim()
  const assistantText = turn.assistantText.trim()
  const runningTools = filterRunningTools(turn.tools)
  const showTools = !assistantText && !turn.assistantFinal && runningTools.length > 0
  const hasAssistant = Boolean(
    preambleText || assistantText || showTools || turn.delegating || thinking
  )

  if (!userText && !hasAssistant) return null

  return (
    <>
      {userText && (
        <div className="chat-turn user voice-turn voice-turn-user">
          <div className="chat-bubble">
            <div className="chat-body">{userText}</div>
          </div>
        </div>
      )}
      {hasAssistant && (
        <div className="chat-turn assistant voice-turn voice-turn-assistant">
          {preambleText && (
            <div className="chat-body voice-transcript-stream">{preambleText}</div>
          )}
          {showTools && <ToolActivityList tools={runningTools} />}
          {assistantText ? (
            turn.assistantFinal ? (
              <div className="chat-answer">
                <AssistantMarkdown
                  source={assistantText}
                  projectPath={projectPath}
                  onOpenProjectFile={onOpenProjectFile}
                />
              </div>
            ) : (
              <div className="chat-body voice-transcript-stream">{assistantText}</div>
            )
          ) : (
            (turn.delegating || thinking) && (
              <span className="chat-typing" role="status" aria-label="Thinking">
                <i />
                <i />
                <i />
              </span>
            )
          )}
        </div>
      )}
    </>
  )
}

interface AnswerOffer {
  text: string
  x: number
  y: number
}

type SideChatView = 'chat' | 'sessions'

export default function SideChatPanel({
  projectPath,
  visible,
  width,
  expanded = false,
  sessionsWidth = 280,
  textScale,
  chat,
  voiceProvider = null,
  voiceModel = null,
  voiceId = null,
  dictationProvider: _dictationProvider = null,
  dictationModel: _dictationModel = null,
  quote,
  extensions,
  themeState,
  moduleLoader,
  onQuoteClear,
  onAskAbout,
  onWidthChange,
  onSessionsWidthChange,
  onOpenSettings,
  onOpenProjectFile
}: SideChatPanelProps): JSX.Element {
  const storageKey = `piframe:composer:${projectPath}`
  const [draft, setDraft] = useComposerDraft(chat.activeId, storageKey, chat.lastMaterialized)
  const [view, setView] = useState<SideChatView>('chat')
  const [confirmDelete, setConfirmDelete] = useState<PiSessionSummary | null>(null)
  const [answerOffer, setAnswerOffer] = useState<AnswerOffer | null>(null)
  const [attachmentsBySession, setAttachmentsBySession] = useState<Record<string, ChatAttachment[]>>({})
  const [thinkingExpandedBySlot, setThinkingExpandedBySlot] = useState<Record<string, boolean>>({})
  const setThinkingSlotExpanded = useCallback((slotKey: string, nextExpanded: boolean) => {
    setThinkingExpandedBySlot((current) =>
      current[slotKey] === nextExpanded ? current : { ...current, [slotKey]: nextExpanded }
    )
  }, [])
  const [stagingMedia, setStagingMedia] = useState(false)
  const [pickingAttachments, setPickingAttachments] = useState(false)
  const [mediaNotice, setMediaNotice] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<ChatAttachment | null>(null)
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false)
  const [sessionMenuPos, setSessionMenuPos] = useState<{ top: number; right: number }>({
    top: 48,
    right: 12
  })
  const [sessionLiveState, setSessionLiveState] = useState<PiLiveState | null>(null)
  const [sessionAttachmentStats, setSessionAttachmentStats] =
    useState<ChatAttachmentStorageStats | null>(null)
  const [sessionActionBusy, setSessionActionBusy] = useState(false)
  const [sessionActionNote, setSessionActionNote] = useState<string | null>(null)
  const [limitsRefreshing, setLimitsRefreshing] = useState(false)
  const [fetchedLimits, setFetchedLimits] = useState<ProviderSubscriptionLimits | null>(null)
  const autoRefreshedPopoverRef = useRef(false)

  const paneRef = useRef<HTMLElement | null>(null)
  const mainPaneRef = useRef<HTMLDivElement | null>(null)
  const voiceBtnRef = useRef<HTMLButtonElement | null>(null)
  const voiceScrollRef = useRef<HTMLDivElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const sessionPopoverRef = useRef<HTMLDivElement | null>(null)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const twin = useRef<HTMLTextAreaElement | null>(null)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const dragDepthRef = useRef(0)
  const submittingRef = useRef(false)
  const lastModelByProviderRef = useRef<Map<string, string>>(new Map())

  useAutoGrow(field, twin, draft, textScale)

  useEffect(() => {
    setAttachmentsBySession({})
    setThinkingExpandedBySlot({})
    setMediaNotice(null)
    setDragActive(false)
    dragDepthRef.current = 0
  }, [projectPath])

  useEffect(() => {
    if (!lightboxImage) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setLightboxImage(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxImage])

  const targetSessionId =
    chat.activeId && !isDraftSession(chat.activeId) ? chat.activeId : null

  useEffect(() => {
    setSessionMenuOpen(false)
    setSessionActionNote(null)
    setSessionLiveState(null)
  }, [chat.activeId, view])

  useEffect(() => {
    // Clear one-shot popover snapshot whenever live state updates via state_changed.
    setSessionLiveState(null)
  }, [chat.liveState])

  useEffect(() => {
    if (expanded) {
      setView('chat')
    }
  }, [expanded])

  useEffect(() => {
    if (!sessionMenuOpen) return
    const updatePos = (): void => {
      const btn = moreBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      setSessionMenuPos({
        top: Math.round(rect.bottom + 6),
        right: Math.max(8, Math.round(window.innerWidth - rect.right))
      })
    }
    updatePos()

    if (typeof window.piframe?.pi?.getLiveState === 'function') {
      void window.piframe.pi
        .getLiveState(targetSessionId ?? undefined)
        .then((live) => setSessionLiveState(live))
        .catch(() => undefined)
    }

    let cancelled = false
    const refreshAttachmentStats = (): void => {
      if (!targetSessionId || typeof window.piframe?.pi?.getSessionAttachmentStats !== 'function') {
        setSessionAttachmentStats(null)
        return
      }
      void window.piframe.pi
        .getSessionAttachmentStats(targetSessionId)
        .then((stats) => {
          if (!cancelled) setSessionAttachmentStats(stats)
        })
        .catch(() => undefined)
    }
    refreshAttachmentStats()

    const unsubCleaned =
      typeof window.piframe?.pi?.onEvent === 'function'
        ? window.piframe.pi.onEvent((event) => {
            if (
              event.type === 'attachments_cleaned' &&
              (event.scope === 'all' || event.sessionId === targetSessionId)
            ) {
              refreshAttachmentStats()
            }
          })
        : null

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (
        sessionPopoverRef.current?.contains(target) ||
        moreBtnRef.current?.contains(target)
      ) {
        return
      }
      setSessionMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSessionMenuOpen(false)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      cancelled = true
      unsubCleaned?.()
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [sessionMenuOpen, targetSessionId])

  const effectiveLiveState =
    sessionLiveState && (!targetSessionId || sessionLiveState.sessionId === targetSessionId)
      ? sessionLiveState
      : chat.liveState
  const liveProviderId = effectiveLiveState?.model?.provider ?? null
  const canRefreshLimits = Boolean(effectiveLiveState?.canRefreshSubscriptionLimits && liveProviderId)
  const liveSubscriptionLimits =
    liveProviderId && effectiveLiveState?.subscriptionLimits?.providerId === liveProviderId
      ? effectiveLiveState.subscriptionLimits
      : null
  const matchingFetchedLimits =
    liveProviderId && fetchedLimits?.providerId === liveProviderId ? fetchedLimits : null
  const activeSubscriptionLimits =
    !canRefreshLimits && !liveSubscriptionLimits
      ? null
      : liveSubscriptionLimits && matchingFetchedLimits
        ? liveSubscriptionLimits.updatedAt >= matchingFetchedLimits.updatedAt
          ? liveSubscriptionLimits
          : matchingFetchedLimits
        : liveSubscriptionLimits ?? matchingFetchedLimits

  useEffect(() => {
    setFetchedLimits(null)
  }, [liveProviderId])

  useEffect(() => {
    if (!canRefreshLimits && !liveSubscriptionLimits) {
      setFetchedLimits(null)
    }
  }, [canRefreshLimits, liveSubscriptionLimits])

  const triggerSubscriptionLimitsRefresh = useCallback(
    async (providerId: string, force: boolean): Promise<void> => {
      const refresher = window.piframe?.pi?.refreshSubscriptionLimits
      if (typeof refresher !== 'function') return
      setLimitsRefreshing(true)
      try {
        const next = await refresher(providerId, force)
        if (next && next.providerId === providerId) {
          setFetchedLimits(next)
        }
      } catch {
        // Keep previously displayed snapshot on transient fetch failures.
      } finally {
        setLimitsRefreshing(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!sessionMenuOpen) {
      autoRefreshedPopoverRef.current = false
      return
    }
    if (autoRefreshedPopoverRef.current || !canRefreshLimits || !liveProviderId) return
    const needsRefresh =
      !activeSubscriptionLimits || hasExpiredLimitWindow(activeSubscriptionLimits)
    if (!needsRefresh) return
    autoRefreshedPopoverRef.current = true
    void triggerSubscriptionLimitsRefresh(liveProviderId, false)
  }, [
    sessionMenuOpen,
    canRefreshLimits,
    liveProviderId,
    activeSubscriptionLimits,
    triggerSubscriptionLimitsRefresh
  ])

  const handleSessionQueueMode = useCallback(
    async (kind: 'steering' | 'followUp', mode: PiQueueMode): Promise<void> => {
      if (!targetSessionId) return
      setSessionActionBusy(true)
      setSessionActionNote(null)
      try {
        const next =
          kind === 'steering'
            ? await window.piframe.pi.setSteeringMode(targetSessionId, mode)
            : await window.piframe.pi.setFollowUpMode(targetSessionId, mode)
        if (next) setSessionLiveState(next)
      } finally {
        setSessionActionBusy(false)
      }
    },
    [targetSessionId]
  )

  const handleSessionAutoCompaction = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!targetSessionId) return
      setSessionActionBusy(true)
      setSessionActionNote(null)
      try {
        const next = await window.piframe.pi.setAutoCompaction(targetSessionId, enabled)
        if (next) setSessionLiveState(next)
      } finally {
        setSessionActionBusy(false)
      }
    },
    [targetSessionId]
  )

  const handleSessionCompact = useCallback(async (): Promise<void> => {
    if (!targetSessionId) return
    setSessionActionBusy(true)
    setSessionActionNote(null)
    try {
      await window.piframe.pi.compact(targetSessionId)
      const next = await window.piframe.pi.getLiveState(targetSessionId).catch(() => null)
      if (next) setSessionLiveState(next)
      setSessionActionNote('Session compacted.')
    } catch (err) {
      setSessionActionNote((err as Error).message)
    } finally {
      setSessionActionBusy(false)
    }
  }, [targetSessionId])

  const handleCleanupSessionAttachments = useCallback(async (): Promise<void> => {
    if (!targetSessionId || typeof window.piframe?.pi?.cleanupSessionAttachments !== 'function') {
      return
    }
    setSessionActionBusy(true)
    setSessionActionNote(null)
    try {
      const result = await window.piframe.pi.cleanupSessionAttachments(targetSessionId)
      setSessionAttachmentStats({ fileCount: 0, totalBytes: 0, sessionCount: 0 })
      setSessionActionNote(
        result.removedFiles > 0
          ? `Cleaned up ${result.removedFiles} attached ${result.removedFiles === 1 ? 'file' : 'files'} (${formatAttachmentSize(result.freedBytes)}).`
          : 'No attached files to clean up.'
      )
    } catch (err) {
      setSessionActionNote((err as Error).message)
    } finally {
      setSessionActionBusy(false)
    }
  }, [targetSessionId])

  const materializedAttachments =
    chat.activeId &&
    chat.lastMaterialized &&
    chat.lastMaterialized.to === chat.activeId &&
    chat.lastMaterialized.from !== chat.activeId
      ? attachmentsBySession[chat.lastMaterialized.from]
      : undefined

  useEffect(() => {
    const migration = chat.lastMaterialized
    if (
      !chat.activeId ||
      !migration ||
      migration.to !== chat.activeId ||
      migration.from === chat.activeId
    ) {
      return
    }
    setAttachmentsBySession((current) => {
      const source = current[migration.from]
      if (!source || source.length === 0) return current
      const next = { ...current }
      delete next[migration.from]
      const existing = next[migration.to] ?? []
      next[migration.to] = [...source, ...existing]
      return next
    })
    setThinkingExpandedBySlot((current) => {
      const prefix = `${migration.from}:`
      let changed = false
      const next: Record<string, boolean> = {}
      for (const [k, v] of Object.entries(current)) {
        if (k.startsWith(prefix)) {
          changed = true
          next[`${migration.to}:${k.slice(prefix.length)}`] = v
        } else {
          next[k] = v
        }
      }
      return changed ? next : current
    })
  }, [chat.activeId, chat.lastMaterialized])

  const pendingAttachments = useMemo(
    () =>
      chat.activeId
        ? attachmentsBySession[chat.activeId] ?? materializedAttachments ?? []
        : [],
    [attachmentsBySession, chat.activeId, materializedAttachments]
  )

  const answering = chat.streaming || (chat.activeId !== null && chat.busy.has(chat.activeId))
  const pendingChatBlockToolCallId = chat.pendingChatBlockRequest?.toolCallId
  const hasPendingInteraction = Boolean(
    chat.pendingChatBlockRequest || chat.pendingExtensionDialog
  )
  const renderedCustomToolCallIds = useMemo(() => {
    const ids = new Set<string>()
    if (!extensions) return ids
    for (const msg of chat.messages) {
      if (msg.role !== 'assistant' || !msg.toolCalls?.length) continue
      for (const tool of msg.toolCalls) {
        if (pendingChatBlockToolCallId && tool.toolCallId === pendingChatBlockToolCallId) continue
        if (extensions.findChatBlockForTool(tool.toolName)) {
          ids.add(tool.toolCallId)
        }
      }
    }
    return ids
  }, [chat.messages, extensions, pendingChatBlockToolCallId])

  const visibleLiveTools = useMemo(
    () =>
      chat.liveTools.filter(
        (tool) =>
          (!pendingChatBlockToolCallId || tool.toolCallId !== pendingChatBlockToolCallId) &&
          !renderedCustomToolCallIds.has(tool.toolCallId)
      ),
    [chat.liveTools, pendingChatBlockToolCallId, renderedCustomToolCallIds]
  )

  const runningLiveTools = useMemo(() => filterRunningTools(visibleLiveTools), [visibleLiveTools])

  const displayTurns = useMemo(
    () =>
      buildDisplayTurns(
        chat.messages,
        extensions,
        pendingChatBlockToolCallId,
        answering || visibleLiveTools.length > 0
      ),
    [chat.messages, extensions, pendingChatBlockToolCallId, answering, visibleLiveTools.length]
  )

  const trustPending = chat.piEnvironment.trust.state === 'pending'
  const hasConfiguredModel = chat.models.some((m) => m.available)
  const piReady = !trustPending && hasConfiguredModel

  const voiceAvailable = useMemo(() => {
    const list = chat.voiceProviders ?? []
    if (voiceProvider) {
      return list.some((p) => p.id === voiceProvider && p.available)
    }
    return list.some((p) => p.available)
  }, [chat.voiceProviders, voiceProvider])

  const voice = useVoiceSession({
    activeId: chat.activeId,
    visible: visible && view === 'chat',
    projectPath,
    chatStreaming: answering,
    voiceProviders: chat.voiceProviders,
    voiceProvider,
    voiceModel,
    voiceId,
    ensureMaterialized: chat.ensureMaterialized,
    onSessionMessagesSynced: chat.syncSessionMessages
  })

  const dictationAvailable = useMemo(
    () => (chat.dictationProviders ?? []).some((p) => p.available),
    [chat.dictationProviders]
  )

  const dictation = useDictation({
    enabled:
      visible &&
      view === 'chat' &&
      dictationAvailable &&
      piReady &&
      !answering &&
      voice.mode === 'idle',
    scope: chat.activeId,
    draft,
    setDraft,
    field
  })

  useEffect(() => {
    if (!visible || !voiceAvailable) return
    const warm = (): void => {
      const pane = mainPaneRef.current ?? paneRef.current
      warmVoiceTransition(pane?.clientWidth, pane?.clientHeight, pane)
      warmWebRtcFactory()
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warm, { timeout: 1000 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = window.setTimeout(warm, 250)
    return () => window.clearTimeout(timer)
  }, [visible, voiceAvailable])

  useEffect(() => {
    if (voice.mode !== 'active') return
    const el = voiceScrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [voice.mode, voice.turns])

  // Keep backend read/unread tracking aligned with whichever persisted session is currently visible in chat view.
  useEffect(() => {
    const viewedId =
      visible && view === 'chat' && chat.activeId && !isDraftSession(chat.activeId)
        ? chat.activeId
        : null
    void chat.setViewedSession(viewedId)
  }, [visible, view, chat.activeId, chat.setViewedSession])

  const setViewedSessionRef = useRef(chat.setViewedSession)
  setViewedSessionRef.current = chat.setViewedSession
  useEffect(() => {
    return () => {
      void setViewedSessionRef.current(null)
    }
  }, [])

  // Switch back to chat view when the user invokes "Ask about this".
  useEffect(() => {
    if (quote) setView('chat')
  }, [quote])

  // Track which messages were already loaded so only live messages animate in.
  const [settled, setSettled] = useState<{ id: string; count: number } | null>(null)
  if (chat.activeId && settled?.id !== chat.activeId) {
    setSettled({ id: chat.activeId, count: chat.messages.length })
  }

  useEffect(() => {
    if (visible && view === 'chat' && piReady && voice.mode === 'idle') field.current?.focus()
  }, [chat.activeId, quote, visible, view, piReady, voice.mode])

  const scrollSignature = useMemo(
    () =>
      JSON.stringify([
        chat.activeId,
        chat.messages.length,
        chat.messages.at(-1)?.id ?? null,
        chat.messages.at(-1)?.text.length ?? 0,
        chat.messages.at(-1)?.attachments?.length ?? 0,
        chat.messages.at(-1)?.toolCalls?.length ?? 0,
        chat.streamingText?.length ?? 0,
        chat.streamingThinking?.length ?? 0,
        visibleLiveTools.length,
        runningLiveTools.length,
        answering,
        chat.pendingChatBlockRequest?.requestId ?? null,
        chat.pendingExtensionDialog?.requestId ?? null,
        chat.error
      ]),
    [
      chat.activeId,
      chat.messages,
      chat.streamingText,
      chat.streamingThinking,
      visibleLiveTools.length,
      runningLiveTools.length,
      chat.queuedSteering.length,
      answering,
      chat.pendingChatBlockRequest?.requestId,
      chat.pendingExtensionDialog?.requestId,
      chat.error
    ]
  )

  const { scroller, content, following, onScroll, jumpToLatest } = useChatScroll(
    chat.activeId,
    scrollSignature,
    visible && view === 'chat'
  )

  // "Ask about this" selection listener inside assistant answers.
  useEffect(() => {
    if (!visible || view !== 'chat') {
      setAnswerOffer(null)
      return
    }
    const onMouseUp = (event: MouseEvent): void => {
      if ((event.target as Element | null)?.closest?.('.ask-about')) return
      const host = transcriptRef.current
      if (!host) return
      const sel = window.getSelection()
      const text = quoteSelectionText(sel).trim()
      if (!sel || !text || !sel.rangeCount) {
        setAnswerOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      const node = range.commonAncestorContainer
      const el = node instanceof Element ? node : node.parentElement
      if (!el || !host.contains(el) || !el.closest('[data-ask="answer"]')) {
        setAnswerOffer(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) {
        setAnswerOffer(null)
        return
      }
      setAnswerOffer({ text, x: box.left + box.width / 2, y: Math.max(54, box.top) })
    }
    document.addEventListener('mouseup', onMouseUp)
    return () => document.removeEventListener('mouseup', onMouseUp)
  }, [visible, view])

  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissedDraft, setSlashDismissedDraft] = useState<string | null>(null)
  const slashOptionRefs = useRef<Array<HTMLButtonElement | null>>([])

  const slashMatches = useMemo(() => {
    const trimmed = draft.trimStart()
    if (!/^\/[a-zA-Z0-9_:-]*$/.test(trimmed)) return []
    const prefix = trimmed.slice(1).toLowerCase()
    return chat.extensionCommands
      .filter((cmd) => cmd.name.toLowerCase().startsWith(prefix))
      .slice(0, 8)
  }, [draft, chat.extensionCommands])

  const slashMenuOpen = slashMatches.length > 0 && slashDismissedDraft !== draft
  const activeSlashIndex = slashMatches.length > 0 ? Math.min(slashIndex, slashMatches.length - 1) : 0

  useEffect(() => {
    setSlashIndex(0)
  }, [draft, slashMatches.length])

  useEffect(() => {
    if (!slashMenuOpen) return
    slashOptionRefs.current[activeSlashIndex]?.scrollIntoView({ block: 'nearest' })
  }, [slashMenuOpen, activeSlashIndex])

  const applySlashCommand = useCallback(
    (commandName: string): void => {
      const completed = `/${commandName} `
      setDraft(completed)
      setSlashDismissedDraft(completed)
      setSlashIndex(0)
      field.current?.focus()
    },
    [setDraft]
  )

  const startWidthDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      const startX = event.clientX
      const startWidth = width
      const onMove = (move: PointerEvent): void => {
        const maxRoom = Math.max(MIN_WIDTH, window.innerWidth - MIN_CONTENT)
        const nextWidth = startWidth - (move.clientX - startX)
        onWidthChange(Math.max(MIN_WIDTH, Math.min(maxRoom, nextWidth)))
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [onWidthChange, width]
  )

  const startSessionsWidthDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!onSessionsWidthChange) return
      event.preventDefault()
      const startX = event.clientX
      const startWidth = sessionsWidth
      const paneWidth = paneRef.current?.getBoundingClientRect().width ?? window.innerWidth
      const maxAllowed = Math.max(
        MIN_SESSIONS_WIDTH,
        Math.min(MAX_SESSIONS_WIDTH, Math.round(paneWidth - MIN_WIDTH))
      )
      const onMove = (move: PointerEvent): void => {
        const nextWidth = startWidth - (move.clientX - startX)
        onSessionsWidthChange(Math.max(MIN_SESSIONS_WIDTH, Math.min(maxAllowed, nextWidth)))
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [onSessionsWidthChange, sessionsWidth]
  )

  const activeSession = chat.activeSession
  const availableModels = useMemo(() => chat.models.filter((m) => m.available), [chat.models])
  const liveForActive =
    chat.liveState && (!activeSession || chat.liveState.sessionId === activeSession.id)
      ? chat.liveState
      : null
  const rawModelId = activeSession?.modelId ?? liveForActive?.model?.id ?? null
  const rawProviderId = activeSession?.provider ?? liveForActive?.model?.provider ?? null

  const currentModelInfo = useMemo<PiModelInfo | undefined>(() => {
    if (availableModels.length === 0) return undefined
    const fromSession = availableModels.find(
      (m) => m.id === rawModelId && (!rawProviderId || m.provider === rawProviderId)
    )
    if (fromSession) return fromSession
    const liveModel = liveForActive?.model
    if (liveModel) {
      const fromLive = availableModels.find(
        (m) => m.id === liveModel.id && m.provider === liveModel.provider
      )
      if (fromLive) return fromLive
    }
    return availableModels[0]
  }, [availableModels, rawModelId, rawProviderId, liveForActive])

  const currentModelId =
    currentModelInfo?.id ?? (chat.models.length > 0 ? null : rawModelId)
  const currentProviderId =
    currentModelInfo?.provider ?? (chat.models.length > 0 ? null : rawProviderId)
  const currentThinking: PiThinkingLevel =
    activeSession?.thinkingLevel ?? liveForActive?.thinkingLevel ?? 'medium'

  useEffect(() => {
    if (currentProviderId && currentModelId) {
      lastModelByProviderRef.current.set(currentProviderId, currentModelId)
    }
  }, [currentProviderId, currentModelId])

  const modelSupportsImages = currentModelInfo ? currentModelInfo.input.includes('image') : true

  const hasPendingImages = useMemo(
    () => pendingAttachments.some((att) => att.kind === 'image'),
    [pendingAttachments]
  )

  const unsupportedMediaMessage = useMemo(() => {
    if (!hasPendingImages || !currentModelInfo || modelSupportsImages) return null
    const modelLabel = currentModelInfo.name || currentModelInfo.id
    return `${modelLabel} does not support image inputs. Switch to a vision-capable model or remove the image.`
  }, [hasPendingImages, currentModelInfo, modelSupportsImages])

  const appendStagedMedia = useCallback(
    (sessionKey: string, staged: ChatAttachment[], rejected: Array<{ name: string; reason: string }>) => {
      if (staged.length > 0) {
        setAttachmentsBySession((current) => ({
          ...current,
          [sessionKey]: [...(current[sessionKey] ?? []), ...staged]
        }))
      }
      if (rejected.length > 0) {
        const first = rejected[0]!
        const summary =
          rejected.length === 1
            ? `${first.name}: ${first.reason}`
            : `${rejected.length} files skipped (${first.name}: ${first.reason})`
        setMediaNotice(summary)
      } else if (staged.length > 0) {
        setMediaNotice(null)
      }
    },
    []
  )

  const stageFiles = useCallback(
    async (files: File[]): Promise<void> => {
      const sessionKey = chat.activeId
      if (!sessionKey || files.length === 0) return
      const stager = window.piframe?.pi?.stageMedia
      if (typeof stager !== 'function') return
      setStagingMedia(true)
      setMediaNotice(null)
      try {
        const result = await stager(files)
        appendStagedMedia(sessionKey, result.attachments, result.rejected)
      } catch (err) {
        setMediaNotice((err as Error).message)
      } finally {
        setStagingMedia(false)
      }
    },
    [chat.activeId, appendStagedMedia]
  )

  const stageProjectEntry = useCallback(
    async (relPath: string): Promise<void> => {
      const sessionKey = chat.activeId
      if (!sessionKey || !relPath.trim()) return
      const stager = window.piframe?.pi?.stageProjectMedia
      if (typeof stager !== 'function') return
      setStagingMedia(true)
      setMediaNotice(null)
      try {
        const result = await stager(relPath)
        appendStagedMedia(sessionKey, result.attachments, result.rejected)
      } catch (err) {
        setMediaNotice((err as Error).message)
      } finally {
        setStagingMedia(false)
      }
    },
    [chat.activeId, appendStagedMedia]
  )

  const pickAttachments = useCallback(async (): Promise<void> => {
    const sessionKey = chat.activeId
    if (!sessionKey) return
    const picker = window.piframe?.pi?.pickAttachments
    if (typeof picker !== 'function') return
    setPickingAttachments(true)
    setStagingMedia(true)
    setMediaNotice(null)
    try {
      const result = await picker()
      appendStagedMedia(sessionKey, result.attachments, result.rejected)
    } catch (err) {
      setMediaNotice((err as Error).message)
    } finally {
      setPickingAttachments(false)
      setStagingMedia(false)
    }
  }, [chat.activeId, appendStagedMedia])

  const removeAttachment = useCallback(
    (attachment: ChatAttachment): void => {
      const sessionKey = chat.activeId
      if (!sessionKey) return
      setAttachmentsBySession((current) => {
        const existing = current[sessionKey] ?? []
        const next = existing.filter((item) => item.id !== attachment.id)
        if (next.length === existing.length) return current
        return { ...current, [sessionKey]: next }
      })
      if (attachment.storageName) {
        void window.piframe?.pi?.discardMedia?.(attachment.storageName).catch(() => undefined)
      }
    },
    [chat.activeId]
  )

  const canAcceptMediaDrop = visible && view === 'chat' && piReady

  const handlePaneDragEnter = useCallback(
    (event: ReactDragEvent<HTMLElement>): void => {
      if (!canAcceptMediaDrop || !hasMediaDragPayload(event)) return
      event.preventDefault()
      event.stopPropagation()
      dragDepthRef.current += 1
      setDragActive(true)
    },
    [canAcceptMediaDrop]
  )

  const handlePaneDragOver = useCallback(
    (event: ReactDragEvent<HTMLElement>): void => {
      if (!canAcceptMediaDrop || !hasMediaDragPayload(event)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
      if (!dragActive) setDragActive(true)
    },
    [canAcceptMediaDrop, dragActive]
  )

  const handlePaneDragLeave = useCallback((event: ReactDragEvent<HTMLElement>): void => {
    if (dragDepthRef.current === 0) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDragActive(false)
    }
  }, [])

  const handlePaneDrop = useCallback(
    (event: ReactDragEvent<HTMLElement>): void => {
      dragDepthRef.current = 0
      setDragActive(false)
      if (!canAcceptMediaDrop || !hasMediaDragPayload(event)) return
      event.preventDefault()
      event.stopPropagation()

      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length > 0) {
        void stageFiles(files)
        return
      }
      const projectRelPath = event.dataTransfer?.getData('text/x-piframe-entry') ?? ''
      if (projectRelPath) {
        void stageProjectEntry(projectRelPath)
      }
    },
    [canAcceptMediaDrop, stageFiles, stageProjectEntry]
  )

  const handleComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
      if (!piReady) return
      const directFiles = Array.from(event.clipboardData?.files ?? [])
      const itemFiles = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null)
      const candidates = directFiles.length > 0 ? directFiles : itemFiles
      if (candidates.length === 0) return
      event.preventDefault()
      void stageFiles(candidates)
    },
    [piReady, stageFiles]
  )

  const submit = useCallback(async (mode?: PiStreamingBehavior): Promise<void> => {
    if (dictation.locked()) return
    const text = draft.trim()
    const attachedMedia = pendingAttachments
    const sessionKey = chat.activeId
    if (
      !piReady ||
      !sessionKey ||
      (!text && attachedMedia.length === 0) ||
      stagingMedia ||
      Boolean(unsupportedMediaMessage) ||
      submittingRef.current
    ) {
      return
    }
    const attachedQuote = quote ?? undefined
    const streamingBehavior = answering ? (mode ?? 'steer') : undefined
    submittingRef.current = true
    if (streamingBehavior !== 'followUp') {
      jumpToLatest()
    }
    setDraft('')
    setMediaNotice(null)
    if (attachedMedia.length > 0) {
      setAttachmentsBySession((current) => ({ ...current, [sessionKey]: [] }))
    }
    try {
      let target = sessionKey
      const ok = await chat.send(
        text,
        attachedQuote,
        attachedMedia.length > 0 ? attachedMedia : undefined,
        streamingBehavior,
        id => { target = id }
      )
      if (ok && attachedQuote) onQuoteClear()
      else if (!ok) {
        setDraft((current) => current || text, target)
        if (attachedMedia.length > 0) {
          setAttachmentsBySession((current) => ({
            ...current,
            [target]: [...attachedMedia, ...(current[target] ?? [])]
          }))
        }
      }
    } finally {
      submittingRef.current = false
    }
  }, [
    dictation,
    piReady,
    draft,
    pendingAttachments,
    stagingMedia,
    unsupportedMediaMessage,
    answering,
    quote,
    jumpToLatest,
    setDraft,
    chat,
    onQuoteClear
  ])

  const activeIdRef = useRef<string | null>(chat.activeId)
  activeIdRef.current = chat.activeId

  const handleEditQueuedFollowUp = useCallback(
    async (index: number): Promise<void> => {
      const targetSessionId = chat.activeId
      if (!targetSessionId) return
      const removed = await chat.removeQueuedFollowUp(index)
      if (!removed) return
      if (removed.text.length > 0) {
        setDraft(
          (current) => (current.trim().length > 0 ? `${current}\n${removed.text}` : removed.text),
          targetSessionId
        )
      }
      if (removed.attachments && removed.attachments.length > 0) {
        setAttachmentsBySession((current) => ({
          ...current,
          [targetSessionId]: [...removed.attachments!, ...(current[targetSessionId] ?? [])]
        }))
      }
      if (activeIdRef.current === targetSessionId) {
        if (removed.quote && !quote) {
          onAskAbout(removed.quote)
        }
        field.current?.focus()
      }
    },
    [chat, setDraft, quote, onAskAbout]
  )

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, PiModelInfo[]>()
    for (const model of availableModels) {
      const bucket = map.get(model.provider) ?? []
      bucket.push(model)
      map.set(model.provider, bucket)
    }
    return map
  }, [availableModels])

  const availableProviders = useMemo(
    () =>
      Array.from(modelsByProvider.keys()).map((id) => ({
        id,
        name: id
      })),
    [modelsByProvider]
  )

  const activeProviderId =
    currentProviderId && modelsByProvider.has(currentProviderId)
      ? currentProviderId
      : availableProviders[0]?.id ?? null

  const activeProviderInfo = useMemo(
    () => availableProviders.find((p) => p.id === activeProviderId) ?? null,
    [availableProviders, activeProviderId]
  )

  const modelMenuItems = useMemo<MenuItem[]>(() => {
    const group = activeProviderId ? modelsByProvider.get(activeProviderId) ?? [] : []
    return group.map((model) => ({
      id: `${model.provider}:${model.id}`,
      label: model.name || model.id,
      checked: model.id === currentModelId && model.provider === currentProviderId,
      checkType: 'radio',
      disabled: answering,
      onSelect: () => {
        if (answering) return
        lastModelByProviderRef.current.set(model.provider, model.id)
        void chat.setModel(model.provider, model.id)
      }
    }))
  }, [activeProviderId, modelsByProvider, chat, currentModelId, currentProviderId, answering])

  const providerMenuItems = useMemo<MenuItem[]>(
    () =>
      availableProviders.map((provider) => ({
        id: provider.id,
        label: provider.name,
        icon: <ProviderLogo providerId={provider.id} name={provider.name} size={14} />,
        checked: provider.id === activeProviderId,
        checkType: 'radio',
        disabled: answering,
        onSelect: () => {
          if (answering) return
          if (provider.id === activeProviderId && currentProviderId === provider.id) return
          const group = modelsByProvider.get(provider.id)
          if (!group?.length) return
          const remembered = lastModelByProviderRef.current.get(provider.id)
          const nextModel = group.find((m) => m.id === remembered) ?? group[0]!
          void chat.setModel(provider.id, nextModel.id)
        }
      })),
    [availableProviders, activeProviderId, currentProviderId, modelsByProvider, chat, answering]
  )

  const thinkingOptions = useMemo<PiThinkingLevel[]>(() => {
    const available = chat.liveState?.availableThinkingLevels
    if (available && available.length > 0) {
      return available.includes(currentThinking) ? available : [...available, currentThinking]
    }
    if (STANDARD_THINKING_LEVELS.includes(currentThinking)) return STANDARD_THINKING_LEVELS
    return [...STANDARD_THINKING_LEVELS, currentThinking]
  }, [chat.liveState?.availableThinkingLevels, currentThinking])

  const confirmRequest: ConfirmRequest | null = confirmDelete
    ? {
        title: 'Delete this session?',
        detail: `“${confirmDelete.title || 'Untitled chat'}” and its messages will be permanently deleted.`,
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
        danger: true
      }
    : null

  const handleHangUp = useCallback((): void => {
    void voice.hangUp()
  }, [voice.hangUp])

  const handleEnterVoice = useCallback((): void => {
    if (dictation.locked() || answering || voice.mode !== 'idle') return
    const pane = (mainPaneRef.current ?? paneRef.current)?.getBoundingClientRect()
    const btn = voiceBtnRef.current?.getBoundingClientRect()
    const origin =
      pane && btn && btn.width > 0 && btn.height > 0
        ? {
            left: btn.left - pane.left,
            top: btn.top - pane.top,
            width: btn.width,
            height: btn.height,
            paneWidth: pane.width,
            paneHeight: pane.height,
            paneLeft: pane.left,
            paneTop: pane.top
          }
        : null
    void voice.enter(origin)
  }, [dictation, answering, voice.mode, voice.enter])

  const hasComposerContent = draft.trim().length > 0 || pendingAttachments.length > 0

  const showVoiceButton =
    !hasComposerContent && !answering && piReady && dictation.phase === 'idle' && voiceAvailable

  const sidechatClass = `sidechat${expanded ? ' sidechat-expanded' : ''}${
    voice.mode === 'entering'
      ? ' sidechat-voice-entering'
      : voice.mode === 'active'
        ? ' sidechat-voice-active'
        : ''
  }${dragActive ? ' sidechat-drag-active' : ''}`

  const dropOverlayHint = 'Drop files to attach'

  const showingNarrowSessions = !expanded && view === 'sessions'

  return (
    <aside
      ref={paneRef}
      className={sidechatClass}
      data-expanded={String(expanded)}
      style={expanded ? undefined : { width, flex: '0 1 auto' }}
      onDragEnter={handlePaneDragEnter}
      onDragOver={handlePaneDragOver}
      onDragLeave={handlePaneDragLeave}
      onDrop={handlePaneDrop}
    >
      {!expanded && (
        <div
          className="sidechat-grip"
          onPointerDown={startWidthDrag}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize side chat"
        />
      )}

      <div ref={mainPaneRef} className="sidechat-main">
      {showingNarrowSessions ? (
        <SessionsView
          sessions={chat.sessions}
          currentWindowId={chat.currentWindowId ?? null}
          onSelectSession={(id) => {
            chat.openSession(id)
            setView('chat')
          }}
          onStartNew={() => {
            chat.startNew()
            setView('chat')
          }}
          onRenameSession={chat.renameSession}
          onDeleteSession={(session) => setConfirmDelete(session)}
          onSearchSessions={chat.searchSessions}
          onExitToChat={() => {
            if (chat.activeId) setView('chat')
          }}
        />
      ) : (
        <>
          <div className="sidechat-header">
            {!expanded && (
              <button
                type="button"
                className="sidechat-back"
                title="All sessions"
                aria-label="All sessions"
                onClick={() => {
                  setView('sessions')
                  void chat.refreshSessions()
                }}
              >
                <Icon name="left" />
              </button>
            )}
            <ChatHeaderTitle
              sessionId={chat.activeId}
              title={activeSession?.title.trim() || 'New chat'}
            />
            <button
              type="button"
              className="sidechat-new"
              title="New session"
              aria-label="Start new chat session"
              onClick={chat.startNew}
            >
              <Icon name="plus" />
            </button>
            <button
              ref={moreBtnRef}
              type="button"
              className={`sidechat-more${sessionMenuOpen ? ' active' : ''}`}
              title="Session controls & stats"
              aria-label="Session controls & stats"
              aria-expanded={sessionMenuOpen}
              onClick={() => setSessionMenuOpen((open) => !open)}
            >
              <Icon name="moreVertical" />
            </button>
          </div>

          {sessionMenuOpen &&
            createPortal(
              <div
                ref={sessionPopoverRef}
                className="sidechat-session-popover"
                role="dialog"
                aria-label="Session controls and stats"
                style={{ top: sessionMenuPos.top, right: sessionMenuPos.right }}
              >
                <div className="sidechat-session-section">
                  <div className="sidechat-session-section-title">Session Controls</div>
                  <label className="sidechat-session-field">
                    <span>Steering queue</span>
                    <select
                      aria-label="Steering mode"
                      disabled={sessionActionBusy || !targetSessionId}
                      value={effectiveLiveState?.steeringMode ?? 'one-at-a-time'}
                      onChange={(e) =>
                        void handleSessionQueueMode('steering', e.target.value as PiQueueMode)
                      }
                    >
                      <option value="one-at-a-time">One at a time</option>
                      <option value="all">All</option>
                    </select>
                  </label>

                  <label className="sidechat-session-field">
                    <span>Follow-up queue</span>
                    <select
                      aria-label="Follow-up mode"
                      disabled={sessionActionBusy || !targetSessionId}
                      value={effectiveLiveState?.followUpMode ?? 'one-at-a-time'}
                      onChange={(e) =>
                        void handleSessionQueueMode('followUp', e.target.value as PiQueueMode)
                      }
                    >
                      <option value="one-at-a-time">One at a time</option>
                      <option value="all">All</option>
                    </select>
                  </label>

                  <div className="sidechat-session-compact-row">
                    <label className="sidechat-session-checkbox">
                      <input
                        type="checkbox"
                        checked={effectiveLiveState?.autoCompactionEnabled ?? true}
                        disabled={sessionActionBusy || !targetSessionId}
                        onChange={(e) => void handleSessionAutoCompaction(e.target.checked)}
                      />
                      <span>Auto-compaction</span>
                    </label>
                    <ActionButton
                      icon="archive"
                      className="secondary"
                      disabled={
                        sessionActionBusy ||
                        !targetSessionId ||
                        Boolean(effectiveLiveState?.isCompacting)
                      }
                      onClick={() => void handleSessionCompact()}
                    >
                      Compact
                    </ActionButton>
                  </div>

                  {targetSessionId && (
                    <div className="sidechat-session-attachments-row">
                      <div className="sidechat-session-attachments-meta">
                        <span>Attached files</span>
                        <span className="meta">
                          {sessionAttachmentStats && sessionAttachmentStats.fileCount > 0
                            ? `${sessionAttachmentStats.fileCount} ${sessionAttachmentStats.fileCount === 1 ? 'file' : 'files'} · ${formatAttachmentSize(sessionAttachmentStats.totalBytes)}`
                            : 'None'}
                        </span>
                      </div>
                      <ActionButton
                        icon="trash"
                        className="secondary"
                        disabled={
                          sessionActionBusy ||
                          !sessionAttachmentStats ||
                          sessionAttachmentStats.fileCount === 0
                        }
                        onClick={() => void handleCleanupSessionAttachments()}
                      >
                        Clean up
                      </ActionButton>
                    </div>
                  )}
                  {sessionActionNote && (
                    <p className="meta" style={{ margin: '0.25rem 0 0', fontSize: '0.76rem' }}>
                      {sessionActionNote}
                    </p>
                  )}
                </div>

                <div className="sidechat-session-divider" />

                <div className="sidechat-session-section">
                  <div className="sidechat-session-section-title">Session Stats</div>
                  {effectiveLiveState?.stats ? (
                    <dl className="sidechat-session-stats">
                      <div>
                        <dt>Messages</dt>
                        <dd>{effectiveLiveState.stats.totalMessages}</dd>
                      </div>
                      <div>
                        <dt>Tool calls</dt>
                        <dd>{effectiveLiveState.stats.toolCalls}</dd>
                      </div>
                      <div>
                        <dt>Tokens</dt>
                        <dd>{effectiveLiveState.stats.tokens.total.toLocaleString()}</dd>
                      </div>
                      {effectiveLiveState.stats.contextUsage?.percent != null && (
                        <div>
                          <dt>Context</dt>
                          <dd>{Math.round(effectiveLiveState.stats.contextUsage.percent)}%</dd>
                        </div>
                      )}
                      {effectiveLiveState.stats.cost > 0 && (
                        <div>
                          <dt>Cost</dt>
                          <dd>${effectiveLiveState.stats.cost.toFixed(4)}</dd>
                        </div>
                      )}
                    </dl>
                  ) : (
                    <p className="meta" style={{ margin: 0, fontSize: '0.78rem' }}>
                      {targetSessionId
                        ? 'No usage stats recorded yet.'
                        : 'Send a message to start this session.'}
                    </p>
                  )}
                </div>

                {(Boolean(activeSubscriptionLimits?.windows.length) || canRefreshLimits) && (
                  <>
                    <div className="sidechat-session-divider" />
                    <div className="sidechat-session-section">
                      <div className="sidechat-session-section-head">
                        <div className="sidechat-session-section-title">
                          Subscription Limits
                          {activeSubscriptionLimits?.planLabel && (
                            <span className="sidechat-sub-plan-badge">
                              {activeSubscriptionLimits.planLabel}
                            </span>
                          )}
                        </div>
                        {canRefreshLimits && liveProviderId && (
                          <IconButton
                            icon="refresh"
                            size="sm"
                            aria-label="Refresh subscription limits"
                            title="Refresh subscription limits"
                            disabled={limitsRefreshing}
                            onClick={() =>
                              void triggerSubscriptionLimitsRefresh(liveProviderId, true)
                            }
                          />
                        )}
                      </div>
                      {activeSubscriptionLimits && activeSubscriptionLimits.windows.length > 0 ? (
                        <div className="sidechat-sub-limits">
                          {activeSubscriptionLimits.windows.map((win) => (
                            <div key={win.id} className="sidechat-sub-limit">
                              <div className="sidechat-sub-limit-row">
                                <span className="sidechat-sub-limit-label">{win.label}</span>
                                <span className="sidechat-sub-limit-pct">{win.usedPercent}%</span>
                              </div>
                              <div
                                className="sidechat-sub-limit-bar"
                                role="progressbar"
                                aria-label={win.label}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={win.usedPercent}
                              >
                                <div
                                  className={`sidechat-sub-limit-fill${
                                    win.status && win.status !== 'ok' ? ` ${win.status}` : ''
                                  }`}
                                  style={{ width: `${win.usedPercent}%` }}
                                />
                              </div>
                              {win.resetAt !== undefined && (
                                <div className="sidechat-sub-limit-meta">
                                  {formatLimitReset(win.resetAt)}
                                </div>
                              )}
                            </div>
                          ))}
                          {activeSubscriptionLimits.credits &&
                            (activeSubscriptionLimits.credits.unlimited ||
                              activeSubscriptionLimits.credits.hasCredits) && (
                              <div className="sidechat-sub-limit-meta">
                                {activeSubscriptionLimits.credits.unlimited
                                  ? 'Extra credits: Unlimited'
                                  : activeSubscriptionLimits.credits.balance
                                    ? `Extra credits: ${activeSubscriptionLimits.credits.balance}`
                                    : 'Extra credits available'}
                              </div>
                            )}
                        </div>
                      ) : (
                        <p className="meta" style={{ margin: 0, fontSize: '0.78rem' }}>
                          {limitsRefreshing
                            ? 'Loading subscription limits…'
                            : 'No subscription limits loaded yet.'}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>,
              document.body
            )}

          {trustPending && !chat.loading && (
            <div className="sidechat-note" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.55rem' }}>
              <div>
                <strong>Trust this project&apos;s .pi/ configuration?</strong>
                <p className="meta" style={{ margin: '0.25rem 0 0' }}>
                  Detected project resources: {chat.piEnvironment.trust.detectedPaths.join(', ')}. Trusting allows pi to load local settings, packages, and extensions in this project.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <ActionButton icon="check" onClick={() => void chat.setProjectTrust('approved')}>
                  Trust .pi/ config
                </ActionButton>
                <ActionButton icon="close" className="secondary" onClick={() => void chat.setProjectTrust('denied')}>
                  Ignore .pi/ config
                </ActionButton>
              </div>
            </div>
          )}

          {!trustPending && !hasConfiguredModel && !chat.loading && (
            <div className="sidechat-note" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.5rem' }}>
              <div>
                <strong>No model provider signed in</strong>
                <p className="meta" style={{ margin: '0.25rem 0 0' }}>
                  Configure an API key, OAuth login, or custom endpoint in Providers. Credentials are saved in standard <code>~/.pi/agent/</code>.
                </p>
              </div>
              <ActionButton icon="key" onClick={() => onOpenSettings('providers')}>
                Configure Providers
              </ActionButton>
            </div>
          )}

          <div className="sidechat-transcript" ref={transcriptRef}>
            <div className="sidechat-scroll" ref={scroller} onScroll={onScroll}>
          <div ref={content} className="sidechat-scroll-inner">
            {chat.messages.length === 0 && chat.streamingText === null && piReady && (
              <div className="sidechat-empty">
                <p>Work in this Project with the Pi agent harness.</p>
                <p className="meta">
                  Sessions, logins, models, and extensions share <code>~/.pi/agent/</code> directory with the pi CLI.
                </p>
              </div>
            )}

            {displayTurns.map((turn, turnIndex) => {
              const slotKey = `${chat.activeId ?? 'draft'}:${turnIndex}`
              return (
                <ChatTurn
                  key={turn.key}
                  message={turn.message}
                  tools={turn.tools}
                  thinking={turn.thinking}
                  thinkingDurationMs={turn.thinkingDurationMs}
                  thinkingExpanded={thinkingExpandedBySlot[slotKey]}
                  onToggleThinking={(next) => setThinkingSlotExpanded(slotKey, next)}
                  sessionId={chat.activeId}
                  projectPath={projectPath}
                  providerLabel={turn.message.provider}
                  fresh={settled?.id === chat.activeId && turn.messageIndex >= settled.count}
                  pendingToolCallId={pendingChatBlockToolCallId}
                  extensions={extensions}
                  themeState={themeState}
                  moduleLoader={moduleLoader}
                  onOpenImage={setLightboxImage}
                  onOpenProjectFile={onOpenProjectFile}
                />
              )
            })}

            {chat.pendingExtensionDialog && (
              <ExtensionDialog
                key={chat.pendingExtensionDialog.requestId}
                dialog={chat.pendingExtensionDialog}
                disabled={false}
                onRespond={chat.respondExtensionDialog}
              />
            )}

            {chat.pendingChatBlockRequest &&
              (() => {
                const req = chat.pendingChatBlockRequest
                const block = extensions?.findChatBlockForRequest(req.requestType) ?? null
                if (!block) {
                  return (
                    <div className="extension-dialog-card" role="dialog" aria-label={req.requestType}>
                      <strong>Waiting for extension UI ({req.requestType})</strong>
                      <p className="meta" style={{ margin: '0.35rem 0' }}>
                        No installed piframe chat block renderer handles <code>{req.requestType}</code>.
                      </p>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void chat.respondChatBlockRequest(req.requestId, { cancelled: true })
                        }
                      >
                        Cancel
                      </button>
                    </div>
                  )
                }
                const ctx: ChatBlockContext = {
                  kind: 'chatBlock',
                  extensionId: block.extensionId,
                  mode: 'pending',
                  sessionId: chat.activeId,
                  toolCallId: req.toolCallId,
                  request: req,
                  theme: themeState,
                  rpc: createExtensionRpcApi(block.extensionId),
                  settings: createExtensionSettingsApi(block.extensionId),
                  respond: (value) =>
                    chat.respondChatBlockRequest(req.requestId, { value }),
                  cancel: () =>
                    chat.respondChatBlockRequest(req.requestId, { cancelled: true })
                }
                return (
                  <ExtensionMount
                    key={req.requestId}
                    entryUrl={block.entryUrl}
                    label={block.id}
                    context={ctx}
                    mountKey={`pending:${block.extensionId}:${req.requestId}`}
                    className="chat-extension-block pending"
                    moduleLoader={moduleLoader}
                  />
                )
              })()}

            {(() => {
              const hasStreamingText = Boolean(chat.streamingText?.trim())
              const hasStreamingThinking = Boolean(chat.streamingThinking?.trim())
              const showLiveTools = !hasStreamingText && runningLiveTools.length > 0
              const isActivelyThinking =
                hasStreamingThinking && !hasStreamingText && !showLiveTools
              const showTyping =
                !hasStreamingText &&
                !hasStreamingThinking &&
                !hasPendingInteraction &&
                !showLiveTools &&
                (answering ||
                  chat.streamingText !== null ||
                  visibleLiveTools.length > 0)
              if (!hasStreamingText && !hasStreamingThinking && !showLiveTools && !showTyping) {
                return null
              }
              return (
                <div
                  className={`chat-turn assistant partial${!hasStreamingText && !hasStreamingThinking && !showLiveTools ? ' thinking' : ''}`}
                >
                  {hasStreamingThinking && (
                    <ThinkingBlock
                      key={`${chat.activeId ?? 'draft'}:${displayTurns.length}`}
                      thinking={chat.streamingThinking!}
                      streaming={isActivelyThinking}
                      expandedOverride={
                        thinkingExpandedBySlot[`${chat.activeId ?? 'draft'}:${displayTurns.length}`]
                      }
                      onToggleExpanded={(next) =>
                        setThinkingSlotExpanded(
                          `${chat.activeId ?? 'draft'}:${displayTurns.length}`,
                          next
                        )
                      }
                      projectPath={projectPath}
                      onOpenProjectFile={onOpenProjectFile}
                    />
                  )}
                  {showLiveTools && (
                    <ToolActivityList tools={runningLiveTools} sessionId={chat.activeId} />
                  )}
                  {hasStreamingText ? (
                    <AssistantMarkdown
                      source={chat.streamingText!}
                      projectPath={projectPath}
                      onOpenProjectFile={onOpenProjectFile}
                    />
                  ) : (
                    showTyping && (
                      <span className="chat-typing" role="status" aria-label="Thinking">
                        <i />
                        <i />
                        <i />
                      </span>
                    )
                  )}
                </div>
              )
            })()}

            {chat.queuedSteering.map((queued) => (
              <div
                key={queued.id}
                className="chat-turn user queued"
                data-queued="steering"
                aria-label="Queued steering message"
              >
                <div className="chat-bubble">
                  {queued.quote && <QuoteCard quote={queued.quote} />}
                  {queued.attachments && queued.attachments.length > 0 && (
                    <MessageAttachments
                      attachments={queued.attachments}
                      onOpenImage={setLightboxImage}
                      onOpenProjectFile={onOpenProjectFile}
                    />
                  )}
                  {queued.text && <div className="chat-body">{queued.text}</div>}
                </div>
              </div>
            ))}

            {chat.extensionNotifications.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', margin: '0.4rem 0' }}>
                {chat.extensionNotifications.map((note) => (
                  <div
                    key={note.id}
                    className={note.level === 'error' ? 'sidechat-error' : 'sidechat-dictation-notice'}
                    role="status"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}
                  >
                    <span>{note.message}</span>
                    <IconButton
                      icon="close"
                      size="sm"
                      aria-label="Dismiss notification"
                      onClick={() => chat.dismissExtensionNotification(note.id)}
                    />
                  </div>
                ))}
              </div>
            )}

            {chat.error && (
              <div className="sidechat-error" role="alert">
                {chat.error}{' '}
                <Button variant="ghost" size="sm" onClick={chat.clearError}>
                  Dismiss
                </Button>
              </div>
            )}
          </div>
        </div>

        {!following && (
          <button
            type="button"
            className="sidechat-latest"
            onClick={jumpToLatest}
            aria-label="Scroll to latest response"
            title="Scroll to latest response"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
              <path
                d="M10 4v12m-5-5 5 5 5-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      {answerOffer && (
        <button
          type="button"
          className="pf-ask-about ask-about"
          style={{
            left: Math.min(Math.max(answerOffer.x, 64), window.innerWidth - 64),
            top: answerOffer.y
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onAskAbout({ text: answerOffer.text, source: 'answer' })
            window.getSelection()?.removeAllRanges()
            setAnswerOffer(null)
          }}
        >
          Ask about this
        </button>
      )}

      <div className="sidechat-composer">
        <div className="sidechat-composer-inner">
        {Object.keys(chat.extensionStatuses).length > 0 && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.35rem',
              padding: '0 0.25rem 0.35rem'
            }}
          >
            {Object.entries(chat.extensionStatuses).map(([key, value]) => (
              <span key={key} className="plugin-chip" style={{ fontSize: '0.72rem' }}>
                {value}
              </span>
            ))}
          </div>
        )}
        {Object.entries(chat.extensionWidgets)
          .filter(([, w]) => w.placement !== 'belowEditor')
          .map(([key, widget]) => (
            <div
              key={key}
              className="sidechat-dictation-notice"
              style={{ whiteSpace: 'pre-wrap', textAlign: 'left', marginBottom: '0.3rem' }}
            >
              {widget.lines.join('\n')}
            </div>
          ))}
        {slashMenuOpen && (
          <div
            role="listbox"
            aria-label="Extension slash commands"
            style={{
              marginBottom: '0.4rem',
              padding: '0.35rem',
              borderRadius: '14px',
              border: '1px solid var(--border)',
              background: 'var(--composer-bg)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.15rem',
              maxHeight: '160px',
              overflowY: 'auto'
            }}
          >
            {slashMatches.map((cmd, index) => {
              const isSelected = index === activeSlashIndex
              return (
                <button
                  key={cmd.name}
                  ref={(el) => {
                    slashOptionRefs.current[index] = el
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`pf-menu-item${isSelected ? ' active' : ''}`}
                  style={{
                    justifyContent: 'space-between',
                    gap: '0.6rem',
                    borderRadius: '7px',
                    fontSize: '0.8rem'
                  }}
                  onMouseEnter={() => setSlashIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applySlashCommand(cmd.name)
                  }}
                >
                  <code style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>/{cmd.name}</code>
                  {cmd.description && (
                    <span
                      className="meta"
                      style={{
                        fontSize: '0.74rem',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {cmd.description}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {dictation.notice && (
          <div className="sidechat-dictation-notice" role="status">
            {dictation.notice}
          </div>
        )}
        {(unsupportedMediaMessage || mediaNotice) && (
          <div
            className={`sidechat-media-notice${unsupportedMediaMessage ? ' warn' : ''}`}
            role="alert"
          >
            <span>{unsupportedMediaMessage ?? mediaNotice}</span>
            {!unsupportedMediaMessage && mediaNotice && (
              <IconButton
                icon="close"
                size="sm"
                aria-label="Dismiss attachment notice"
                onClick={() => setMediaNotice(null)}
              />
            )}
          </div>
        )}
        <QueuedFollowUpPill
          items={chat.queuedFollowUp}
          onSteer={(index) => {
            void chat.promoteQueuedFollowUp(index)
          }}
          onEdit={(index) => {
            void handleEditQueuedFollowUp(index)
          }}
          onDelete={(index) => {
            void chat.removeQueuedFollowUp(index)
          }}
        />
        <div
          className={`sidechat-box${!piReady ? ' disabled' : ''}`}
          data-dictation={dictation.phase}
          data-speaking={dictation.speaking}
          aria-disabled={!piReady || undefined}
          onMouseDown={(event) => {
            if (!piReady) return
            if (
              (event.target as HTMLElement).closest(
                'button, textarea, blockquote, .sidechat-attachments, [role=menu], [tabindex]'
              )
            ) {
              return
            }
            event.preventDefault()
            field.current?.focus()
          }}
        >
          {quote && <QuoteCard quote={quote} onRemove={onQuoteClear} />}
          <ComposerAttachments
            attachments={pendingAttachments}
            supportsImages={modelSupportsImages}
            onRemove={removeAttachment}
          />

          <div className="sidechat-field">
            <textarea
              ref={field}
              className="sidechat-input"
              value={draft}
              rows={1}
              disabled={!piReady}
              readOnly={dictation.phase !== 'idle'}
              placeholder={
                quote
                  ? 'Ask about the highlighted passage…'
                  : pendingAttachments.length > 0
                    ? pendingAttachments.every((att) => att.kind === 'image')
                      ? pendingAttachments.length === 1
                        ? 'Ask about the attached image…'
                        : 'Ask about the attached images…'
                      : pendingAttachments.length === 1
                        ? 'Ask about the attached file…'
                        : 'Ask about the attached files…'
                    : answering
                      ? isMacPlatform()
                        ? 'Enter to steer, Opt + Enter to follow-up…'
                        : 'Enter to steer, Alt + Enter to follow-up…'
                      : 'Ask anything, / for commands…'
              }
              onChange={(event) => {
                if (dictation.notice) dictation.clearNotice()
                setDraft(event.target.value)
              }}
              onPaste={handleComposerPaste}
              onKeyDown={(event) => {
                if (slashMenuOpen && !event.nativeEvent.isComposing) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setSlashIndex((current) => (current + 1) % slashMatches.length)
                    return
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setSlashIndex(
                      (current) => (current - 1 + slashMatches.length) % slashMatches.length
                    )
                    return
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setSlashDismissedDraft(draft)
                    return
                  }
                  if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                    const selected = slashMatches[activeSlashIndex]
                    if (selected) {
                      event.preventDefault()
                      applySlashCommand(selected.name)
                      return
                    }
                  }
                }
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void submit(event.altKey ? 'followUp' : undefined)
                }
              }}
            />
            <textarea
              ref={twin}
              className="sidechat-input sidechat-twin"
              value={draft}
              rows={1}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
            />
          </div>

          <div className="sidechat-actions">
            {piReady && availableProviders.length > 0 && activeProviderInfo && (
              <Menu
                className="sidechat-provider"
                panelClassName="chat-menu"
                title={`Provider: ${activeProviderInfo.name}`}
                ariaLabel={`Choose provider (${activeProviderInfo.name})`}
                align="left"
                side="above"
                heading="Provider"
                showCaret={false}
                label={
                  <ProviderLogo
                    providerId={activeProviderInfo.id}
                    name={activeProviderInfo.name}
                    size={15}
                  />
                }
                items={providerMenuItems}
              />
            )}

            {piReady && modelMenuItems.length > 0 && (
              <Menu
                className="sidechat-model"
                panelClassName="chat-menu"
                title="Choose model"
                ariaLabel="Choose model"
                align="left"
                side="above"
                heading={activeProviderInfo?.name}
                showCaret={false}
                label={
                  <span className="sidechat-picker-label">
                    {currentModelInfo?.name || currentModelId || 'Select model'}
                  </span>
                }
                items={modelMenuItems}
              />
            )}

            {piReady &&
              availableProviders.length > 0 &&
              activeProviderInfo &&
              currentModelInfo && (
              <Menu
                className="sidechat-reasoning"
                panelClassName="chat-menu"
                title="Thinking level"
                ariaLabel="Thinking level"
                align="left"
                side="above"
                heading="Thinking"
                showCaret={false}
                label={
                  <>
                    <ThinkIcon />
                    <span className="sidechat-picker-label">{THINKING_LABELS[currentThinking]}</span>
                  </>
                }
                items={thinkingOptions.map((level) => ({
                  id: level,
                  label: THINKING_LABELS[level],
                  checked: level === currentThinking,
                  checkType: 'radio',
                  disabled: answering,
                  onSelect: () => {
                    if (answering) return
                    void chat.setThinkingLevel(level)
                  }
                }))}
              />
            )}

            <span className="sidechat-actions-spacer" />

            {piReady && (
              <button
                type="button"
                className="sidechat-attach"
                data-loading={pickingAttachments ? 'true' : undefined}
                aria-busy={pickingAttachments || undefined}
                aria-label={pickingAttachments ? 'Selecting files…' : 'Attach files'}
                title={pickingAttachments ? 'Selecting files…' : 'Attach files'}
                disabled={
                  !piReady ||
                  !chat.activeId ||
                  stagingMedia ||
                  pickingAttachments ||
                  voice.mode !== 'idle' ||
                  dictation.phase !== 'idle'
                }
                onClick={() => void pickAttachments()}
              >
                {pickingAttachments ? (
                  <DictationSpinnerIcon size={16} />
                ) : (
                  <Icon name="paperclip" size={16} />
                )}
              </button>
            )}

            {dictationAvailable && (
              <button
                type="button"
                className="sidechat-dictate"
                data-phase={dictation.phase}
                aria-pressed={dictation.phase !== 'idle'}
                aria-label={
                  dictation.phase === 'idle'
                    ? 'Dictate'
                    : dictation.phase === 'connecting'
                      ? 'Connecting dictation…'
                      : dictation.phase === 'finishing'
                        ? 'Finishing dictation…'
                        : 'Stop dictation'
                }
                title={
                  dictation.phase === 'idle'
                    ? 'Dictate'
                    : dictation.phase === 'connecting'
                      ? 'Connecting dictation… (click to cancel)'
                      : dictation.phase === 'finishing'
                        ? 'Finishing dictation…'
                        : 'Stop dictation'
                }
                disabled={
                  !piReady ||
                  !chat.activeId ||
                  answering ||
                  voice.mode !== 'idle' ||
                  dictation.phase === 'finishing'
                }
                onClick={dictation.toggle}
              >
                {dictation.phase === 'idle' ? (
                  <MicIcon size={16} />
                ) : dictation.phase === 'connecting' ? (
                  <DictationSpinnerIcon size={16} />
                ) : (
                  <DictationStopIcon size={16} />
                )}
              </button>
            )}

            {answering && !hasComposerContent ? (
              <button
                key="stop"
                type="button"
                className="sidechat-send stop"
                title="Stop response"
                aria-label="Stop response"
                onClick={() => void chat.abort()}
              >
                <StopIcon />
              </button>
            ) : showVoiceButton ? (
              <button
                key="voice"
                ref={voiceBtnRef}
                type="button"
                className={`sidechat-voice-btn${voice.mode === 'entering' ? ' launching' : ''}`}
                title="Start voice mode"
                aria-label="Start voice mode"
                disabled={!chat.activeId || voice.mode !== 'idle'}
                onClick={handleEnterVoice}
              >
                <VoiceModeIcon size={16} />
              </button>
            ) : (
              <button
                key="send"
                type="button"
                className="sidechat-send"
                title={answering ? 'Steer response (Enter)' : 'Send (Enter) · Shift+Enter for newline'}
                aria-label={answering ? 'Steer response' : 'Send'}
                disabled={
                  !piReady ||
                  !hasComposerContent ||
                  !chat.activeId ||
                  stagingMedia ||
                  Boolean(unsupportedMediaMessage) ||
                  dictation.phase !== 'idle'
                }
                onClick={() => void submit()}
              >
                <SendIcon />
              </button>
            )}
          </div>
        </div>
        </div>
      </div>
        </>
      )}

      <VoiceTransitionOverlay
        active={voice.mode === 'entering'}
        originRect={voice.originRect}
        onWaveComplete={voice.completeTransition}
      />

      {voice.mode === 'active' && (
        <div className="voice-stage">
          <div className="voice-transcript-scroll" ref={voiceScrollRef}>
            {voice.turns.length === 0 ? (
              <div className="voice-transcript-empty">
                {voice.visualState === 'connecting'
                  ? 'Connecting to voice session…'
                  : voice.visualState === 'error'
                    ? 'Unable to connect to voice session.'
                    : 'Listening — speak naturally, or ask pi about this project.'}
              </div>
            ) : (
              <div className="voice-transcript-list">
                {voice.turns.map((turn, index) => (
                  <VoiceTurnView
                    key={turn.id}
                    turn={turn}
                    projectPath={projectPath}
                    onOpenProjectFile={onOpenProjectFile}
                    thinking={
                      index === voice.turns.length - 1 &&
                      voice.visualState === 'thinking' &&
                      !turn.assistantFinal &&
                      !turn.committed
                    }
                  />
                ))}
              </div>
            )}

            {chat.pendingExtensionDialog && (
              <ExtensionDialog
                key={chat.pendingExtensionDialog.requestId}
                dialog={chat.pendingExtensionDialog}
                disabled={false}
                onRespond={chat.respondExtensionDialog}
              />
            )}
          </div>

          <VoiceBottomBar
            visualState={voice.visualState}
            muted={voice.muted}
            getLevels={voice.getLevels}
            statusText={voice.statusText}
            errorText={voice.errorText}
            onToggleMute={voice.toggleMute}
            onHangUp={handleHangUp}
          />
        </div>
      )}
      </div>

      <div
        className="sidechat-sessions-pane"
        data-open={String(expanded)}
        inert={!expanded}
        aria-hidden={!expanded}
        style={{ '--sessions-width': `${sessionsWidth}px` } as CSSProperties}
      >
        {expanded && (
          <>
            <div
              className="sidechat-sessions-grip"
              onPointerDown={startSessionsWidthDrag}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sessions list"
            />
            <SessionsView
              sessions={chat.sessions}
              currentWindowId={chat.currentWindowId ?? null}
              activeSessionId={chat.activeId}
              expandedMode={true}
              onSelectSession={(id) => {
                chat.openSession(id)
              }}
              onStartNew={() => {
                chat.startNew()
              }}
              onRenameSession={chat.renameSession}
              onDeleteSession={(session) => setConfirmDelete(session)}
              onSearchSessions={chat.searchSessions}
              onExitToChat={() => undefined}
            />
          </>
        )}
      </div>

      {dragActive && canAcceptMediaDrop && (
        <div className="sidechat-drop-overlay" aria-live="polite">
          <div className="sidechat-drop-card">
            <AttachIcon />
            <span>{dropOverlayHint}</span>
          </div>
        </div>
      )}

      {lightboxImage && (
        <div
          className="sidechat-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.name}
          onClick={() => setLightboxImage(null)}
        >
          <div className="sidechat-lightbox-frame" onClick={(event) => event.stopPropagation()}>
            <img src={lightboxImage.url} alt={lightboxImage.name} />
            <div className="sidechat-lightbox-bar">
              <span>{lightboxImage.name}</span>
              <IconButton
                icon="close"
                size="sm"
                aria-label="Close image preview"
                onClick={() => setLightboxImage(null)}
              />
            </div>
          </div>
        </div>
      )}

      {confirmRequest && confirmDelete && (
        <ConfirmDialog
          request={confirmRequest}
          onResult={(confirmed) => {
            const target = confirmDelete
            setConfirmDelete(null)
            if (confirmed) void chat.deleteSession(target.id)
          }}
        />
      )}
    </aside>
  )
}
