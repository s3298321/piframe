import { useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react'
import DOMPurify from 'dompurify'
import { quoteSelectionText } from '@piframe/ui/core'
import { AskAboutPill, Badge, Banner, Button, Icon, LoadingState, StateCard } from '@piframe/ui/react'
import {
  formatAddressList,
  formatEmailAddress,
  formatMessageTimestamp,
  isSafeExternalUrl
} from '../../shared/email-utils'
import type {
  EmailAccountView,
  EmailMessageDetail,
  EmailThreadSummary
} from '../../shared/types'

const FORBID_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base',
  'style',
  'svg',
  'math',
  'video',
  'audio',
  'track'
]

const FORBID_ATTR = ['srcdoc', 'formaction', 'xlink:href']
const REMOTE_URL_RE = /^(?:https?:)?\/\//i
const UNSAFE_SCHEME_RE = /^\s*(?:javascript|vbscript|data):/i
const CSS_IMAGE_FN_RE = /(?:^|[^a-zA-Z0-9_-])((?:-webkit-)?image-set|image|url)\s*\(/gi
const QUOTED_STR_RE = /(['"])([^'"]*)\1/g

function isRemoteUrl(raw: string): boolean {
  return REMOTE_URL_RE.test(raw.trim())
}

function isUnsafeScheme(raw: string): boolean {
  return UNSAFE_SCHEME_RE.test(raw.trim())
}

function findClosingParen(input: string, openIndex: number): number {
  let depth = 0
  let quote: string | null = null
  let escaped = false
  for (let i = openIndex; i < input.length; i++) {
    const ch = input[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (quote) {
      if (ch === '\\') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return input.length - 1
}

function cssArgsMatchUrl(args: string, predicate: (url: string) => boolean): boolean {
  QUOTED_STR_RE.lastIndex = 0
  let qm: RegExpExecArray | null
  while ((qm = QUOTED_STR_RE.exec(args)) !== null) {
    if (predicate(qm[2])) return true
  }
  const nestedUrlRe = /url\(\s*([^'"\s)]+)\s*\)/gi
  let um: RegExpExecArray | null
  while ((um = nestedUrlRe.exec(args)) !== null) {
    if (predicate(um[1])) return true
  }
  return args
    .split(/[\s,]+/)
    .map((tok) => tok.trim().replace(/^['"]|['"]$/g, ''))
    .some((tok) => Boolean(tok) && predicate(tok))
}

function normalizeCssForInspection(raw: string): string {
  // Strip CSS comments (including unterminated trailing comment) and decode CSS backslash escapes.
  const withoutComments = raw.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
  return withoutComments.replace(
    /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\n\r\f])|(.))/g,
    (_match, hex: string | undefined, newline: string | undefined, ch: string | undefined) => {
      if (hex) {
        const code = parseInt(hex, 16)
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return '\uFFFD'
        }
        return String.fromCodePoint(code)
      }
      if (newline) return ''
      return ch ?? ''
    }
  )
}

function scrubCssRemoteImages(
  style: string,
  blockRemoteImages: boolean
): { style: string; blockedCount: number; didRewrite: boolean } {
  const normalized = normalizeCssForInspection(style)
  let blockedCount = 0
  let didRewrite = normalized !== style
  let out = ''
  let cursor = 0
  CSS_IMAGE_FN_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = CSS_IMAGE_FN_RE.exec(normalized)) !== null) {
    const fnName = match[1]
    const nameOffset = match.index + match[0].toLowerCase().lastIndexOf(fnName.toLowerCase())
    const openParenIdx = normalized.indexOf('(', nameOffset + fnName.length)
    if (openParenIdx < 0) continue
    const closeParenIdx = findClosingParen(normalized, openParenIdx)
    const args = normalized.slice(openParenIdx + 1, closeParenIdx)
    const hasUnsafe = cssArgsMatchUrl(args, isUnsafeScheme)
    const hasRemote = cssArgsMatchUrl(args, isRemoteUrl)

    out += normalized.slice(cursor, nameOffset)
    if (hasUnsafe) {
      out += 'none'
      didRewrite = true
    } else if (blockRemoteImages && hasRemote) {
      blockedCount += 1
      out += 'none'
      didRewrite = true
    } else {
      out += normalized.slice(nameOffset, closeParenIdx + 1)
    }

    cursor = closeParenIdx + 1
    CSS_IMAGE_FN_RE.lastIndex = cursor
  }

  out += normalized.slice(cursor)
  return { style: out, blockedCount, didRewrite }
}

function countForbiddenRemoteMedia(html: string): number {
  if (typeof DOMParser === 'undefined') return 0
  const doc = new DOMParser().parseFromString(html, 'text/html')
  let count = 0
  const mediaEls = doc.querySelectorAll('svg image, svg feImage, svg feimage, svg use, video, audio, track')
  for (const el of Array.from(mediaEls)) {
    const hasDirectRemote = ['href', 'xlink:href', 'src', 'poster'].some((name) => {
      const val = el.getAttribute(name)
      return Boolean(val && isRemoteUrl(val))
    })
    const tag = el.tagName.toLowerCase()
    const hasChildRemoteSource =
      (tag === 'video' || tag === 'audio') &&
      Array.from(el.querySelectorAll('source')).some((srcEl) => {
        const s = srcEl.getAttribute('src') ?? ''
        const ss = srcEl.getAttribute('srcset') ?? ''
        return isRemoteUrl(s) || (ss ? hasRemoteSrcset(ss) : false)
      })
    if (hasDirectRemote || hasChildRemoteSource) {
      count += 1
    }
  }
  return count
}

function hasRemoteSrcset(srcset: string): boolean {
  return srcset
    .split(',')
    .map((part) => part.trim().split(/\s+/)[0] ?? '')
    .some((url) => isRemoteUrl(url))
}

function stripUnsafeSrcset(srcset: string): string {
  return srcset
    .split(',')
    .map((part) => part.trim())
    .filter((part) => {
      const url = part.split(/\s+/)[0] ?? ''
      return Boolean(url) && !isUnsafeScheme(url)
    })
    .join(', ')
}

function formatAttachmentSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function sanitizeEmailHtml(
  html: string,
  blockRemoteImages: boolean
): { html: string; blockedImageCount: number } {
  if (!html || typeof html !== 'string') {
    return { html: '', blockedImageCount: 0 }
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { html: '', blockedImageCount: 0 }
  }

  let blockedImageCount = blockRemoteImages ? countForbiddenRemoteMedia(html) : 0
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false
  })
  if (!fragment) {
    return { html: '', blockedImageCount }
  }

  const elements = Array.from(fragment.querySelectorAll('*'))

  for (const el of elements) {
    // Strip any remaining inline event handler attributes defensively.
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith('on')) {
        el.removeAttribute(attr.name)
      }
    }

    const tag = el.tagName.toLowerCase()

    if (tag === 'img') {
      const src = el.getAttribute('src') ?? ''
      const srcset = el.getAttribute('srcset') ?? ''

      if (isUnsafeScheme(src)) {
        el.removeAttribute('src')
      }
      const cleanSrcset = srcset ? stripUnsafeSrcset(srcset) : ''
      if (srcset && !cleanSrcset) {
        el.removeAttribute('srcset')
      } else if (srcset && cleanSrcset !== srcset) {
        el.setAttribute('srcset', cleanSrcset)
      }

      const currentSrc = el.getAttribute('src') ?? ''
      const currentSrcset = el.getAttribute('srcset') ?? ''
      const hasRemote = isRemoteUrl(currentSrc) || (currentSrcset ? hasRemoteSrcset(currentSrcset) : false)

      if (blockRemoteImages && hasRemote) {
        blockedImageCount += 1
        el.remove()
        continue
      }
    }

    if (tag === 'source') {
      const src = el.getAttribute('src') ?? ''
      const srcset = el.getAttribute('srcset') ?? ''
      if (isUnsafeScheme(src)) el.removeAttribute('src')
      if (srcset) {
        const cleaned = stripUnsafeSrcset(srcset)
        if (!cleaned) el.removeAttribute('srcset')
        else el.setAttribute('srcset', cleaned)
      }
      const currentSrc = el.getAttribute('src') ?? ''
      const currentSrcset = el.getAttribute('srcset') ?? ''
      if (blockRemoteImages && (isRemoteUrl(currentSrc) || hasRemoteSrcset(currentSrcset))) {
        blockedImageCount += 1
        el.remove()
        continue
      }
    }

    // Check legacy `background` and `poster` attributes.
    for (const attrName of ['background', 'poster']) {
      const val = el.getAttribute(attrName)
      if (!val) continue
      if (isUnsafeScheme(val)) {
        el.removeAttribute(attrName)
      } else if (blockRemoteImages && isRemoteUrl(val)) {
        blockedImageCount += 1
        el.removeAttribute(attrName)
      }
    }

    // Scrub CSS remote images (after comment stripping & escape decoding) and strip fixed/sticky positioning.
    const rawStyle = el.getAttribute('style')
    if (rawStyle) {
      const scrubbed = scrubCssRemoteImages(rawStyle, blockRemoteImages)
      blockedImageCount += scrubbed.blockedCount
      let strippedPosition = false
      const declarations = scrubbed.style
        .split(';')
        .map((decl) => decl.trim())
        .filter((decl) => {
          if (decl.length === 0) return false
          if (scrubbed.didRewrite && /:\s*none\s*$/i.test(decl)) return false
          if (/^position\s*:\s*(?:fixed|sticky)(?:\s*!\s*important)?$/i.test(decl)) {
            strippedPosition = true
            return false
          }
          return true
        })
      if (declarations.length === 0) {
        el.removeAttribute('style')
      } else if (scrubbed.didRewrite || strippedPosition) {
        el.setAttribute('style', declarations.join('; '))
      }
    }

    if (tag === 'a') {
      const href = el.getAttribute('href')
      if (href) {
        const trimmed = href.trim()
        const isAnchor = trimmed.startsWith('#')
        if (!isAnchor && !isSafeExternalUrl(trimmed)) {
          el.removeAttribute('href')
        } else if (!isAnchor) {
          el.setAttribute('target', '_blank')
          el.setAttribute('rel', 'noopener noreferrer')
        }
      }
    }
  }

  const wrapper = document.createElement('div')
  wrapper.appendChild(fragment)
  return { html: wrapper.innerHTML, blockedImageCount }
}

function ReplyGlyph(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  )
}

function StarGlyph({ filled }: { filled: boolean }): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  )
}

function toElement(node: Node | null): Element | null {
  if (!node) return null
  return node instanceof Element ? node : node.parentElement
}

function isParkedOrInert(el: HTMLElement | null): boolean {
  if (!el) return true
  if (!el.isConnected) return true
  return Boolean(el.closest('[inert], [aria-hidden="true"]'))
}

export interface ReadingPaneProps {
  thread: EmailThreadSummary | null
  messages: EmailMessageDetail[]
  account: EmailAccountView | null
  loading: boolean
  blockRemoteImages: boolean
  onReply: (message: EmailMessageDetail) => void
  onToggleStar: (message: EmailMessageDetail) => void
  onToggleRead: (thread: EmailThreadSummary) => void
  onArchive: (thread: EmailThreadSummary) => void
  onTrash: (thread: EmailThreadSummary) => void
  onMoveToInbox: (thread: EmailThreadSummary) => void
  onAskSelection: (
    thread: EmailThreadSummary,
    message: EmailMessageDetail,
    selectedText: string
  ) => void
  onOpenExternal: (url: string) => Promise<void>
}

interface MessageCardProps {
  message: EmailMessageDetail
  expanded: boolean
  blockRemoteImages: boolean
  onToggleExpand: () => void
  onOpenExternal: (url: string) => Promise<void>
}

function MessageCard({
  message,
  expanded,
  blockRemoteImages,
  onToggleExpand,
  onOpenExternal
}: MessageCardProps): JSX.Element {
  const [allowRemote, setAllowRemote] = useState(false)

  useEffect(() => {
    setAllowRemote(false)
  }, [message.id, blockRemoteImages])

  const shouldBlock = blockRemoteImages && !allowRemote
  const sanitized = useMemo(() => {
    if (!message.htmlBody) return null
    return sanitizeEmailHtml(message.htmlBody, shouldBlock)
  }, [message.htmlBody, shouldBlock])

  const handleLinkClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target instanceof Element ? event.target : null
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (href.startsWith('#')) return
    event.preventDefault()
    if (isSafeExternalUrl(href)) {
      void onOpenExternal(href)
    }
  }

  return (
    <article className={`mail-message-card${expanded ? '' : ' is-collapsed'}`}>
      <button
        type="button"
        className="mail-message-head"
        aria-expanded={expanded}
        onClick={onToggleExpand}
      >
        <div className="mail-message-from">
          <span className="mail-message-sender">{formatEmailAddress(message.from)}</span>
          {expanded ? (
            <span className="mail-message-recipients">
              To: {formatAddressList(message.to)}
              {message.cc && message.cc.length > 0 ? ` · Cc: ${formatAddressList(message.cc)}` : ''}
            </span>
          ) : (
            <span className="mail-message-collapsed-snippet">{message.snippet}</span>
          )}
        </div>
        <span className="mail-message-date">{formatMessageTimestamp(message.date)}</span>
      </button>

      {expanded && (
        <>
          {sanitized && sanitized.blockedImageCount > 0 && shouldBlock && (
            <Banner
              tone="warn"
              className="mail-remote-images-banner"
              actions={
                <Button variant="secondary" size="sm" onClick={() => setAllowRemote(true)}>
                  Show remote images
                </Button>
              }
            >
              Remote images hidden ({sanitized.blockedImageCount})
            </Banner>
          )}

          {sanitized && sanitized.html ? (
            <div
              className="mail-html-body"
              data-email-body-message-id={message.id}
              onClick={handleLinkClick}
              // Output is strictly sanitized by DOMPurify + custom attribute/scheme/remote-image scrub.
              dangerouslySetInnerHTML={{ __html: sanitized.html }}
            />
          ) : (
            <pre className="mail-text-body" data-email-body-message-id={message.id}>
              {message.textBody || message.snippet}
            </pre>
          )}

          {message.attachments && message.attachments.length > 0 && (
            <div className="mail-attachments" aria-label="Attachments">
              {message.attachments.map((att, idx) => (
                <span key={att.id ?? `${att.filename}-${idx}`} className="mail-attachment-chip">
                  <Icon name="paperclip" size={12} />
                  <span>{att.filename}</span>
                  {att.size !== undefined && (
                    <span className="mail-attachment-size">{formatAttachmentSize(att.size)}</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  )
}

export function ReadingPane({
  thread,
  messages,
  account,
  loading,
  blockRemoteImages,
  onReply,
  onToggleStar,
  onToggleRead,
  onArchive,
  onTrash,
  onMoveToInbox,
  onAskSelection,
  onOpenExternal
}: ReadingPaneProps): JSX.Element {
  const paneRef = useRef<HTMLElement | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [askOffer, setAskOffer] = useState<{
    text: string
    x: number
    y: number
    messageId: string
  } | null>(null)

  useEffect(() => {
    setAskOffer(null)
    if (messages.length > 0) {
      setExpandedIds(new Set([messages[messages.length - 1].id]))
    } else {
      setExpandedIds(new Set())
    }
  }, [thread?.accountId, thread?.threadId, messages.length])

  useEffect(() => {
    if (!thread) {
      setAskOffer(null)
      return
    }

    const inspectSelection = (): void => {
      const pane = paneRef.current
      if (isParkedOrInert(pane)) {
        setAskOffer(null)
        return
      }
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        setAskOffer(null)
        return
      }
      const range = selection.getRangeAt(0)
      const startBody = toElement(range.startContainer)?.closest('[data-email-body-message-id]')
      const endBody = toElement(range.endContainer)?.closest('[data-email-body-message-id]')
      if (!startBody || startBody !== endBody || !pane?.contains(startBody)) {
        setAskOffer(null)
        return
      }
      const messageId = startBody.getAttribute('data-email-body-message-id')
      if (!messageId) {
        setAskOffer(null)
        return
      }
      const text = quoteSelectionText(selection).trim()
      if (!text) {
        setAskOffer(null)
        return
      }
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setAskOffer(null)
        return
      }
      setAskOffer({
        text,
        x: rect.left + rect.width / 2,
        y: rect.top,
        messageId
      })
    }

    const onMouseUp = (): void => {
      inspectSelection()
    }

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.shiftKey || event.key === 'Shift') {
        inspectSelection()
      }
    }

    const onSelectionChange = (): void => {
      if (isParkedOrInert(paneRef.current)) {
        setAskOffer(null)
        return
      }
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) {
        setAskOffer(null)
      }
    }

    const onMouseDown = (event: globalThis.MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.pf-ask-about')) return
      setAskOffer(null)
    }

    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [thread])

  if (!thread) {
    return (
      <section ref={paneRef} className="mail-pane mail-reading-pane" aria-label="Reading pane">
        <StateCard
          centered
          icon="mail"
          title="Select a conversation"
          description="Choose a thread from the list to read messages or reply."
        />
      </section>
    )
  }

  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null
  const isUnread = thread.unreadCount > 0
  const isStarred = latestMessage ? latestMessage.isStarred : thread.isStarred
  const inTrash = thread.folder === 'trash'
  const inArchive = thread.folder === 'archive'

  const toggleExpand = (messageId: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }

  const handleAskOffer = (): void => {
    if (!askOffer) return
    const targetMessage =
      messages.find((m) => m.id === askOffer.messageId) ?? latestMessage
    const selectedText = askOffer.text
    setAskOffer(null)
    window.getSelection()?.removeAllRanges()
    if (targetMessage) {
      onAskSelection(thread, targetMessage, selectedText)
    }
  }

  return (
    <section ref={paneRef} className="mail-pane mail-reading-pane" aria-label="Reading pane">
      <div className="mail-reading-header">
        <div className="mail-reading-actions">
          <Button
            variant="ghost"
            size="sm"
            disabled={!latestMessage}
            onClick={() => latestMessage && onReply(latestMessage)}
          >
            <ReplyGlyph />
            <span>Reply</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!latestMessage}
            aria-pressed={isStarred}
            onClick={() => latestMessage && onToggleStar(latestMessage)}
          >
            <StarGlyph filled={isStarred} />
            <span>{isStarred ? 'Starred' : 'Star'}</span>
          </Button>
          <Button variant="ghost" size="sm" icon="mail" onClick={() => onToggleRead(thread)}>
            {isUnread ? 'Mark read' : 'Mark unread'}
          </Button>
          {inArchive || inTrash ? (
            <Button variant="ghost" size="sm" icon="undo" onClick={() => onMoveToInbox(thread)}>
              Move to Inbox
            </Button>
          ) : (
            <Button variant="ghost" size="sm" icon="archive" onClick={() => onArchive(thread)}>
              Archive
            </Button>
          )}
          {!inTrash && (
            <Button
              variant="ghost"
              size="sm"
              icon="trash"
              className="mail-btn-danger-ghost"
              onClick={() => onTrash(thread)}
            >
              Trash
            </Button>
          )}
        </div>
      </div>

      <div className="mail-reading-scroll" onScroll={() => setAskOffer(null)}>
        <div className="mail-reading-subject-block">
          <h2 className="mail-reading-subject">{thread.subject || '(No subject)'}</h2>
          <div className="mail-reading-submeta">
            {account && <Badge>{account.name}</Badge>}
            <span>
              {messages.length || thread.messageCount}{' '}
              {(messages.length || thread.messageCount) === 1 ? 'message' : 'messages'}
            </span>
          </div>
        </div>

        {loading && messages.length === 0 ? (
          <LoadingState label="Loading conversation…" />
        ) : (
          messages.map((msg) => (
            <MessageCard
              key={msg.id}
              message={msg}
              expanded={expandedIds.has(msg.id) || messages.length === 1}
              blockRemoteImages={blockRemoteImages}
              onToggleExpand={() => toggleExpand(msg.id)}
              onOpenExternal={onOpenExternal}
            />
          ))
        )}
      </div>

      {askOffer && (
        <AskAboutPill
          x={Math.min(
            Math.max(askOffer.x, 64),
            Math.max(64, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 64)
          )}
          y={Math.max(52, askOffer.y)}
          onAsk={handleAskOffer}
        />
      )}
    </section>
  )
}
