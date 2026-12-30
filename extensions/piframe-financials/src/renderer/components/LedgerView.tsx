/**
 * Ledger view:
 * - Transactions (paginated/filtered with inline Flow, Category, Note editing + Add Manual)
 * - Review Queue (focused triage with one-click Resolve & Override)
 * - Transfers (matched cross-bank pairs with day gap & provisional tie indicators)
 */

import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { Badge, Button, Input, SearchInput, SegmentedControl, Select } from '@piframe/ui/react'
import { formatMinor } from '../../shared/money'
import {
  CANONICAL_FLOWS,
  type CashTransaction,
  type FinancialsFlow,
  type FinancialsSnapshot,
  type ManualTransactionInput,
  type SetOverrideInput,
  type TransactionQueryResult
} from '../../shared/types'
import type { FinancialsRpcClient } from '../rpc-client'

export type LedgerSubview = 'transactions' | 'review' | 'transfers'

function categoryOptionsFor(current: string, allCategories: string[]): string[] {
  if (!current || allCategories.includes(current)) return allCategories
  return [current, ...allCategories]
}

export interface LedgerViewProps {
  snapshot: FinancialsSnapshot
  rpcClient: FinancialsRpcClient
  subview: LedgerSubview
  onSubviewChange: (next: LedgerSubview) => void
  onSetOverride: (input: SetOverrideInput) => Promise<void>
  onDeleteOverride: (transactionId: string) => Promise<void>
  onAddManualTransaction: (input: ManualTransactionInput) => Promise<void>
}

export function LedgerView({
  snapshot,
  rpcClient,
  subview,
  onSubviewChange,
  onSetOverride,
  onDeleteOverride,
  onAddManualTransaction
}: LedgerViewProps): JSX.Element {
  const { reviewQueue, transfers, accounts, allCategories, baseCurrency } = snapshot
  const [search, setSearch] = useState('')
  const [accountFilter, setAccountFilter] = useState('all')
  const [flowFilter, setFlowFilter] = useState<FinancialsFlow | 'all'>('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [offset, setOffset] = useState(0)
  const [queryRes, setQueryRes] = useState<TransactionQueryResult>({
    total: 0,
    offset: 0,
    limit: 100,
    items: []
  })
  const [showAddManual, setShowAddManual] = useState(false)
  const [manualDraft, setManualDraft] = useState({
    date: new Date().toISOString().slice(0, 10),
    account: accounts[0] || 'Cash',
    description: '',
    amount: '',
    currency: baseCurrency,
    flow: 'Expense' as FinancialsFlow,
    category: 'Groceries',
    note: ''
  })
  const [reviewEdits, setReviewEdits] = useState<
    Record<string, { flow: FinancialsFlow; category: string; note: string }>
  >({})

  const listSeqRef = useRef(0)

  const loadTransactions = useCallback(async () => {
    const seq = ++listSeqRef.current
    try {
      const res = await rpcClient.listTransactions({
        search: search || undefined,
        account: accountFilter,
        flow: flowFilter,
        category: categoryFilter,
        offset,
        limit: 100
      })
      if (seq !== listSeqRef.current) return
      if (res && Array.isArray(res.items)) {
        setQueryRes(res)
      }
    } catch {
      // keep previous query result on transient error
    }
  }, [rpcClient, search, accountFilter, flowFilter, categoryFilter, offset])

  useEffect(() => {
    void loadTransactions()
  }, [loadTransactions, snapshot])

  const handleManualSubmit = async (): Promise<void> => {
    if (!manualDraft.description.trim() || manualDraft.amount === '') return
    const num = Number(manualDraft.amount)
    if (!Number.isFinite(num)) return
    await onAddManualTransaction({
      date: manualDraft.date,
      account: manualDraft.account.trim() || 'Manual',
      description: manualDraft.description.trim(),
      amountMinor: Math.round(num * 100),
      currency: manualDraft.currency.trim().toUpperCase() || baseCurrency,
      flow: manualDraft.flow,
      category: manualDraft.category.trim() || 'Uncategorized',
      note: manualDraft.note
    })
    setShowAddManual(false)
    setManualDraft({ ...manualDraft, description: '', amount: '', note: '' })
  }

  return (
    <>
      <div className="fin-toolbar-row">
        <SegmentedControl
          ariaLabel="Ledger subview"
          value={subview}
          onChange={(v) => onSubviewChange(v as LedgerSubview)}
          options={[
            { value: 'transactions', label: `Transactions (${snapshot.totalTransactionCount})` },
            { value: 'review', label: `Review Queue (${reviewQueue.length})` },
            { value: 'transfers', label: `Transfers (${transfers.length})` }
          ]}
        />
        {subview === 'transactions' ? (
          <Button variant="ghost" size="sm" onClick={() => setShowAddManual((v) => !v)}>
            {showAddManual ? 'Cancel' : 'Add'}
          </Button>
        ) : null}
      </div>

      {showAddManual && subview === 'transactions' ? (
        <div className="fin-card">
          <h3 className="fin-section-title">New Transaction</h3>
          <div className="fin-form-grid">
            <div className="fin-field">
              <label>Date</label>
              <Input
                controlSize="sm"
                value={manualDraft.date}
                onChange={(e) => setManualDraft({ ...manualDraft, date: e.target.value })}
              />
            </div>
            <div className="fin-field">
              <label>Account</label>
              <Input
                controlSize="sm"
                value={manualDraft.account}
                onChange={(e) => setManualDraft({ ...manualDraft, account: e.target.value })}
              />
            </div>
            <div className="fin-field">
              <label>Description</label>
              <Input
                controlSize="sm"
                value={manualDraft.description}
                onChange={(e) => setManualDraft({ ...manualDraft, description: e.target.value })}
              />
            </div>
            <div className="fin-field">
              <label>Amount (negative = outflow)</label>
              <Input
                controlSize="sm"
                type="number"
                value={manualDraft.amount}
                onChange={(e) => setManualDraft({ ...manualDraft, amount: e.target.value })}
              />
            </div>
            <div className="fin-field">
              <label>Flow</label>
              <Select
                controlSize="sm"
                value={manualDraft.flow}
                onChange={(e) =>
                  setManualDraft({ ...manualDraft, flow: e.target.value as FinancialsFlow })
                }
              >
                {CANONICAL_FLOWS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </div>
            <div className="fin-field">
              <label>Category</label>
              <Select
                controlSize="sm"
                aria-label="Manual transaction category"
                value={manualDraft.category}
                onChange={(e) => setManualDraft({ ...manualDraft, category: e.target.value })}
              >
                {categoryOptionsFor(manualDraft.category, allCategories).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="fin-inline-group">
            <Button variant="primary" size="sm" onClick={() => void handleManualSubmit()}>
              Add Transaction
            </Button>
          </div>
        </div>
      ) : null}

      {subview === 'transactions' ? (
        <div className="fin-card">
          <div className="fin-toolbar-row">
            <div className="fin-inline-group fin-filter-bar">
              <SearchInput
                controlSize="sm"
                placeholder="Search merchant, note, ID…"
                value={search}
                onValueChange={(v) => {
                  setSearch(v)
                  setOffset(0)
                }}
              />
              <Select
                controlSize="sm"
                autoWidth
                aria-label="Filter account"
                value={accountFilter}
                onChange={(e) => {
                  setAccountFilter(e.target.value)
                  setOffset(0)
                }}
              >
                <option value="all">All accounts</option>
                {accounts.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </Select>
              <Select
                controlSize="sm"
                autoWidth
                aria-label="Filter flow"
                value={flowFilter}
                onChange={(e) => {
                  setFlowFilter(e.target.value as FinancialsFlow | 'all')
                  setOffset(0)
                }}
              >
                <option value="all">All flows</option>
                {CANONICAL_FLOWS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
              <Select
                controlSize="sm"
                autoWidth
                aria-label="Filter category"
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value)
                  setOffset(0)
                }}
              >
                <option value="all">All categories</option>
                {allCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
            <div className="fin-inline-group">
              <span className="fin-subtitle">
                Showing {queryRes.items.length} of {queryRes.total}
              </span>
              {offset > 0 ? (
                <Button variant="ghost" size="sm" onClick={() => setOffset(Math.max(0, offset - 100))}>
                  Prev
                </Button>
              ) : null}
              {offset + queryRes.items.length < queryRes.total ? (
                <Button variant="ghost" size="sm" onClick={() => setOffset(offset + 100)}>
                  Next
                </Button>
              ) : null}
            </div>
          </div>

          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Account</th>
                  <th>Description</th>
                  <th className="fin-num">Amount ({baseCurrency})</th>
                  <th>Flow</th>
                  <th>Category</th>
                  <th>Override</th>
                </tr>
              </thead>
              <tbody>
                {queryRes.items.map((tx: CashTransaction) => (
                  <tr key={tx.transactionId}>
                    <td className="fin-mono">{tx.date}</td>
                    <td>{tx.account}</td>
                    <td>
                      <div>{tx.description}</div>
                      {tx.note ? <div className="fin-subtitle">{tx.note}</div> : null}
                    </td>
                    <td className={`fin-num ${tx.amountMinor < 0 ? '' : 'fin-tone-ok'}`}>
                      {tx.baseAmountMinor !== null
                        ? formatMinor(tx.baseAmountMinor, baseCurrency)
                        : `${formatMinor(tx.amountMinor, tx.currency)} (no ${baseCurrency})`}
                    </td>
                    <td>
                      <Select
                        controlSize="sm"
                        aria-label={`Flow for ${tx.transactionId}`}
                        value={tx.flow}
                        onChange={(e) =>
                          void onSetOverride({
                            transactionId: tx.transactionId,
                            flow: e.target.value as FinancialsFlow,
                            category: tx.category,
                            resolved: true
                          })
                        }
                      >
                        {CANONICAL_FLOWS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Select
                        controlSize="sm"
                        aria-label={`Category for ${tx.transactionId}`}
                        value={tx.category}
                        onChange={(e) =>
                          void onSetOverride({
                            transactionId: tx.transactionId,
                            flow: tx.flow,
                            category: e.target.value,
                            resolved: true
                          })
                        }
                      >
                        {categoryOptionsFor(tx.category, allCategories).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      {tx.overrideApplied ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void onDeleteOverride(tx.transactionId)}
                        >
                          Revert
                        </Button>
                      ) : (
                        <span className="fin-subtitle">Rule</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {subview === 'review' ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Review Queue</h3>
            <span className="fin-subtitle">
              Unclassified, uncategorized, or anomalous records awaiting confirmation
            </span>
          </div>
          {reviewQueue.length === 0 ? (
            <p className="fin-subtitle">Review queue is clear.</p>
          ) : (
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Description</th>
                    <th className="fin-num">Amount</th>
                    <th>Reason</th>
                    <th>Flow</th>
                    <th>Category</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewQueue.map((item) => {
                    const draft = reviewEdits[item.transactionId] ?? {
                      flow: item.flow,
                      category: item.category,
                      note: item.note
                    }
                    return (
                      <tr key={item.transactionId}>
                        <td className="fin-mono">{item.date}</td>
                        <td>{item.description}</td>
                        <td className="fin-num">
                          {formatMinor(item.baseAmountMinor ?? item.amountMinor, baseCurrency)}
                        </td>
                        <td>
                          <Badge tone="warn">{item.reason}</Badge>
                        </td>
                        <td>
                          <Select
                            controlSize="sm"
                            value={draft.flow}
                            onChange={(e) =>
                              setReviewEdits((prev) => ({
                                ...prev,
                                [item.transactionId]: {
                                  ...draft,
                                  flow: e.target.value as FinancialsFlow
                                }
                              }))
                            }
                          >
                            {CANONICAL_FLOWS.map((f) => (
                              <option key={f} value={f}>
                                {f}
                              </option>
                            ))}
                          </Select>
                        </td>
                        <td>
                          <Select
                            controlSize="sm"
                            aria-label={`Review category for ${item.transactionId}`}
                            value={draft.category}
                            onChange={(e) =>
                              setReviewEdits((prev) => ({
                                ...prev,
                                [item.transactionId]: { ...draft, category: e.target.value }
                              }))
                            }
                          >
                            {categoryOptionsFor(draft.category, allCategories).map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </Select>
                        </td>
                        <td>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() =>
                              void onSetOverride({
                                transactionId: item.transactionId,
                                flow: draft.flow,
                                category: draft.category,
                                note: draft.note,
                                resolved: true
                              })
                            }
                          >
                            Resolve
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {subview === 'transfers' ? (
        <div className="fin-card">
          <div className="fin-card-header">
            <h3 className="fin-section-title">Matched Cross-Account Transfers</h3>
            <span className="fin-subtitle">
              Both legs preserved for audit and excluded from income and spending
            </span>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Out Date</th>
                  <th>From → To</th>
                  <th className="fin-num">Amount</th>
                  <th className="fin-num">Gap (d)</th>
                  <th>Method / Note</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((tr) => (
                  <tr key={tr.transferGroup}>
                    <td className="fin-mono">{tr.outDate}</td>
                    <td>
                      {tr.outAccount} → {tr.inAccount}
                    </td>
                    <td className="fin-num">{formatMinor(tr.inAmountMinor, tr.currency)}</td>
                    <td className="fin-num">{tr.dayGap}</td>
                    <td>
                      {tr.note ? <Badge tone="warn">{tr.note}</Badge> : <Badge tone="ok">{tr.method}</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  )
}
