/**
 * Live email data hook for the workspace UI.
 *
 * Out-of-order RPC invariant:
 * - `snapshotSeqRef` tracks ONLY `email.getSnapshot` calls.
 * - Parallel `email.syncStatus` events update `syncStatus` independently via
 *   `syncStatusEventVersionRef` and NEVER bump `snapshotSeqRef` or drop an
 *   in-flight snapshot.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  EXTENSION_ID,
  type CreateDraftInput,
  type EmailAccountView,
  type EmailActiveContext,
  type EmailDraft,
  type EmailFolder,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailSnapshot,
  type EmailSyncSettings,
  type EmailSyncStatusSnapshot,
  type EmailThreadSummary,
  type EmailUiSettings,
  type EmailViewFilter,
  type UpdateDraftInput,
  type WorkspaceExtensionContext
} from '../../shared/types'

export const DEFAULT_UI_SETTINGS: EmailUiSettings = {
  defaultView: 'inbox',
  density: 'comfortable',
  readingPaneLayout: 'right',
  blockRemoteImages: true,
  markReadOnOpen: true,
  defaultSignature: ''
}

export const DEFAULT_SYNC_SETTINGS: EmailSyncSettings = {
  enabled: false,
  accounts: [],
  pollIntervalSeconds: 120,
  autoPushOnChange: true,
  lookbackDays: 30,
  maxMessagesPerAccount: 100
}

export const DEFAULT_SYNC_STATUS: EmailSyncStatusSnapshot = {
  state: 'disabled',
  enabled: false,
  lastSyncedAt: null,
  lastError: null,
  pendingOutboxCount: 0,
  accounts: {}
}

export const EMPTY_FOLDER_COUNTS: Record<EmailViewFilter, number> = {
  inbox: 0,
  unread: 0,
  starred: 0,
  sent: 0,
  drafts: 0,
  archive: 0,
  trash: 0
}

export interface UseEmailDataOptions {
  folder: EmailViewFilter
  accountId: string | null
  query: string
}

export interface UpdateAccountPatch {
  name?: string
  email?: string
  color?: string
  visible?: boolean
  isDefault?: boolean
  signature?: string
}

export interface MessageTargetParams {
  messageIds?: string[]
  messageId?: string
  threadId?: string
  accountId?: string
}

export interface UseEmailDataResult {
  accounts: EmailAccountView[]
  threads: EmailThreadSummary[]
  drafts: EmailDraft[]
  folderCounts: Record<EmailViewFilter, number>
  uiSettings: EmailUiSettings
  syncSettings: EmailSyncSettings
  syncStatus: EmailSyncStatusSnapshot
  loading: boolean
  syncingNow: boolean
  searchingRemote: boolean
  error: string | null
  dataVersion: number
  reportError: (err: unknown) => void
  clearError: () => void
  refresh: () => Promise<void>
  fetchThread: (threadId: string, accountId?: string) => Promise<EmailMessageDetail[]>
  syncNow: (accountId?: string) => Promise<void>
  searchRemote: (query: string, accountId?: string) => Promise<EmailMessageSummary[]>
  updateAccount: (id: string, patch: UpdateAccountPatch) => Promise<EmailAccountView>
  createDraft: (input: CreateDraftInput) => Promise<EmailDraft>
  updateDraft: (patch: UpdateDraftInput) => Promise<EmailDraft>
  deleteDraft: (id: string) => Promise<void>
  sendDraft: (id: string) => Promise<{ draft: EmailDraft; sentMessage: EmailMessageDetail }>
  markRead: (target: MessageTargetParams, isRead: boolean) => Promise<void>
  toggleStar: (messageId: string, isStarred: boolean) => Promise<EmailMessageSummary>
  archive: (target: MessageTargetParams) => Promise<void>
  trash: (target: MessageTargetParams) => Promise<void>
  moveFolder: (target: MessageTargetParams, folder: EmailFolder) => Promise<void>
  setActiveContext: (active: EmailActiveContext) => void
}

export function useEmailData(
  ctx: WorkspaceExtensionContext,
  options: UseEmailDataOptions
): UseEmailDataResult {
  const { folder, accountId, query } = options

  const [accounts, setAccounts] = useState<EmailAccountView[]>([])
  const [threads, setThreads] = useState<EmailThreadSummary[]>([])
  const [drafts, setDrafts] = useState<EmailDraft[]>([])
  const [folderCounts, setFolderCounts] =
    useState<Record<EmailViewFilter, number>>(EMPTY_FOLDER_COUNTS)
  const [uiSettings, setUiSettings] = useState<EmailUiSettings>(DEFAULT_UI_SETTINGS)
  const [syncSettings, setSyncSettings] = useState<EmailSyncSettings>(DEFAULT_SYNC_SETTINGS)
  const [syncStatus, setSyncStatus] = useState<EmailSyncStatusSnapshot>(DEFAULT_SYNC_STATUS)
  const [loading, setLoading] = useState(true)
  const [syncingNow, setSyncingNow] = useState(false)
  const [searchingRemote, setSearchingRemote] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dataVersion, setDataVersion] = useState(0)

  const mountedRef = useRef(true)
  const snapshotSeqRef = useRef(0)
  const syncStatusEventVersionRef = useRef(0)

  const paramsRef = useRef({ folder, accountId, query })
  paramsRef.current = { folder, accountId, query }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const fetchSnapshot = useCallback(async (): Promise<void> => {
    const seq = ++snapshotSeqRef.current
    const statusVersionAtStart = syncStatusEventVersionRef.current
    const { folder: reqFolder, accountId: reqAccountId, query: reqQuery } = paramsRef.current
    const rpcParams: Record<string, unknown> = { folder: reqFolder }
    if (reqAccountId) rpcParams.accountId = reqAccountId
    const trimmed = reqQuery.trim()
    if (trimmed.length > 0) rpcParams.query = trimmed

    try {
      const snap = await ctx.rpc.call<EmailSnapshot | null>('email.getSnapshot', rpcParams)
      if (!mountedRef.current || seq !== snapshotSeqRef.current || !snap) return
      setAccounts(snap.accounts ?? [])
      setThreads(snap.threads ?? [])
      setDrafts(snap.drafts ?? [])
      setFolderCounts(snap.folderCounts ?? EMPTY_FOLDER_COUNTS)
      if (snap.uiSettings) setUiSettings(snap.uiSettings)
      if (snap.syncSettings) setSyncSettings(snap.syncSettings)
      // Retain a fresher syncStatus event that arrived while email.getSnapshot was in flight.
      if (snap.syncStatus && syncStatusEventVersionRef.current === statusVersionAtStart) {
        setSyncStatus(snap.syncStatus)
      }
      setDataVersion((v) => v + 1)
      setError(null)
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== snapshotSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === snapshotSeqRef.current) {
        setLoading(false)
      }
    }
  }, [ctx.rpc])

  useEffect(() => {
    void fetchSnapshot()
  }, [fetchSnapshot, folder, accountId, query])

  useEffect(() => {
    const off = ctx.rpc.onEvent((evt) => {
      if (evt.extensionId && evt.extensionId !== EXTENSION_ID) return
      if (evt.event === EVENT_EMAIL_SYNC_STATUS) {
        if (evt.payload && typeof evt.payload === 'object') {
          syncStatusEventVersionRef.current += 1
          // Intentionally NEVER touches snapshotSeqRef.current so in-flight getSnapshot completes.
          setSyncStatus(evt.payload as EmailSyncStatusSnapshot)
        }
        return
      }
      if (evt.event === EVENT_EMAIL_CHANGED || evt.event === EVENT_EMAIL_DRAFT_CHANGED) {
        void fetchSnapshot()
      }
    })
    return () => {
      off()
    }
  }, [ctx.rpc, fetchSnapshot])

  const fetchThread = useCallback(
    async (threadId: string, reqAccountId?: string): Promise<EmailMessageDetail[]> => {
      const result = await ctx.rpc.call<EmailMessageDetail[] | null>('email.getThread', {
        threadId,
        ...(reqAccountId ? { accountId: reqAccountId } : {})
      })
      return Array.isArray(result) ? result : []
    },
    [ctx.rpc]
  )

  const syncNow = useCallback(
    async (reqAccountId?: string): Promise<void> => {
      setSyncingNow(true)
      setError(null)
      try {
        const status = await ctx.rpc.call<EmailSyncStatusSnapshot | null>(
          'email.syncNow',
          reqAccountId ? { accountId: reqAccountId } : {}
        )
        if (mountedRef.current && status) {
          syncStatusEventVersionRef.current += 1
          setSyncStatus(status)
        }
        await fetchSnapshot()
      } catch (err: unknown) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (mountedRef.current) {
          setSyncingNow(false)
        }
      }
    },
    [ctx.rpc, fetchSnapshot]
  )

  const searchRemote = useCallback(
    async (rawQuery: string, reqAccountId?: string): Promise<EmailMessageSummary[]> => {
      const trimmed = rawQuery.trim()
      if (!trimmed) return []
      setSearchingRemote(true)
      setError(null)
      try {
        const results = await ctx.rpc.call<EmailMessageSummary[] | null>('email.searchRemote', {
          query: trimmed,
          ...(reqAccountId ? { accountId: reqAccountId } : {})
        })
        await fetchSnapshot()
        return Array.isArray(results) ? results : []
      } catch (err: unknown) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err))
        }
        return []
      } finally {
        if (mountedRef.current) {
          setSearchingRemote(false)
        }
      }
    },
    [ctx.rpc, fetchSnapshot]
  )

  const updateAccount = useCallback(
    async (id: string, patch: UpdateAccountPatch): Promise<EmailAccountView> => {
      const updated = await ctx.rpc.call<EmailAccountView>('email.updateAccount', { id, ...patch })
      await fetchSnapshot()
      return updated
    },
    [ctx.rpc, fetchSnapshot]
  )

  const createDraft = useCallback(
    async (input: CreateDraftInput): Promise<EmailDraft> => {
      const created = await ctx.rpc.call<EmailDraft>('email.createDraft', input)
      await fetchSnapshot()
      return created
    },
    [ctx.rpc, fetchSnapshot]
  )

  const updateDraft = useCallback(
    async (patch: UpdateDraftInput): Promise<EmailDraft> => {
      const updated = await ctx.rpc.call<EmailDraft>('email.updateDraft', patch)
      await fetchSnapshot()
      return updated
    },
    [ctx.rpc, fetchSnapshot]
  )

  const deleteDraft = useCallback(
    async (id: string): Promise<void> => {
      await ctx.rpc.call('email.deleteDraft', { id })
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const sendDraft = useCallback(
    async (id: string): Promise<{ draft: EmailDraft; sentMessage: EmailMessageDetail }> => {
      const result = await ctx.rpc.call<{ draft: EmailDraft; sentMessage: EmailMessageDetail }>(
        'email.sendDraft',
        { id }
      )
      await fetchSnapshot()
      return result
    },
    [ctx.rpc, fetchSnapshot]
  )

  const markRead = useCallback(
    async (target: MessageTargetParams, isRead: boolean): Promise<void> => {
      await ctx.rpc.call('email.markRead', { ...target, isRead })
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const toggleStar = useCallback(
    async (messageId: string, isStarred: boolean): Promise<EmailMessageSummary> => {
      const updated = await ctx.rpc.call<EmailMessageSummary>('email.toggleStar', {
        messageId,
        isStarred
      })
      await fetchSnapshot()
      return updated
    },
    [ctx.rpc, fetchSnapshot]
  )

  const archive = useCallback(
    async (target: MessageTargetParams): Promise<void> => {
      await ctx.rpc.call('email.archive', target)
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const trash = useCallback(
    async (target: MessageTargetParams): Promise<void> => {
      await ctx.rpc.call('email.trash', target)
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const moveFolder = useCallback(
    async (target: MessageTargetParams, targetFolder: EmailFolder): Promise<void> => {
      await ctx.rpc.call('email.moveFolder', { ...target, folder: targetFolder })
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const setActiveContext = useCallback(
    (active: EmailActiveContext): void => {
      void ctx.rpc.call('email.setActiveContext', active).catch(() => {
        // Non-fatal awareness update.
      })
    },
    [ctx.rpc]
  )

  return {
    accounts,
    threads,
    drafts,
    folderCounts,
    uiSettings,
    syncSettings,
    syncStatus,
    loading,
    syncingNow,
    searchingRemote,
    error,
    dataVersion,
    reportError: useCallback((err: unknown) => {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }, []),
    clearError: useCallback(() => setError(null), []),
    refresh: fetchSnapshot,
    fetchThread,
    syncNow,
    searchRemote,
    updateAccount,
    createDraft,
    updateDraft,
    deleteDraft,
    sendDraft,
    markRead,
    toggleStar,
    archive,
    trash,
    moveFolder,
    setActiveContext
  }
}
