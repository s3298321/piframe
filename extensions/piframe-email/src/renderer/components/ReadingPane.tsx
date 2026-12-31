import { useEffect, useMemo, useState, type JSX, type MouseEvent } from 'react'
import DOMPurify from 'dompurify'
import { Badge, Banner, Button, Icon, LoadingState, StateCard } from '@piframe/ui/react'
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
  'style'
]

const FORBID_ATTR = ['srcdoc', 'formaction', 'xlink:href']
const REMOTE_URL_RE = /^(?:https?:)?\/\//i
const UNSAFE_SCHEME_RE = /^\s*(?:javascript|vbscript|data):/i
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi

function isRemoteUrl(raw: string): boolean {
  return REMOTE_URL_RE.test(raw.trim())
}

function isUnsafeScheme(raw: string): boolean {
  return UNSAFE_SCHEME_RE.test(raw.trim())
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

  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false
  })
  if (!fragment) {
    return { html: '', blockedImageCount: 0 }
  }

  let blockedImageCount = 0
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

    // Scrub `url(...)` in inline style attributes.
    const style = el.getAttribute('style')
    if (style && /url\s*\(/i.test(style)) {
      let localBlocked = 0
      const cleanedStyle = style.replace(CSS_URL_RE, (match, _quote: string, url: string) => {
        if (isUnsafeScheme(url)) {
          return 'none'
        }
        if (blockRemoteImages && isRemoteUrl(url)) {
          localBlocked += 1
          return 'none'
        }
        return match
      })
      blockedImageCount += localBlocked
      const declarations = cleanedStyle
        .split(';')
        .map((decl) => decl.trim())
        .filter((decl) => decl.length > 0 && !/:\s*none\s*$/i.test(decl))
      if (declarations.length > 0) {
        el.setAttribute('style', declarations.join('; '))
      } else {
        el.removeAttribute('style')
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
      width="14"
      height="14"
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
      width="14"
      height="14"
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
  onAskPi: (thread: EmailThreadSummary, latestMessage: EmailMessageDetail | null) => void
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
              onClick={handleLinkClick}
              // Output is strictly sanitized by DOMPurify + custom attribute/scheme/remote-image scrub.
              dangerouslySetInnerHTML={{ __html: sanitized.html }}
            />
          ) : (
            <pre className="mail-text-body">{message.textBody}</pre>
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
  onAskPi,
  onOpenExternal
}: ReadingPaneProps): JSX.Element {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    if (messages.length > 0) {
      setExpandedIds(new Set([messages[messages.length - 1].id]))
    } else {
      setExpandedIds(new Set())
    }
  }, [thread?.accountId, thread?.threadId, messages.length])

  if (!thread) {
    return (
      <section className="mail-pane mail-reading-pane" aria-label="Reading pane">
        <StateCard
          centered
          icon="mail"
          title="Select a conversation"
          description="Choose a thread from the list to read messages, reply, or ask Pi to draft a response."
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

  return (
    <section className="mail-pane mail-reading-pane" aria-label="Reading pane">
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

        <Button
          variant="secondary"
          size="sm"
          icon="sparkles"
          onClick={() => onAskPi(thread, latestMessage)}
        >
          Ask Pi
        </Button>
      </div>

      <div className="mail-reading-scroll">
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
    </section>
  )
}
