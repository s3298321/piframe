/**
 * Net Worth view: Partial Balance Sheet + toggle to 12-Month Projection.
 * Supports pre-closing escrow vs. post-closing deed equity, mortgage payment ledger,
 * additional assets/retirement/debts/non-cash accounts, and strict Pending inputs banners.
 */

import { useEffect, useState, type JSX } from 'react'
import { Badge, Banner, Button, Input, SegmentedControl, Select } from '@piframe/ui/react'
import { formatMajor } from '../../shared/money'
import type {
  AdditionalAccountEntry,
  AdditionalAccountType,
  FinancialsSnapshot,
  NetWorthState,
  ProjectionState,
  PropertyEntry
} from '../../shared/types'
import { ProjectionView } from './ProjectionView'

export type NetWorthSubview = 'balance-sheet' | 'projection'

export interface NetWorthViewProps {
  snapshot: FinancialsSnapshot
  subview: NetWorthSubview
  onSubviewChange: (next: NetWorthSubview) => void
  onSaveNetWorth: (next: NetWorthState) => Promise<void>
  onSaveProjection: (next: ProjectionState) => Promise<void>
}

export function NetWorthView({
  snapshot,
  subview,
  onSubviewChange,
  onSaveNetWorth,
  onSaveProjection
}: NetWorthViewProps): JSX.Element {
  const { netWorth, netWorthState, baseCurrency } = snapshot
  const [draft, setDraft] = useState<NetWorthState>(netWorthState)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!dirty) {
      setDraft(netWorthState)
    }
  }, [netWorthState, dirty])

  const updateDraft = (updater: (prev: NetWorthState) => NetWorthState): void => {
    setDirty(true)
    setDraft(updater)
  }

  const handleSave = async (next: NetWorthState = draft): Promise<void> => {
    setSaving(true)
    try {
      await onSaveNetWorth(next)
      setDirty(false)
    } finally {
      setSaving(false)
    }
  }

  const addAccount = (): void => {
    const id = `acc-${Date.now().toString(36)}`
    updateDraft((prev) => ({
      ...prev,
      additionalAccounts: [
        ...prev.additionalAccounts,
        {
          id,
          name: 'New account',
          type: 'asset',
          balance: null,
          currency: baseCurrency,
          balanceDate: new Date().toISOString().slice(0, 10),
          sourceNote: ''
        }
      ]
    }))
  }

  const updateAccount = (idx: number, patch: Partial<AdditionalAccountEntry>): void => {
    updateDraft((prev) => ({
      ...prev,
      additionalAccounts: prev.additionalAccounts.map((a, i) => (i === idx ? { ...a, ...patch } : a))
    }))
  }

  const removeAccount = (idx: number): void => {
    updateDraft((prev) => ({
      ...prev,
      additionalAccounts: prev.additionalAccounts.filter((_, i) => i !== idx)
    }))
  }

  const addProperty = (): void => {
    const id = `prop-${Date.now().toString(36)}`
    updateDraft((prev) => ({
      ...prev,
      properties: [
        ...prev.properties,
        {
          id,
          name: 'Property',
          plannedContributionTotal: null,
          escrowTransactionId: null,
          escrowPaidManual: null,
          escrowDate: '',
          closingDate: '',
          propertyValue: null,
          valuationDate: '',
          statementLoanBalance: null,
          statementDate: '',
          cashReconciledThrough: '',
          mortgageLedger: [],
          note: ''
        }
      ]
    }))
  }

  const updateProperty = (idx: number, patch: Partial<PropertyEntry>): void => {
    updateDraft((prev) => ({
      ...prev,
      properties: prev.properties.map((p, i) => (i === idx ? { ...p, ...patch } : p))
    }))
  }

  const addMortgageMovement = (propIdx: number): void => {
    updateDraft((prev) => ({
      ...prev,
      properties: prev.properties.map((p, i) =>
        i === propIdx
          ? {
              ...p,
              mortgageLedger: [
                ...p.mortgageLedger,
                {
                  id: `ml-${Date.now().toString(36)}`,
                  postingDate: new Date().toISOString().slice(0, 10),
                  principalRepaid: 0,
                  newBorrowing: 0,
                  loanReference: '',
                  note: ''
                }
              ]
            }
          : p
      )
    }))
  }

  return (
    <>
      <div className="fin-toolbar-row">
        <SegmentedControl
          ariaLabel="Net Worth subview"
          value={subview}
          onChange={(v) => onSubviewChange(v as NetWorthSubview)}
          options={[
            { value: 'balance-sheet', label: 'Balance Sheet' },
            { value: 'projection', label: '12-Month Projection' }
          ]}
        />
        {subview === 'balance-sheet' ? (
          <div className="fin-inline-group">
            <Button variant="ghost" size="sm" onClick={addProperty}>
              + Property
            </Button>
            <Button variant="ghost" size="sm" onClick={addAccount}>
              + Account / Debt
            </Button>
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? 'Saving…' : 'Save Net Worth'}
            </Button>
          </div>
        ) : null}
      </div>

      {subview === 'projection' ? (
        <ProjectionView snapshot={snapshot} onSaveProjection={onSaveProjection} />
      ) : (
        <>
          {netWorth.status !== 'ok' ? (
            <Banner tone="warn">
              <strong>
                {netWorth.status === 'pending_inputs' ? 'Pending inputs' : 'FX unavailable'}:
              </strong>{' '}
              {netWorth.pendingReasons.join(' · ')}
            </Banner>
          ) : null}

          <div className="fin-kpi-grid">
            <div className={`fin-kpi-card ${netWorth.status === 'ok' ? 'fin-kpi-card--ok' : 'fin-kpi-card--warn'}`}>
              <span className="fin-kpi-label">Tracked Net Worth</span>
              <span className="fin-kpi-value">
                {netWorth.status === 'pending_inputs'
                  ? 'Pending inputs'
                  : netWorth.status === 'fx_unavailable'
                    ? 'FX unavailable'
                    : formatMajor(netWorth.trackedNetWorth, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">Partial balance sheet · blank inputs mean unknown</span>
            </div>

            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Bank & Broker Cash</span>
              <span className="fin-kpi-value">
                {formatMajor(netWorth.bankAndBrokerCash, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">{netWorth.cashNote}</span>
            </div>

            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Portfolio Holdings</span>
              <span className="fin-kpi-value">
                {formatMajor(netWorth.portfolioHoldings, baseCurrency)}
              </span>
              <span className="fin-kpi-sub">
                {netWorth.portfolioNote}
                {netWorth.portfolioDate ? ` · ${netWorth.portfolioDate}` : ''}
              </span>
            </div>

            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Retirement Savings</span>
              <span className="fin-kpi-value">
                {netWorth.retirementSavings !== null
                  ? formatMajor(netWorth.retirementSavings, baseCurrency)
                  : 'Unreported'}
              </span>
              <span className="fin-kpi-sub">Tracked separately from accessible cash</span>
            </div>

            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Properties (Escrow / Equity)</span>
              <span className="fin-kpi-value">
                {netWorth.propertiesTotal !== null
                  ? formatMajor(netWorth.propertiesTotal, baseCurrency)
                  : 'Unreported'}
              </span>
              <span className="fin-kpi-sub">
                Other assets: {netWorth.otherAssets !== null ? formatMajor(netWorth.otherAssets, baseCurrency) : 'Unreported'}
              </span>
            </div>

            <div className="fin-kpi-card">
              <span className="fin-kpi-label">Other Recorded Debts</span>
              <span className="fin-kpi-value">
                {netWorth.otherDebts !== null
                  ? formatMajor(netWorth.otherDebts, baseCurrency)
                  : 'Unreported'}
              </span>
              <span className="fin-kpi-sub">
                {netWorth.nonCashItems.length > 0
                  ? netWorth.nonCashItems
                      .map((n) => `${n.name}: ${n.balance} ${n.unit}`)
                      .join(' · ')
                  : 'No non-cash time balances'}
              </span>
            </div>
          </div>

          {draft.properties.map((prop, idx) => {
            const comp = netWorth.properties.find((p) => p.id === prop.id)
            return (
              <div className="fin-card" key={prop.id}>
                <div className="fin-card-header">
                  <div className="fin-inline-group">
                    <h3 className="fin-section-title">{prop.name}</h3>
                    <Badge tone={comp?.stage === 'completed' ? 'ok' : 'warn'}>
                      {comp?.stage === 'completed' ? 'Completed' : 'Pre-closing'}
                    </Badge>
                    {comp?.equity !== null && comp?.equity !== undefined ? (
                      <Badge tone="neutral">
                        Equity: {formatMajor(comp.equity, baseCurrency)}
                      </Badge>
                    ) : comp?.escrowPaid !== null && comp?.escrowPaid !== undefined ? (
                      <Badge tone="neutral">
                        Escrow: {formatMajor(comp.escrowPaid, baseCurrency)}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="fin-inline-group">
                    <Button variant="ghost" size="sm" onClick={() => addMortgageMovement(idx)}>
                      + Mortgage Movement
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          properties: prev.properties.filter((_, i) => i !== idx)
                        }))
                      }
                    >
                      Remove
                    </Button>
                  </div>
                </div>

                <div className="fin-form-grid">
                  <div className="fin-field">
                    <label>Name</label>
                    <Input
                      controlSize="sm"
                      value={prop.name}
                      onChange={(e) => updateProperty(idx, { name: e.target.value })}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Planned Contribution (Memo)</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      value={prop.plannedContributionTotal ?? ''}
                      onChange={(e) =>
                        updateProperty(idx, {
                          plannedContributionTotal: e.target.value === '' ? null : Number(e.target.value)
                        })
                      }
                    />
                  </div>
                  <div className="fin-field">
                    <label>Escrow Paid (Manual or Ledger ID)</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      value={prop.escrowPaidManual ?? ''}
                      onChange={(e) =>
                        updateProperty(idx, {
                          escrowPaidManual: e.target.value === '' ? null : Number(e.target.value)
                        })
                      }
                    />
                  </div>
                  <div className="fin-field">
                    <label>Escrow Transaction ID</label>
                    <Input
                      controlSize="sm"
                      value={prop.escrowTransactionId ?? ''}
                      placeholder="Optional ledger ID"
                      onChange={(e) =>
                        updateProperty(idx, {
                          escrowTransactionId: e.target.value.trim() || null
                        })
                      }
                    />
                  </div>
                  <div className="fin-field">
                    <label>Confirmed Closing Date</label>
                    <Input
                      controlSize="sm"
                      placeholder="YYYY-MM-DD"
                      value={prop.closingDate}
                      onChange={(e) => updateProperty(idx, { closingDate: e.target.value })}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Property Deed Value</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      value={prop.propertyValue ?? ''}
                      onChange={(e) =>
                        updateProperty(idx, {
                          propertyValue: e.target.value === '' ? null : Number(e.target.value)
                        })
                      }
                    />
                  </div>
                  <div className="fin-field">
                    <label>Valuation Date</label>
                    <Input
                      controlSize="sm"
                      placeholder="YYYY-MM-DD"
                      value={prop.valuationDate}
                      onChange={(e) => updateProperty(idx, { valuationDate: e.target.value })}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Mortgage Balance at Statement</label>
                    <Input
                      controlSize="sm"
                      type="number"
                      value={prop.statementLoanBalance ?? ''}
                      onChange={(e) =>
                        updateProperty(idx, {
                          statementLoanBalance: e.target.value === '' ? null : Number(e.target.value)
                        })
                      }
                    />
                  </div>
                  <div className="fin-field">
                    <label>Statement Date</label>
                    <Input
                      controlSize="sm"
                      placeholder="YYYY-MM-DD"
                      value={prop.statementDate}
                      onChange={(e) => updateProperty(idx, { statementDate: e.target.value })}
                    />
                  </div>
                  <div className="fin-field">
                    <label>Cash Reconciled Through</label>
                    <Input
                      controlSize="sm"
                      placeholder="YYYY-MM-DD"
                      value={prop.cashReconciledThrough}
                      onChange={(e) => updateProperty(idx, { cashReconciledThrough: e.target.value })}
                    />
                  </div>
                </div>

                {prop.mortgageLedger.length > 0 ? (
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr>
                          <th>Posting Date</th>
                          <th className="fin-num">Principal Repaid</th>
                          <th className="fin-num">New Borrowing</th>
                          <th>Loan / Reference</th>
                          <th>Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {prop.mortgageLedger.map((m, mIdx) => (
                          <tr key={m.id}>
                            <td>
                              <Input
                                controlSize="sm"
                                value={m.postingDate}
                                onChange={(e) =>
                                  updateProperty(idx, {
                                    mortgageLedger: prop.mortgageLedger.map((item, k) =>
                                      k === mIdx ? { ...item, postingDate: e.target.value } : item
                                    )
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Input
                                controlSize="sm"
                                type="number"
                                value={m.principalRepaid}
                                onChange={(e) =>
                                  updateProperty(idx, {
                                    mortgageLedger: prop.mortgageLedger.map((item, k) =>
                                      k === mIdx
                                        ? { ...item, principalRepaid: Number(e.target.value) || 0 }
                                        : item
                                    )
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Input
                                controlSize="sm"
                                type="number"
                                value={m.newBorrowing}
                                onChange={(e) =>
                                  updateProperty(idx, {
                                    mortgageLedger: prop.mortgageLedger.map((item, k) =>
                                      k === mIdx
                                        ? { ...item, newBorrowing: Number(e.target.value) || 0 }
                                        : item
                                    )
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Input
                                controlSize="sm"
                                value={m.loanReference}
                                onChange={(e) =>
                                  updateProperty(idx, {
                                    mortgageLedger: prop.mortgageLedger.map((item, k) =>
                                      k === mIdx ? { ...item, loanReference: e.target.value } : item
                                    )
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Input
                                controlSize="sm"
                                value={m.note}
                                onChange={(e) =>
                                  updateProperty(idx, {
                                    mortgageLedger: prop.mortgageLedger.map((item, k) =>
                                      k === mIdx ? { ...item, note: e.target.value } : item
                                    )
                                  })
                                }
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            )
          })}

          <div className="fin-card">
            <div className="fin-card-header">
              <h3 className="fin-section-title">Additional Accounts, Retirement, Debts & Non-Cash</h3>
              <span className="fin-subtitle">
                Enter debts as positive amounts · blank balance means unknown
              </span>
            </div>
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Account / Item</th>
                    <th>Type</th>
                    <th className="fin-num">Balance</th>
                    <th>CCY / Unit</th>
                    <th>Balance Date</th>
                    <th>Source / Note</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {draft.additionalAccounts.map((acc, idx) => (
                    <tr key={acc.id}>
                      <td>
                        <Input
                          controlSize="sm"
                          value={acc.name}
                          onChange={(e) => updateAccount(idx, { name: e.target.value })}
                        />
                      </td>
                      <td>
                        <Select
                          controlSize="sm"
                          value={acc.type}
                          onChange={(e) =>
                            updateAccount(idx, { type: e.target.value as AdditionalAccountType })
                          }
                        >
                          <option value="asset">Asset</option>
                          <option value="retirement">Retirement</option>
                          <option value="debt">Debt</option>
                          <option value="non_cash">Non-Cash (e.g. days)</option>
                        </Select>
                      </td>
                      <td>
                        <Input
                          controlSize="sm"
                          type="number"
                          placeholder="Blank = unknown"
                          value={acc.balance ?? ''}
                          onChange={(e) =>
                            updateAccount(idx, {
                              balance: e.target.value === '' ? null : Number(e.target.value)
                            })
                          }
                        />
                      </td>
                      <td>
                        <Input
                          controlSize="sm"
                          value={acc.type === 'non_cash' ? (acc.unit ?? 'days') : (acc.currency ?? baseCurrency)}
                          onChange={(e) =>
                            acc.type === 'non_cash'
                              ? updateAccount(idx, { unit: e.target.value })
                              : updateAccount(idx, { currency: e.target.value.toUpperCase() })
                          }
                        />
                      </td>
                      <td>
                        <Input
                          controlSize="sm"
                          placeholder="YYYY-MM-DD"
                          value={acc.balanceDate}
                          onChange={(e) => updateAccount(idx, { balanceDate: e.target.value })}
                        />
                      </td>
                      <td>
                        <Input
                          controlSize="sm"
                          value={acc.sourceNote}
                          onChange={(e) => updateAccount(idx, { sourceNote: e.target.value })}
                        />
                      </td>
                      <td>
                        <Button variant="ghost" size="sm" onClick={() => removeAccount(idx)}>
                          Remove
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  )
}
