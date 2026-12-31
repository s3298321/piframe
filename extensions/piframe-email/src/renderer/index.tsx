import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { Banner, LoadingState } from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import { formatEmailAddress, htmlToPlainText, makeSnippet } from '../shared/email-utils'
import type {
  EmailAccountView,
  EmailDraft,
  EmailFolder,
  EmailMessageDetail,
  EmailNavigationPayload,
  EmailThreadSummary,
  EmailViewFilter,
  WorkspaceExtensionContext
} from '../shared/types'
import { ComposeDialog, type ComposePrefill } from './components/ComposeDialog'
import { DraftView } from './components/DraftView'
import { EmailHeader } from './components/EmailHeader'
import { EmailSidebar } from './components/EmailSidebar'
import { ReadingPane } from './components/ReadingPane'
import { ThreadList, threadSelectionKey } from './components/ThreadList'
import { useEmailData } from './state/useEmailData'
import emailCss from './styles.css?inline'

const STYLE_ID = 'piframe-email-styles'
const emailStyles = createStyleManager(STYLE_ID, emailCss)

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

function isParkedOrHidden(el: HTMLElement | null): boolean {
  if (!el) return true
  if (el.closest('[inert]')) return true
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    if (window.getComputedStyle(el).visibility === 'hidden') return true
  }
  return false
}

function formatReplySubject(subject: string): string {
  const trimmed = subject.trim()
  if (!trimmed) return 'Re:'
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`
}

function synthesizeThreadSummary(messages: EmailMessageDetail[]): EmailThreadSummary {
  const latest = messages[messages.length - 1]
  const seenParticipants = new Set<string>()
  const participants: EmailThreadSummary['participants'] = []
  const labels = new Set<string>()
  for (const msg of messages) {
    const email = msg.from.email.toLowerCase()
    if (!seenParticipants.has(email)) {
      seenParticipants.add(email)
      participants.push(msg.from)
    }
    for (const label of msg.labels ?? []) {
      labels.add(label)
    }
  }
  return {
    threadId: latest.threadId,
    accountId: latest.accountId,
    subject: latest.subject,
    participants,
    snippet: latest.snippet,
    latestDate: latest.date,
    messageCount: messages.length,
    unreadCount: messages.filter((m) => !m.isRead).length,
    isStarred: messages.some((m) => m.isStarred),
    hasAttachments: messages.some((m) => m.hasAttachments),
    folder: latest.folder,
    labels: Array.from(labels),
    messageIds: messages.map((m) => m.id)
  }
}

export function EmailApp({ ctx }: { ctx: WorkspaceExtensionContext }): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const threadFetchSeqRef = useRef(0)
  const loadedThreadKeyRef = useRef<string | null>(null)
  const loadedDataVersionRef = useRef(-1)
  const pendingMovedOutRef = useRef<Map<string, EmailFolder>>(new Map())

  const [folder, setFolder] = useState<EmailViewFilter>('inbox')
  const [focusedAccountId, setFocusedAccountId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [selectedThreadKey, setSelectedThreadKey] = useState<string | null>(null)
  const [selectedThreadFallback, setSelectedThreadFallback] = useState<EmailThreadSummary | null>(
    null
  )
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  const [threadMessages, setThreadMessages] = useState<EmailMessageDetail[]>([])
  const [threadLoading, setThreadLoading] = useState(false)
  const [composeState, setComposeState] = useState<ComposePrefill | null>(null)
  const [appliedDefaultView, setAppliedDefaultView] = useState(false)

  const data = useEmailData(ctx, {
    folder,
    accountId: focusedAccountId,
    query: searchQuery
  })

  useEffect(() => {
    if (!appliedDefaultView && !data.loading) {
      setFolder(data.uiSettings.defaultView)
      setAppliedDefaultView(true)
    }
  }, [appliedDefaultView, data.loading, data.uiSettings.defaultView])

  useEffect(() => {
    if (
      focusedAccountId &&
      data.accounts.length > 0 &&
      !data.accounts.some((acc) => acc.id === focusedAccountId)
    ) {
      setFocusedAccountId(null)
    }
  }, [focusedAccountId, data.accounts])

  const visibleAccountIds = useMemo(
    () => new Set(data.accounts.filter((a) => a.visible !== false).map((a) => a.id)),
    [data.accounts]
  )

  const activeAccount = useMemo(
    () => (focusedAccountId ? data.accounts.find((a) => a.id === focusedAccountId) ?? null : null),
    [focusedAccountId, data.accounts]
  )

  const visibleThreads = useMemo(() => {
    if (focusedAccountId) return data.threads
    if (data.accounts.length === 0) return data.threads
    return data.threads.filter((thr) => visibleAccountIds.has(thr.accountId))
  }, [data.threads, data.accounts.length, focusedAccountId, visibleAccountIds])

  const visibleDrafts = useMemo(() => {
    if (focusedAccountId) return data.drafts
    if (data.accounts.length === 0) return data.drafts
    return data.drafts.filter((draft) => visibleAccountIds.has(draft.accountId))
  }, [data.drafts, data.accounts.length, focusedAccountId, visibleAccountIds])

  const totalUnreadCount = useMemo(
    () =>
      data.accounts
        .filter((acc) => acc.visible !== false)
        .reduce((sum, acc) => sum + (acc.unreadCount ?? 0), 0),
    [data.accounts]
  )

  const headerUnreadCount = activeAccount ? activeAccount.unreadCount : totalUnreadCount

  const selectedThread = useMemo(() => {
    if (!selectedThreadKey) return null
    return (
      visibleThreads.find((thr) => threadSelectionKey(thr) === selectedThreadKey) ??
      data.threads.find((thr) => threadSelectionKey(thr) === selectedThreadKey) ??
      (selectedThreadFallback && threadSelectionKey(selectedThreadFallback) === selectedThreadKey
        ? selectedThreadFallback
        : null)
    )
  }, [selectedThreadKey, visibleThreads, data.threads, selectedThreadFallback])

  const selectedDraft = useMemo(() => {
    if (!selectedDraftId) return null
    return data.drafts.find((d) => d.id === selectedDraftId) ?? null
  }, [selectedDraftId, data.drafts])

  const dataVersionRef = useRef(data.dataVersion)
  dataVersionRef.current = data.dataVersion
  const folderRef = useRef(folder)
  folderRef.current = folder

  const loadThread = useCallback(
    async (
      threadId: string,
      accountId?: string,
      options?: {
        preserveExisting?: boolean
        onResolved?: (msgs: EmailMessageDetail[]) => void
      }
    ): Promise<EmailMessageDetail[]> => {
      const seq = ++threadFetchSeqRef.current
      const startDataVersion = dataVersionRef.current
      const targetKey = accountId ? `${accountId}::${threadId}` : threadId
      const shouldPreserve =
        options?.preserveExisting === true && loadedThreadKeyRef.current === targetKey

      if (!shouldPreserve) {
        loadedThreadKeyRef.current = null
        setThreadMessages([])
      }

      setThreadLoading(true)
      try {
        const msgs = await data.fetchThread(threadId, accountId)
        if (seq === threadFetchSeqRef.current) {
          const resolvedKey =
            msgs.length > 0 ? `${msgs[0].accountId}::${msgs[0].threadId}` : targetKey
          loadedThreadKeyRef.current = resolvedKey
          loadedDataVersionRef.current = startDataVersion
          setThreadMessages(msgs)
          options?.onResolved?.(msgs)
        }
        return msgs
      } catch (err: unknown) {
        if (seq === threadFetchSeqRef.current) {
          if (!shouldPreserve) {
            loadedThreadKeyRef.current = null
            setThreadMessages([])
          }
          data.reportError(err)
        }
        return []
      } finally {
        if (seq === threadFetchSeqRef.current) {
          setThreadLoading(false)
        }
      }
    },
    [data.fetchThread, data.reportError]
  )

  // Keep open thread messages fresh whenever Pi tools or sync emit email.changed.
  useEffect(() => {
    if (!selectedThread) return
    const key = threadSelectionKey(selectedThread)
    if (loadedThreadKeyRef.current === key && loadedDataVersionRef.current === data.dataVersion) {
      return
    }
    void loadThread(selectedThread.threadId, selectedThread.accountId, {
      preserveExisting: loadedThreadKeyRef.current === key
    })
  }, [selectedThread?.accountId, selectedThread?.threadId, data.dataVersion, loadThread])

  const selectThread = useCallback(
    (thread: EmailThreadSummary): void => {
      const key = threadSelectionKey(thread)
      if (loadedThreadKeyRef.current !== key) {
        threadFetchSeqRef.current += 1
        loadedThreadKeyRef.current = null
        setThreadMessages([])
        setThreadLoading(true)
      }
      setSelectedThreadKey(key)
      setSelectedThreadFallback(thread)
      setSelectedDraftId(null)
      if (data.uiSettings.markReadOnOpen && thread.unreadCount > 0) {
        void data.markRead({ threadId: thread.threadId, accountId: thread.accountId }, true).catch(
          (err: unknown) => data.reportError(err)
        )
      }
    },
    [data.uiSettings.markReadOnOpen, data.markRead, data.reportError]
  )

  const openReply = useCallback((message: EmailMessageDetail): void => {
    setComposeState({
      isReply: true,
      accountId: message.accountId,
      to: [message.from],
      subject: formatReplySubject(message.subject),
      body: '',
      replyToMessageId: message.id,
      threadId: message.threadId,
      ...(message.remoteThreadId ? { remoteThreadId: message.remoteThreadId } : {})
    })
  }, [])

  const handleToggleThreadStar = useCallback(
    (thread: EmailThreadSummary): void => {
      const targetMsgId = thread.messageIds[thread.messageIds.length - 1]
      if (!targetMsgId) return
      void data.toggleStar(targetMsgId, !thread.isStarred).catch((err: unknown) => {
        data.reportError(err)
      })
    },
    [data.toggleStar, data.reportError]
  )

  const handleToggleMessageStar = useCallback(
    (message: EmailMessageDetail): void => {
      void data.toggleStar(message.id, !message.isStarred).catch((err: unknown) => {
        data.reportError(err)
      })
    },
    [data.toggleStar, data.reportError]
  )

  const handleToggleRead = useCallback(
    (thread: EmailThreadSummary): void => {
      const markAsRead = thread.unreadCount > 0
      void data
        .markRead({ threadId: thread.threadId, accountId: thread.accountId }, markAsRead)
        .catch((err: unknown) => data.reportError(err))
    },
    [data.markRead, data.reportError]
  )

  const runMoveFolder = useCallback(
    (
      thread: EmailThreadSummary,
      targetFolder: EmailFolder,
      action: () => Promise<void>
    ): void => {
      const key = threadSelectionKey(thread)
      const previousFolder = thread.folder
      pendingMovedOutRef.current.set(key, targetFolder)
      setSelectedThreadFallback((prev) =>
        prev && threadSelectionKey(prev) === key ? { ...prev, folder: targetFolder } : prev
      )
      void action().catch((err: unknown) => {
        if (pendingMovedOutRef.current.get(key) === targetFolder) {
          pendingMovedOutRef.current.delete(key)
        }
        setSelectedThreadFallback((prev) =>
          prev && threadSelectionKey(prev) === key ? { ...prev, folder: previousFolder } : prev
        )
        data.reportError(err)
      })
    },
    [data.reportError]
  )

  // Clear or update selection once a moved thread leaves the active folder view.
  useEffect(() => {
    if (!selectedThreadKey) return
    const targetFolder = pendingMovedOutRef.current.get(selectedThreadKey)
    if (!targetFolder) return

    const stillInList = data.threads.find((t) => threadSelectionKey(t) === selectedThreadKey)
    if (stillInList) {
      if (stillInList.folder === targetFolder) {
        pendingMovedOutRef.current.delete(selectedThreadKey)
        setSelectedThreadFallback(stillInList)
      }
      return
    }

    pendingMovedOutRef.current.delete(selectedThreadKey)
    threadFetchSeqRef.current += 1
    loadedThreadKeyRef.current = null
    setThreadMessages([])
    setThreadLoading(false)
    setSelectedThreadKey(null)
    setSelectedThreadFallback(null)
  }, [data.dataVersion, data.threads, selectedThreadKey])

  const handleArchive = useCallback(
    (thread: EmailThreadSummary): void => {
      runMoveFolder(thread, 'archive', () =>
        data.archive({ threadId: thread.threadId, accountId: thread.accountId })
      )
    },
    [data.archive, runMoveFolder]
  )

  const handleTrash = useCallback(
    (thread: EmailThreadSummary): void => {
      runMoveFolder(thread, 'trash', () =>
        data.trash({ threadId: thread.threadId, accountId: thread.accountId })
      )
    },
    [data.trash, runMoveFolder]
  )

  const handleMoveToInbox = useCallback(
    (thread: EmailThreadSummary): void => {
      runMoveFolder(thread, 'inbox', () =>
        data.moveFolder({ threadId: thread.threadId, accountId: thread.accountId }, 'inbox')
      )
    },
    [data.moveFolder, runMoveFolder]
  )

  const handleAskPiThread = useCallback(
    (thread: EmailThreadSummary, latestMessage: EmailMessageDetail | null): void => {
      const bodyPreview = latestMessage
        ? latestMessage.textBody || htmlToPlainText(latestMessage.htmlBody ?? '')
        : thread.snippet
      const sender = latestMessage
        ? formatEmailAddress(latestMessage.from)
        : thread.participants[0]?.email ?? 'unknown'
      const date = latestMessage?.date ?? thread.latestDate
      const contextLines = [
        `accountId: ${thread.accountId}`,
        `threadId: ${thread.threadId}`,
        latestMessage ? `messageId: ${latestMessage.id}` : null,
        `from: ${sender}`,
        `date: ${date}`,
        'tools: email_get_thread, email_create_draft, email_archive, email_mark_read'
      ]
        .filter(Boolean)
        .join('\n')

      ctx.chat.askAbout({
        text: makeSnippet(bodyPreview, 400),
        source: 'extension',
        meta: {
          label: `Email: ${thread.subject || '(No subject)'}`,
          context: contextLines
        }
      })
      ctx.chat.openChat()
    },
    [ctx.chat]
  )

  const handleAskPiDraft = useCallback(
    (draft: EmailDraft): void => {
      const contextLines = [
        `draftId: ${draft.id}`,
        `accountId: ${draft.accountId}`,
        draft.threadId ? `threadId: ${draft.threadId}` : null,
        'tools: email_update_draft, email_send, email_get_thread'
      ]
        .filter(Boolean)
        .join('\n')

      ctx.chat.askAbout({
        text: makeSnippet(draft.body || draft.subject || '(Empty draft)', 400),
        source: 'extension',
        meta: {
          label: `Draft: ${draft.subject || '(No subject)'}`,
          context: contextLines
        }
      })
      ctx.chat.openChat()
    },
    [ctx.chat]
  )

  const handleToggleAccountVisibility = useCallback(
    (account: EmailAccountView): void => {
      void data.updateAccount(account.id, { visible: account.visible === false }).catch(
        (err: unknown) => data.reportError(err)
      )
    },
    [data.updateAccount, data.reportError]
  )

  // Publish live active context for Pi awareness (`email_get_active_context`).
  useEffect(() => {
    const latestMsg = threadMessages.length > 0 ? threadMessages[threadMessages.length - 1] : null
    const activeAccountIds = focusedAccountId
      ? [focusedAccountId]
      : data.accounts.filter((a) => a.visible !== false).map((a) => a.id)

    data.setActiveContext({
      folder,
      selectedAccountIds: activeAccountIds,
      selectedThreadId: selectedThread?.threadId ?? null,
      selectedMessageId: latestMsg?.id ?? null,
      selectedDraftId: folder === 'drafts' ? selectedDraftId : null,
      ...(folder === 'drafts' && selectedDraft
        ? { activeSubject: selectedDraft.subject }
        : selectedThread
          ? {
              activeSubject: selectedThread.subject,
              activeSender: latestMsg?.from.email ?? selectedThread.participants[0]?.email
            }
          : {}),
      ...(searchQuery ? { searchQuery } : {})
    })
  }, [
    data.setActiveContext,
    data.accounts,
    folder,
    focusedAccountId,
    selectedThread,
    selectedDraft,
    selectedDraftId,
    threadMessages,
    searchQuery
  ])

  const threadsRef = useRef(visibleThreads)
  threadsRef.current = visibleThreads
  const draftsRef = useRef(visibleDrafts)
  draftsRef.current = visibleDrafts

  const applyNavigation = useCallback(
    (payload: EmailNavigationPayload | undefined) => {
      if (!payload || typeof payload !== 'object') return { ok: true }
      if (payload.accountId) {
        setFocusedAccountId(payload.accountId)
      }
      if (payload.folder) {
        setFolder(payload.folder)
        setAppliedDefaultView(true)
      }
      if (payload.searchQuery !== undefined) {
        setSearchQuery(payload.searchQuery)
        setSearchOpen(payload.searchQuery.length > 0)
      }
      if (payload.action === 'compose' || payload.prefill) {
        setComposeState({
          ...(payload.accountId ? { accountId: payload.accountId } : {}),
          ...(payload.prefill ?? {})
        })
        return { ok: true }
      }
      if (payload.action === 'open_draft' || payload.draftId) {
        threadFetchSeqRef.current += 1
        loadedThreadKeyRef.current = null
        setThreadMessages([])
        setFolder('drafts')
        setAppliedDefaultView(true)
        if (payload.draftId) {
          setSelectedDraftId(payload.draftId)
          setSelectedThreadKey(null)
          setSelectedThreadFallback(null)
        }
        return { ok: true }
      }
      if (payload.action === 'open_thread' || payload.threadId) {
        if (payload.threadId) {
          const match = threadsRef.current.find(
            (thr) =>
              thr.threadId === payload.threadId &&
              (!payload.accountId || thr.accountId === payload.accountId)
          )
          const nextFolder =
            payload.folder ??
            match?.folder ??
            (folderRef.current === 'drafts' ? 'inbox' : folderRef.current)
          setFolder(nextFolder)
          setAppliedDefaultView(true)

          const accountId = payload.accountId ?? match?.accountId ?? ''
          setSelectedThreadKey(accountId ? `${accountId}::${payload.threadId}` : payload.threadId)
          setSelectedThreadFallback(match ?? null)
          setSelectedDraftId(null)
          void loadThread(payload.threadId, accountId || undefined, {
            preserveExisting: false,
            onResolved: (msgs) => {
              if (msgs.length === 0) return
              const resolvedKey = `${msgs[0].accountId}::${msgs[0].threadId}`
              setSelectedThreadKey(resolvedKey)
              setSelectedThreadFallback((prev) =>
                prev && threadSelectionKey(prev) === resolvedKey
                  ? prev
                  : synthesizeThreadSummary(msgs)
              )
            }
          })
        }
        return { ok: true }
      }
      return { ok: true }
    },
    [loadThread]
  )

  // Handle `@piframe/navigation` commands (both wrapped `navigate` and direct action names).
  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: (payload: EmailNavigationPayload | undefined) => applyNavigation(payload),
      open_draft: (payload: EmailNavigationPayload | undefined) =>
        applyNavigation({ ...payload, action: 'open_draft' }),
      open_thread: (payload: EmailNavigationPayload | undefined) =>
        applyNavigation({ ...payload, action: 'open_thread' }),
      compose: (payload: EmailNavigationPayload | undefined) =>
        applyNavigation({ ...payload, action: 'compose' }),
      set_folder: (payload: EmailNavigationPayload | undefined) =>
        applyNavigation({ ...payload, action: 'set_folder' }),
      search: (payload: EmailNavigationPayload | undefined) =>
        applyNavigation({ ...payload, action: 'search' })
    }))
  }, [ctx.navigation, applyNavigation])

  // Keyboard shortcuts (strictly guarded against parked `[inert]` views, open dialogs, and inputs).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isParkedOrHidden(rootRef.current)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return
      if (composeState) return
      if (
        document.body.querySelector('[role="dialog"], [role="alertdialog"]') ||
        (event.target instanceof Element &&
          event.target.closest('[role="dialog"], [role="alertdialog"]'))
      ) {
        return
      }

      const key = event.key
      if (key === 'c' || key === 'C') {
        event.preventDefault()
        setComposeState({})
      } else if (key === '/') {
        event.preventDefault()
        setSearchOpen(true)
        requestAnimationFrame(() => {
          searchInputRef.current?.focus()
        })
      } else if (key === 'j' || key === 'J' || key === 'k' || key === 'K') {
        const delta = key === 'j' || key === 'J' ? 1 : -1
        if (folder === 'drafts') {
          const list = draftsRef.current
          if (list.length === 0) return
          event.preventDefault()
          const idx = list.findIndex((d) => d.id === selectedDraftId)
          const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta))
          setSelectedDraftId(list[nextIdx].id)
        } else {
          const list = threadsRef.current
          if (list.length === 0) return
          event.preventDefault()
          const idx = list.findIndex((t) => threadSelectionKey(t) === selectedThreadKey)
          const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta))
          selectThread(list[nextIdx])
        }
      } else if (key === 'r' || key === 'R') {
        const latest = threadMessages[threadMessages.length - 1]
        if (latest && folder !== 'drafts') {
          event.preventDefault()
          openReply(latest)
        }
      } else if (key === 'e' || key === 'E') {
        if (selectedThread && folder !== 'drafts') {
          event.preventDefault()
          handleArchive(selectedThread)
        }
      } else if (key === 's' || key === 'S') {
        if (selectedThread && folder !== 'drafts') {
          event.preventDefault()
          handleToggleThreadStar(selectedThread)
        }
      } else if (key === 'u' || key === 'U') {
        if (selectedThread && folder !== 'drafts') {
          event.preventDefault()
          handleToggleRead(selectedThread)
        }
      } else if (key === '#') {
        if (selectedThread && folder !== 'drafts') {
          event.preventDefault()
          handleTrash(selectedThread)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    composeState,
    folder,
    selectedDraftId,
    selectedThreadKey,
    selectedThread,
    threadMessages,
    selectThread,
    openReply,
    handleArchive,
    handleToggleThreadStar,
    handleToggleRead,
    handleTrash
  ])

  const defaultAccountId =
    focusedAccountId ??
    data.accounts.find((acc) => acc.isDefault)?.id ??
    data.accounts[0]?.id ??
    'default'

  const readingAccount = selectedThread
    ? data.accounts.find((acc) => acc.id === selectedThread.accountId) ?? null
    : null

  return (
    <div ref={rootRef} className="mail-root">
      <EmailHeader
        folder={folder}
        activeAccount={activeAccount}
        unreadCount={headerUnreadCount}
        sidebarOpen={sidebarOpen}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchInputRef={searchInputRef}
        accounts={data.accounts}
        syncStatus={data.syncStatus}
        syncingNow={data.syncingNow}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onFolderChange={(nextFolder) => {
          setFolder(nextFolder)
          setAppliedDefaultView(true)
        }}
        onToggleSearch={() => {
          setSearchOpen((open) => {
            const next = !open
            if (next) {
              requestAnimationFrame(() => searchInputRef.current?.focus())
            }
            return next
          })
        }}
        onSearchChange={setSearchQuery}
        onCompose={() => setComposeState({})}
        onSyncNow={() => {
          void data.syncNow(focusedAccountId ?? undefined)
        }}
        onOpenExternal={ctx.onOpenExternal}
        onOpenSettings={ctx.onOpenSettings}
      />

      {data.error && (
        <div className="mail-banner-strip">
          <Banner tone="err" onDismiss={data.clearError}>
            {data.error}
          </Banner>
        </div>
      )}

      <div className="mail-body">
        {sidebarOpen && (
          <EmailSidebar
            folder={folder}
            accounts={data.accounts}
            focusedAccountId={focusedAccountId}
            folderCounts={data.folderCounts}
            totalUnreadCount={totalUnreadCount}
            onSelectAllInboxes={() => {
              setFocusedAccountId(null)
              setFolder('inbox')
              setAppliedDefaultView(true)
            }}
            onSelectAccount={(accId) => {
              setFocusedAccountId((prev) => (prev === accId ? null : accId))
            }}
            onToggleAccountVisibility={handleToggleAccountVisibility}
            onUpdateAccount={data.updateAccount}
            onSelectFolder={(nextFolder) => {
              setFolder(nextFolder)
              setAppliedDefaultView(true)
            }}
            onOpenSettings={ctx.onOpenSettings}
            onError={data.reportError}
          />
        )}

        <main
          className={`mail-split${
            data.uiSettings.readingPaneLayout === 'bottom' ? ' mail-split--bottom' : ''
          }`}
        >
          {data.loading ? (
            <section className="mail-pane mail-reading-pane">
              <LoadingState label="Loading email…" />
            </section>
          ) : (
            <>
              <ThreadList
                folder={folder}
                density={data.uiSettings.density}
                threads={visibleThreads}
                drafts={visibleDrafts}
                accounts={data.accounts}
                selectedThreadKey={selectedThreadKey}
                selectedDraftId={selectedDraftId}
                searchQuery={searchQuery}
                searchingRemote={data.searchingRemote}
                onSelectThread={selectThread}
                onSelectDraft={(draft) => {
                  threadFetchSeqRef.current += 1
                  loadedThreadKeyRef.current = null
                  setThreadMessages([])
                  setSelectedDraftId(draft.id)
                  setSelectedThreadKey(null)
                  setSelectedThreadFallback(null)
                }}
                onToggleThreadStar={handleToggleThreadStar}
                onSearchRemote={() => {
                  void data.searchRemote(searchQuery, focusedAccountId ?? undefined)
                }}
                onCompose={() => setComposeState({})}
              />

              {folder === 'drafts' ? (
                <DraftView
                  draft={selectedDraft}
                  accounts={data.accounts}
                  onSaveDraft={data.updateDraft}
                  onSendDraft={data.sendDraft}
                  onDeleteDraft={async (draftId) => {
                    await data.deleteDraft(draftId)
                    setSelectedDraftId((prev) => (prev === draftId ? null : prev))
                  }}
                  onAskPi={handleAskPiDraft}
                />
              ) : (
                <ReadingPane
                  thread={selectedThread}
                  messages={threadMessages}
                  account={readingAccount}
                  loading={threadLoading}
                  blockRemoteImages={data.uiSettings.blockRemoteImages}
                  onReply={openReply}
                  onToggleStar={handleToggleMessageStar}
                  onToggleRead={handleToggleRead}
                  onArchive={handleArchive}
                  onTrash={handleTrash}
                  onMoveToInbox={handleMoveToInbox}
                  onAskPi={handleAskPiThread}
                  onOpenExternal={ctx.onOpenExternal}
                />
              )}
            </>
          )}
        </main>
      </div>

      {composeState && (
        <ComposeDialog
          accounts={data.accounts}
          defaultAccountId={defaultAccountId}
          defaultSignature={data.uiSettings.defaultSignature}
          prefill={composeState}
          onCreateDraft={data.createDraft}
          onUpdateDraft={data.updateDraft}
          onSendDraft={data.sendDraft}
          onClose={() => setComposeState(null)}
        />
      )}
    </div>
  )
}

export function mount(container: HTMLElement, ctx: WorkspaceExtensionContext): () => void {
  const removeStyles = emailStyles.acquire()
  const root = createRoot(container)
  root.render(<EmailApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}

export default mount
