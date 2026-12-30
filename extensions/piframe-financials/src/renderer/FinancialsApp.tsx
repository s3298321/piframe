/**
 * Root Financials glass-shell workspace component:
 * - Transparent 40px header with left PillBar (5 views + review count) & right PillBar (Refresh Quotes, Rules, + Import)
 * - Parked tab panels preserving scroll and filter state across tab switches
 * - Sequence-guarded async snapshot reloads preventing out-of-order overwrites
 * - Escape key sheet close guarded against parked `[inert]` containers
 * - `@piframe/navigation` integration for `financials_navigate`
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Banner, Button, LoadingState, PillBar, StateCard } from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import {
  FINANCIALS_TABS,
  type FinancialsNavigationPayload,
  type FinancialsSheetKind,
  type FinancialsSnapshot,
  type FinancialsTab,
  type WorkspaceExtensionContext
} from '../shared/types'
import { captureElementOrigin, type PopupOrigin } from './popup-motion'
import { createFinancialsRpcClient } from './rpc-client'
import { OverviewView } from './components/OverviewView'
import { SpendingView, type SpendingSubview } from './components/SpendingView'

const VALID_TABS = new Set<string>(FINANCIALS_TABS)

export interface FinancialsAppProps {
  ctx: WorkspaceExtensionContext
}

export function FinancialsApp({ ctx }: FinancialsAppProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const reloadSeqRef = useRef(0)

  const rpcClient = useMemo(() => createFinancialsRpcClient(ctx.rpc), [ctx.rpc])

  const [tab, setTab] = useState<FinancialsTab>('overview')
  const [spendingSubview, setSpendingSubview] = useState<SpendingSubview>('analysis')
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null)
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null)
  const [openSheet, setOpenSheet] = useState<FinancialsSheetKind>(null)
  const [sheetOrigin, setSheetOrigin] = useState<PopupOrigin | null>(null)

  const [snapshot, setSnapshot] = useState<FinancialsSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshingPrices, setRefreshingPrices] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reloadSnapshot = useCallback(async (): Promise<void> => {
    const seq = ++reloadSeqRef.current
    try {
      const next = await rpcClient.getSnapshot()
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setSnapshot(next)
      setError(null)
      setLoading(false)
    } catch (err) {
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
      setLoading(false)
    }
  }, [rpcClient])

  useEffect(() => {
    void reloadSnapshot()
  }, [reloadSnapshot])

  useEffect(() => {
    return rpcClient.onChanged(() => {
      if (!mountedRef.current) return
      void reloadSnapshot()
    })
  }, [rpcClient, reloadSnapshot])

  // Sync live UI context back to Main bridge for financials_get_active_context
  useEffect(() => {
    const subview = tab === 'spending' ? spendingSubview : null
    void rpcClient
      .setActiveContext({
        tab,
        subview,
        selectedMonth,
        selectedTransactionId: selectedTxId,
        openSheet
      })
      .catch(() => {})
  }, [rpcClient, tab, spendingSubview, selectedMonth, selectedTxId, openSheet])

  // Handle Pi financials_navigate tool calls
  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: (payload?: FinancialsNavigationPayload) => {
        if (payload?.tab !== undefined && !VALID_TABS.has(payload.tab)) {
          return { ok: false, error: `Invalid tab "${String(payload.tab)}".` }
        }
        if (payload?.tab) setTab(payload.tab)
        if (
          payload?.tab === 'spending' &&
          (payload.subview === 'analysis' ||
            payload.subview === 'score' ||
            payload.subview === 'recurring' ||
            payload.subview === 'refunds')
        ) {
          setSpendingSubview(payload.subview)
        }
        if (payload?.month !== undefined) setSelectedMonth(payload.month)
        if (payload?.transactionId !== undefined) setSelectedTxId(payload.transactionId)
        if (payload?.sheet !== undefined) setOpenSheet(payload.sheet)
        return { ok: true }
      }
    }))
  }, [ctx.navigation])

  // Global Escape closes active sheet ONLY when workspace is not parked ([inert])
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !openSheet) return
      if (rootRef.current?.closest('[inert]')) return
      e.preventDefault()
      setOpenSheet(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openSheet])

  const openSheetFromEl = (kind: FinancialsSheetKind, el: HTMLElement | null): void => {
    setSheetOrigin(captureElementOrigin(el))
    setOpenSheet(kind)
  }

  const handleRefreshPrices = async (): Promise<void> => {
    setRefreshingPrices(true)
    try {
      const res = await rpcClient.refreshPrices({ mode: 'close' })
      if (!mountedRef.current) return
      reloadSeqRef.current += 1
      setSnapshot(res.snapshot)
      setError(null)
    } catch (err) {
      if (!mountedRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setRefreshingPrices(false)
    }
  }

  const handleUpdateReportWindow = async (reportStart: string, reportEnd: string): Promise<void> => {
    const next = await rpcClient.updateSettings({ reportStart, reportEnd })
    if (!mountedRef.current) return
    reloadSeqRef.current += 1
    setSnapshot(next)
  }

  const handleSaveScoreNote = async (month: string, recommendation: string): Promise<void> => {
    const next = await rpcClient.setSpendingScoreNote(month, recommendation)
    if (!mountedRef.current) return
    reloadSeqRef.current += 1
    setSnapshot(next)
  }

  const handleLinkRefundManual = async (creditId: string, purchaseId: string): Promise<void> => {
    if (!snapshot) return
    const nextLinks = { ...snapshot.settings.manualRefundLinks }
    if (purchaseId) nextLinks[creditId] = purchaseId
    else delete nextLinks[creditId]
    const next = await rpcClient.updateSettings({ manualRefundLinks: nextLinks })
    if (!mountedRef.current) return
    reloadSeqRef.current += 1
    setSnapshot(next)
  }

  const reviewCount = snapshot?.reviewQueue.length ?? 0

  return (
    <div ref={rootRef} className="financials-root">
      <header className="fin-header">
        <div className="fin-header-left">
          <PillBar>
            {(
              [
                ['overview', 'Overview'],
                ['spending', 'Spending'],
                ['net-worth', 'Net Worth'],
                ['portfolio', 'Portfolio'],
                ['ledger', 'Ledger']
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                variant="ghost"
                size="sm"
                className={`fin-nav-btn ${tab === id ? 'fin-nav-btn--active' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
                {id === 'ledger' && reviewCount > 0 ? (
                  <span className="fin-review-pill">{reviewCount}</span>
                ) : null}
              </Button>
            ))}
          </PillBar>
        </div>

        <div className="fin-header-right">
          <PillBar>
            <Button
              variant="ghost"
              size="sm"
              disabled={refreshingPrices || !snapshot?.initialized}
              onClick={() => void handleRefreshPrices()}
            >
              {refreshingPrices ? 'Refreshing…' : 'Refresh Quotes'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => openSheetFromEl('rules', e.currentTarget)}
            >
              Rules
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => openSheetFromEl('import', e.currentTarget)}
            >
              + Import
            </Button>
          </PillBar>
        </div>
      </header>

      {error ? (
        <div style={{ padding: '8px 20px 0' }}>
          <Banner tone="err">
            {error}
          </Banner>
        </div>
      ) : null}

      <main className="fin-stage">
        {loading ? (
          <div className="fin-empty-center">
            <LoadingState label="Loading Financials workspace…" />
          </div>
        ) : !snapshot || !snapshot.initialized ? (
          <div className="fin-empty-center">
            <StateCard
              title="No financial data in this vault yet"
              description="Import a bank CSV statement (Caisse d’épargne, Revolut, or any custom CSV) or migrate an existing finance-tracker folder. Everything is stored locally as plain files."
              actions={
                <div className="fin-inline-group">
                  <Button
                    variant="primary"
                    onClick={(e) => openSheetFromEl('import', e.currentTarget)}
                  >
                    Import Bank CSV / Migrate Folder
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={(e) => openSheetFromEl('rules', e.currentTarget)}
                  >
                    Configure Rules
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <>
            <section
              className={`fin-panel ${tab !== 'overview' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'overview'}
            >
              <OverviewView snapshot={snapshot} onUpdateReportWindow={handleUpdateReportWindow} />
            </section>

            <section
              className={`fin-panel ${tab !== 'spending' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'spending'}
            >
              <SpendingView
                snapshot={snapshot}
                subview={spendingSubview}
                onSubviewChange={setSpendingSubview}
                onSaveScoreNote={handleSaveScoreNote}
                onLinkRefundManual={handleLinkRefundManual}
              />
            </section>

            <section
              className={`fin-panel ${tab !== 'net-worth' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'net-worth'}
            >
              <div className="fin-card">
                <h3 className="fin-section-title">Net Worth</h3>
              </div>
            </section>

            <section
              className={`fin-panel ${tab !== 'portfolio' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'portfolio'}
            >
              <div className="fin-card">
                <h3 className="fin-section-title">Portfolio</h3>
              </div>
            </section>

            <section
              className={`fin-panel ${tab !== 'ledger' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'ledger'}
            >
              <div className="fin-card">
                <h3 className="fin-section-title">Ledger</h3>
              </div>
            </section>
          </>
        )}
      </main>

      {openSheet ? (
        <div
          className="fin-sheet-backdrop"
          data-sheet-origin={sheetOrigin ? 'captured' : 'default'}
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpenSheet(null)
          }}
        >
          <div className="fin-sheet-dialog" role="dialog" aria-label={openSheet === 'import' ? 'Import Data' : 'Rules & Configuration'}>
            <div className="fin-sheet-header">
              <h3 className="fin-section-title">
                {openSheet === 'import' ? 'Import & Migration' : 'Rules & Configuration'}
              </h3>
              <Button variant="ghost" size="sm" onClick={() => setOpenSheet(null)}>
                Close
              </Button>
            </div>
            <div className="fin-sheet-body" />
          </div>
        </div>
      ) : null}
    </div>
  )
}
