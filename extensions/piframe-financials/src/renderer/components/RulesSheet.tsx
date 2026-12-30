/**
 * Origin-animated in-root Rules & Configuration Sheet:
 * - General (base currency, transfer window, review exclusions)
 * - Spending Groups & /10 Score Weights
 * - Price Sources (Equities & Crypto CoinGecko IDs)
 */

import { useRef, useState, type JSX } from 'react'
import { Banner, Button, Checkbox, Input, SegmentedControl } from '@piframe/ui/react'
import type {
  FinancialsSettings,
  FinancialsSnapshot,
  PriceSourcesConfig
} from '../../shared/types'
import { usePopupOriginMotion, type PopupOrigin } from '../popup-motion'

export interface RulesSheetProps {
  snapshot: FinancialsSnapshot
  origin: PopupOrigin | null
  onSaveSettings: (patch: Partial<FinancialsSettings>) => Promise<void>
  onSavePriceSources: (next: PriceSourcesConfig) => Promise<void>
  onClose: () => void
}

export function RulesSheet({
  snapshot,
  origin,
  onSaveSettings,
  onSavePriceSources,
  onClose
}: RulesSheetProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const { animateClose } = usePopupOriginMotion({
    backdropRef,
    dialogRef,
    origin,
    openKey: 'rules'
  })

  const [subtab, setSubtab] = useState<'general' | 'spending' | 'prices'>('general')
  const [settingsDraft, setSettingsDraft] = useState<FinancialsSettings>(snapshot.settings)
  const [equitiesJson, setEquitiesJson] = useState<string>(() =>
    JSON.stringify(snapshot.priceSources.equities, null, 2)
  )
  const [cryptoJson, setCryptoJson] = useState<string>(() =>
    JSON.stringify(snapshot.priceSources.crypto, null, 2)
  )
  const [pricesDirty, setPricesDirty] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const handleClose = (): void => animateClose(onClose)

  const handleSave = async (): Promise<void> => {
    setErrorMsg(null)
    let nextPrices: PriceSourcesConfig | null = null

    if (pricesDirty) {
      let parsedEquities: unknown
      let parsedCrypto: unknown
      try {
        parsedEquities = JSON.parse(equitiesJson)
      } catch (err) {
        setErrorMsg(
          `Invalid Equities JSON: ${err instanceof Error ? err.message : String(err)}`
        )
        return
      }
      if (!parsedEquities || typeof parsedEquities !== 'object' || Array.isArray(parsedEquities)) {
        setErrorMsg('Invalid Equities JSON: expected a JSON object.')
        return
      }
      try {
        parsedCrypto = JSON.parse(cryptoJson)
      } catch (err) {
        setErrorMsg(
          `Invalid Crypto JSON: ${err instanceof Error ? err.message : String(err)}`
        )
        return
      }
      if (!parsedCrypto || typeof parsedCrypto !== 'object' || Array.isArray(parsedCrypto)) {
        setErrorMsg('Invalid Crypto JSON: expected a JSON object.')
        return
      }
      nextPrices = {
        ...snapshot.priceSources,
        equities: parsedEquities as PriceSourcesConfig['equities'],
        crypto: parsedCrypto as Record<string, string>
      }
    }

    setSaving(true)
    try {
      await onSaveSettings(settingsDraft)
      if (nextPrices) {
        await onSavePriceSources(nextPrices)
      }
      handleClose()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      ref={backdropRef}
      className="fin-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        ref={dialogRef}
        className="fin-sheet-dialog"
        role="dialog"
        aria-label="Rules & Configuration"
      >
        <div className="fin-sheet-header">
          <div className="fin-inline-group">
            <h3 className="fin-section-title">Rules & Configuration</h3>
            <SegmentedControl
              ariaLabel="Rules section"
              value={subtab}
              onChange={(v) => setSubtab(v as 'general' | 'spending' | 'prices')}
              options={[
                { value: 'general', label: 'General' },
                { value: 'spending', label: 'Spending & Score' },
                { value: 'prices', label: 'Price Sources' }
              ]}
            />
          </div>
          <div className="fin-inline-group">
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? 'Saving…' : 'Save Rules'}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleClose}>
              Close
            </Button>
          </div>
        </div>

        <div className="fin-sheet-body">
          {errorMsg ? <Banner tone="err">{errorMsg}</Banner> : null}
          {subtab === 'general' ? (
            <div className="fin-sheet-inset">
              <div className="fin-form-grid">
                <div className="fin-field">
                  <label>Base Reporting Currency</label>
                  <Input
                    controlSize="sm"
                    value={settingsDraft.baseCurrency}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        baseCurrency: e.target.value.toUpperCase()
                      })
                    }
                  />
                </div>
                <div className="fin-field">
                  <label>Cross-Bank Transfer Window (days)</label>
                  <Input
                    controlSize="sm"
                    type="number"
                    value={settingsDraft.transferWindowDays}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        transferWindowDays: Number(e.target.value) || 7
                      })
                    }
                  />
                </div>
              </div>
              <Checkbox
                label="Omit unmatched own-account transfers from Review Queue"
                checked={settingsDraft.reviewRules.omitUnmatchedOwnAccountTransfers}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    reviewRules: {
                      ...settingsDraft.reviewRules,
                      omitUnmatchedOwnAccountTransfers: e.target.checked
                    }
                  })
                }
              />
              <Checkbox
                label="Omit ATM cash withdrawals from Review Queue"
                checked={settingsDraft.reviewRules.omitCashWithdrawals}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    reviewRules: {
                      ...settingsDraft.reviewRules,
                      omitCashWithdrawals: e.target.checked
                    }
                  })
                }
              />
            </div>
          ) : null}

          {subtab === 'spending' ? (
            <div className="fin-sheet-inset">
              <div className="fin-form-grid">
                <div className="fin-field">
                  <label>Red Penalty Unit ({settingsDraft.baseCurrency} / pt)</label>
                  <Input
                    controlSize="sm"
                    type="number"
                    value={settingsDraft.spendingScore.redPenaltyUnit}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        spendingScore: {
                          ...settingsDraft.spendingScore,
                          redPenaltyUnit: Number(e.target.value) || 200
                        }
                      })
                    }
                  />
                </div>
                <div className="fin-field">
                  <label>Yellow Penalty Unit ({settingsDraft.baseCurrency} / pt)</label>
                  <Input
                    controlSize="sm"
                    type="number"
                    value={settingsDraft.spendingScore.yellowPenaltyUnit}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        spendingScore: {
                          ...settingsDraft.spendingScore,
                          yellowPenaltyUnit: Number(e.target.value) || 400
                        }
                      })
                    }
                  />
                </div>
              </div>
              <div className="fin-field">
                <label>Necessity Merchants (comma-separated, overrides category)</label>
                <textarea
                  className="fin-textarea"
                  value={settingsDraft.spendingGroups.necessityMerchants.join(', ')}
                  onChange={(e) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      spendingGroups: {
                        ...settingsDraft.spendingGroups,
                        necessityMerchants: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      }
                    })
                  }
                />
              </div>
              <div className="fin-field">
                <label>Necessity Categories (comma-separated)</label>
                <textarea
                  className="fin-textarea"
                  value={settingsDraft.spendingGroups.necessityCategories.join(', ')}
                  onChange={(e) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      spendingGroups: {
                        ...settingsDraft.spendingGroups,
                        necessityCategories: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      }
                    })
                  }
                />
              </div>
              <div className="fin-field">
                <label>Justifiable Categories (comma-separated)</label>
                <textarea
                  className="fin-textarea"
                  value={settingsDraft.spendingGroups.justifiableCategories.join(', ')}
                  onChange={(e) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      spendingGroups: {
                        ...settingsDraft.spendingGroups,
                        justifiableCategories: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      }
                    })
                  }
                />
              </div>
            </div>
          ) : null}

          {subtab === 'prices' ? (
            <div className="fin-sheet-inset">
              <div className="fin-field">
                <label>Equities JSON ({`{ "Airbus": { "symbol": "AIR.PA", "currency": "EUR" } }`})</label>
                <textarea
                  className="fin-textarea fin-mono"
                  style={{ minHeight: 140 }}
                  value={equitiesJson}
                  onChange={(e) => {
                    setEquitiesJson(e.target.value)
                    setPricesDirty(true)
                    setErrorMsg(null)
                  }}
                />
              </div>
              <div className="fin-field">
                <label>Crypto CoinGecko IDs JSON ({`{ "SOL": "solana" }`})</label>
                <textarea
                  className="fin-textarea fin-mono"
                  style={{ minHeight: 90 }}
                  value={cryptoJson}
                  onChange={(e) => {
                    setCryptoJson(e.target.value)
                    setPricesDirty(true)
                    setErrorMsg(null)
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
