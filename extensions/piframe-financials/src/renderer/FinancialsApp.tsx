/**
 * Root Financials glass-shell workspace component wiring all 5 views
 * (Overview, Spending, Net Worth/Projection, Portfolio, Ledger) and
 * origin-animated Import & Rules sheets.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Banner, Button, LoadingState, PillBar, StateCard } from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import {
  FINANCIALS_TABS,
  type CashSnapshot,
  type FinancialsNavigationPayload,
  type FinancialsSettings,
  type FinancialsSheetKind,
  type FinancialsSnapshot,
  type FinancialsTab,
  type HoldingSnapshot,
  type ManualTransactionInput,
  type NetWorthState,
  type PriceSourcesConfig,
  type ProjectionState,
  type SetOverrideInput,
  type WorkspaceExtensionContext
} from '../shared/types'
import { captureElementOrigin, type PopupOrigin } from './popup-motion'
import { createFinancialsRpcClient } from './rpc-client'
import { ImportSheet } from './components/ImportSheet'
import { LedgerView, type LedgerSubview } from './components/LedgerView'
import { NetWorthView, type NetWorthSubview } from './components/NetWorthView'
import { OverviewView } from './components/OverviewView'
import { PortfolioView } from './components/PortfolioView'
import { RulesSheet } from './components/RulesSheet'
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
  const [netWorthSubview, setNetWorthSubview] = useState<NetWorthSubview>('balance-sheet')
  const [ledgerSubview, setLedgerSubview] = useState<LedgerSubview>('transactions')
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

  const applySnapshot = useCallback((next: FinancialsSnapshot): void => {
    if (!mountedRef.current) return
    reloadSeqRef.current += 1
    setSnapshot(next)
    setError(null)
    setLoading(false)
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

  useEffect(() => {
    const subview =
      tab === 'spending'
        ? spendingSubview
        : tab === 'net-worth'
          ? netWorthSubview
          : tab === 'ledger'
            ? ledgerSubview
            : null
    void rpcClient
      .setActiveContext({
        tab,
        subview,
        selectedMonth,
        selectedTransactionId: selectedTxId,
        openSheet
      })
      .catch(() => {})
  }, [rpcClient, tab, spendingSubview, netWorthSubview, ledgerSubview, selectedMonth, selectedTxId, openSheet])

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
        if (
          payload?.tab === 'net-worth' &&
          (payload.subview === 'balance-sheet' || payload.subview === 'projection')
        ) {
          setNetWorthSubview(payload.subview)
        }
        if (
          payload?.tab === 'ledger' &&
          (payload.subview === 'transactions' ||
            payload.subview === 'review' ||
            payload.subview === 'transfers')
        ) {
          setLedgerSubview(payload.subview)
        }
        if (payload?.month !== undefined) setSelectedMonth(payload.month)
        if (payload?.transactionId !== undefined) setSelectedTxId(payload.transactionId)
        if (payload?.sheet !== undefined) setOpenSheet(payload.sheet)
        return { ok: true }
      }
    }))
  }, [ctx.navigation])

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

  const handleRefreshPrices = async (mode: 'close' | 'latest' = 'close'): Promise<void> => {
    setRefreshingPrices(true)
    try {
      const res = await rpcClient.refreshPrices({ mode })
      applySnapshot(res.snapshot)
    } catch (err) {
      if (!mountedRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setRefreshingPrices(false)
    }
  }

  const handleUpdateSettings = async (patch: Partial<FinancialsSettings>): Promise<void> => {
    applySnapshot(await rpcClient.updateSettings(patch))
  }

  const handleSavePriceSources = async (next: PriceSourcesConfig): Promise<void> => {
    applySnapshot(await rpcClient.updatePriceSources(next))
  }

  const handleSaveScoreNote = async (month: string, recommendation: string): Promise<void> => {
    applySnapshot(await rpcClient.setSpendingScoreNote(month, recommendation))
  }

  const handleLinkRefundManual = async (creditId: string, purchaseId: string): Promise<void> => {
    if (!snapshot) return
    const nextLinks = { ...snapshot.settings.manualRefundLinks }
    if (purchaseId) nextLinks[creditId] = purchaseId
    else delete nextLinks[creditId]
    applySnapshot(await rpcClient.updateSettings({ manualRefundLinks: nextLinks }))
  }

  const handleSaveNetWorth = async (next: NetWorthState): Promise<void> => {
    applySnapshot(await rpcClient.updateNetWorth(next))
  }

  const handleSaveProjection = async (next: ProjectionState): Promise<void> => {
    applySnapshot(await rpcClient.updateProjection(next))
  }

  const handleUpsertHolding = async (snap: HoldingSnapshot): Promise<void> => {
    applySnapshot(await rpcClient.upsertHoldingSnapshot(snap))
  }

  const handleUpsertCash = async (snap: CashSnapshot): Promise<void> => {
    applySnapshot(await rpcClient.upsertCashSnapshot(snap))
  }

  const handleSetOverride = async (input: SetOverrideInput): Promise<void> => {
    applySnapshot(await rpcClient.setTransactionOverride(input))
  }

  const handleDeleteOverride = async (transactionId: string): Promise<void> => {
    applySnapshot(await rpcClient.deleteTransactionOverride(transactionId))
  }

  const handleAddManual = async (input: ManualTransactionInput): Promise<void> => {
    const res = await rpcClient.addManualTransaction(input)
    applySnapshot(res.snapshot)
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
                  <span
                    className="fin-review-dot"
                    title={`${reviewCount} ${reviewCount === 1 ? 'entry needs' : 'entries need'} review`}
                    aria-label={`${reviewCount} ${reviewCount === 1 ? 'entry needs' : 'entries need'} review`}
                  />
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
              onClick={() => void handleRefreshPrices('close')}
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
          <Banner tone="err">{error}</Banner>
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
              inert={tab !== 'overview'}
            >
              <OverviewView
                snapshot={snapshot}
                onUpdateReportWindow={(reportStart, reportEnd) =>
                  handleUpdateSettings({ reportStart, reportEnd })
                }
              />
            </section>

            <section
              className={`fin-panel ${tab !== 'spending' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'spending'}
              inert={tab !== 'spending'}
            >
              <SpendingView
                snapshot={snapshot}
                rpcClient={rpcClient}
                subview={spendingSubview}
                onSubviewChange={setSpendingSubview}
                onSaveScoreNote={handleSaveScoreNote}
                onLinkRefundManual={handleLinkRefundManual}
              />
            </section>

            <section
              className={`fin-panel ${tab !== 'net-worth' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'net-worth'}
              inert={tab !== 'net-worth'}
            >
              <NetWorthView
                snapshot={snapshot}
                subview={netWorthSubview}
                onSubviewChange={setNetWorthSubview}
                onSaveNetWorth={handleSaveNetWorth}
                onSaveProjection={handleSaveProjection}
              />
            </section>

            <section
              className={`fin-panel ${tab !== 'portfolio' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'portfolio'}
              inert={tab !== 'portfolio'}
            >
              <PortfolioView
                snapshot={snapshot}
                refreshing={refreshingPrices}
                onRefreshPrices={handleRefreshPrices}
                onUpsertHoldingSnapshot={handleUpsertHolding}
                onUpsertCashSnapshot={handleUpsertCash}
              />
            </section>

            <section
              className={`fin-panel ${tab !== 'ledger' ? 'fin-panel--parked' : ''}`}
              aria-hidden={tab !== 'ledger'}
              inert={tab !== 'ledger'}
            >
              <LedgerView
                snapshot={snapshot}
                rpcClient={rpcClient}
                subview={ledgerSubview}
                onSubviewChange={setLedgerSubview}
                onSetOverride={handleSetOverride}
                onDeleteOverride={handleDeleteOverride}
                onAddManualTransaction={handleAddManual}
              />
            </section>
          </>
        )}
      </main>

      {openSheet === 'import' && snapshot ? (
        <ImportSheet
          snapshot={snapshot}
          rpcClient={rpcClient}
          origin={sheetOrigin}
          onImported={applySnapshot}
          onClose={() => setOpenSheet(null)}
        />
      ) : null}

      {openSheet === 'rules' && snapshot ? (
        <RulesSheet
          snapshot={snapshot}
          origin={sheetOrigin}
          onSaveSettings={handleUpdateSettings}
          onSavePriceSources={handleSavePriceSources}
          onClose={() => setOpenSheet(null)}
        />
      ) : null}
    </div>
  )
}
