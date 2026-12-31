import type { JSX } from 'react'
import { Badge, Button, Icon, StateCard, StatusDot } from '@piframe/ui/react'
import { formatAddressList, formatMessageTimestamp } from '../../shared/email-utils'
import type {
  EmailAccountView,
  EmailDraft,
  EmailThreadSummary,
  EmailViewFilter
} from '../../shared/types'

const FOLDER_TITLES: Record<EmailViewFilter, string> = {
  inbox: 'Inbox',
  unread: 'Unread',
  starred: 'Starred',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  trash: 'Trash'
}

export function threadSelectionKey(thread: Pick<EmailThreadSummary, 'accountId' | 'threadId'>): string {
  return `${thread.accountId}::${thread.threadId}`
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

function formatParticipants(thread: EmailThreadSummary): string {
  if (!thread.participants || thread.participants.length === 0) return 'Unknown sender'
  return thread.participants.map((p) => p.name?.trim() || p.email).join(', ')
}

export interface ThreadListProps {
  folder: EmailViewFilter
  density: 'comfortable' | 'compact'
  threads: EmailThreadSummary[]
  drafts: EmailDraft[]
  accounts: EmailAccountView[]
  selectedThreadKey: string | null
  selectedDraftId: string | null
  searchQuery: string
  searchingRemote: boolean
  onSelectThread: (thread: EmailThreadSummary) => void
  onSelectDraft: (draft: EmailDraft) => void
  onToggleThreadStar: (thread: EmailThreadSummary) => void
  onSearchRemote: () => void
  onCompose: () => void
}

export function ThreadList({
  folder,
  density,
  threads,
  drafts,
  accounts,
  selectedThreadKey,
  selectedDraftId,
  searchQuery,
  searchingRemote,
  onSelectThread,
  onSelectDraft,
  onToggleThreadStar,
  onSearchRemote,
  onCompose
}: ThreadListProps): JSX.Element {
  const isDrafts = folder === 'drafts'
  const showAccountDot = accounts.length > 1
  const accountById = new Map(accounts.map((acc) => [acc.id, acc]))
  const trimmedQuery = searchQuery.trim()
  const count = isDrafts ? drafts.length : threads.length

  return (
    <section
      className={`mail-pane mail-list-pane${density === 'compact' ? ' mail-list-pane--compact' : ''}`}
      aria-label={isDrafts ? 'Drafts list' : 'Threads list'}
    >
      <div className="mail-list-toolbar">
        <span className="mail-list-title">{FOLDER_TITLES[folder]}</span>
        <span className="mail-list-count">{count}</span>
      </div>

      {trimmedQuery.length > 0 && !isDrafts && (
        <div className="mail-remote-search-bar">
          <span>Filtering “{trimmedQuery}”</span>
          <Button
            variant="secondary"
            size="sm"
            icon="search"
            disabled={searchingRemote}
            onClick={onSearchRemote}
          >
            {searchingRemote ? 'Searching…' : 'Search on server'}
          </Button>
        </div>
      )}

      <div className="mail-thread-scroll">
        {isDrafts ? (
          drafts.length === 0 ? (
            <StateCard
              centered
              icon="fileText"
              title="No drafts"
              description="Drafts you compose or ask Pi to prepare will appear here."
              actions={
                <Button variant="secondary" size="sm" icon="edit" onClick={onCompose}>
                  Compose
                </Button>
              }
            />
          ) : (
            drafts.map((draft) => {
              const selected = selectedDraftId === draft.id
              const account = accountById.get(draft.accountId)
              const recipients =
                draft.to.length > 0 ? formatAddressList(draft.to) : 'No recipients yet'
              const statusTone =
                draft.status === 'failed'
                  ? 'err'
                  : draft.status === 'sending'
                    ? 'accent'
                    : 'neutral'
              return (
                <div
                  key={draft.id}
                  className={`mail-thread-item${selected ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    className="mail-thread-row mail-draft-row"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelectDraft(draft)}
                  >
                    <div className="mail-thread-top">
                      <span className="mail-thread-sender-wrap">
                        {showAccountDot && account && (
                          <span
                            className="mail-thread-account-dot"
                            style={{ backgroundColor: account.color }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="mail-thread-sender">{recipients}</span>
                      </span>
                      <span className="mail-thread-date">
                        {formatMessageTimestamp(draft.updatedAt)}
                      </span>
                    </div>
                    <div className="mail-thread-subject-row">
                      <span className="mail-thread-subject">
                        {draft.subject || '(No subject)'}
                      </span>
                      <Badge tone={statusTone}>
                        {draft.status === 'sending'
                          ? 'Sending'
                          : draft.status === 'failed'
                            ? 'Failed'
                            : 'Draft'}
                      </Badge>
                    </div>
                    <span className="mail-thread-snippet">
                      {draft.body.trim() || 'Empty draft'}
                    </span>
                  </button>
                </div>
              )
            })
          )
        ) : threads.length === 0 ? (
          <StateCard
            centered
            icon="mail"
            title={trimmedQuery ? 'No matching emails' : `No messages in ${FOLDER_TITLES[folder]}`}
            description={
              trimmedQuery
                ? 'Try another search term or search directly on your mail server.'
                : 'Messages synced or stored locally in this folder will appear here.'
            }
            actions={
              trimmedQuery ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon="search"
                  disabled={searchingRemote}
                  onClick={onSearchRemote}
                >
                  {searchingRemote ? 'Searching…' : 'Search on server'}
                </Button>
              ) : undefined
            }
          />
        ) : (
          threads.map((thread) => {
            const key = threadSelectionKey(thread)
            const selected = selectedThreadKey === key
            const unread = thread.unreadCount > 0
            const account = accountById.get(thread.accountId)
            return (
              <div
                key={key}
                className={[
                  'mail-thread-item',
                  selected ? 'is-selected' : '',
                  unread ? 'is-unread' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <button
                  type="button"
                  className="mail-thread-row"
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onSelectThread(thread)}
                >
                  <div className="mail-thread-top">
                    <span className="mail-thread-sender-wrap">
                      {unread && <StatusDot tone="unread" title="Unread" />}
                      {showAccountDot && account && (
                        <span
                          className="mail-thread-account-dot"
                          style={{ backgroundColor: account.color }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="mail-thread-sender">{formatParticipants(thread)}</span>
                    </span>
                    <span className="mail-thread-date">
                      {formatMessageTimestamp(thread.latestDate)}
                    </span>
                  </div>
                  <div className="mail-thread-subject-row">
                    <span className="mail-thread-subject">
                      {thread.subject || '(No subject)'}
                    </span>
                    <span className="mail-thread-meta">
                      {thread.hasAttachments && <Icon name="paperclip" size={12} />}
                      {thread.messageCount > 1 && <Badge>{thread.messageCount}</Badge>}
                    </span>
                  </div>
                  <span className="mail-thread-snippet">{thread.snippet}</span>
                </button>
                <button
                  type="button"
                  className={`mail-star-btn${thread.isStarred ? ' is-starred' : ''}`}
                  aria-label={thread.isStarred ? 'Unstar thread' : 'Star thread'}
                  aria-pressed={thread.isStarred}
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleThreadStar(thread)
                  }}
                >
                  <StarGlyph filled={thread.isStarred} />
                </button>
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
