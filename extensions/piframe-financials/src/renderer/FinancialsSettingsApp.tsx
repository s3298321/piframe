/**
 * Financials Settings tab mounted inside piframe's Settings modal:
 * - General (base currency, transfer window, review exclusions)
 * - Categories (canonical dropdown list used across Ledger & Review Queue)
 * - Quote Refresh Schedule (daily automatic refresh, default 20:00 CET / Europe/Paris)
 * - Spending Groups & /10 Score Weights
 * - Price Sources (Equities & Crypto CoinGecko IDs)
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Banner,
  Button,
  Checkbox,
  Input,
  LoadingState,
  Select,
  SettingsHeader,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow
} from '@piframe/ui/react'
import { isValidScheduleTime, isValidTimeZone } from '../shared/schedule'
import type {
  FinancialsSettings,
  FinancialsSnapshot,
  PriceSourcesConfig,
  SettingsTabExtensionContext
} from '../shared/types'
import { createFinancialsRpcClient } from './rpc-client'

const COMMON_TIMEZONES = [
  { value: 'Europe/Paris', label: 'Europe/Paris (CET/CEST)' },
  { value: 'Europe/Berlin', label: 'Europe/Berlin (CET/CEST)' },
  { value: 'Europe/Zurich', label: 'Europe/Zurich (CET/CEST)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'UTC', label: 'UTC' },
  { value: 'America/New_York', label: 'America/New_York (ET)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (JST)' }
] as const

export function FinancialsSettingsApp({
  ctx
}: {
  ctx: SettingsTabExtensionContext
}): JSX.Element {
  const rpcClient = useMemo(() => createFinancialsRpcClient(ctx.rpc), [ctx.rpc])
  const mountedRef = useRef(true)
  const dirtyRef = useRef(false)

  const [snapshot, setSnapshot] = useState<FinancialsSnapshot | null>(null)
  const [settingsDraft, setSettingsDraft] = useState<FinancialsSettings | null>(null)
  const [equitiesJson, setEquitiesJson] = useState('{}')
  const [cryptoJson, setCryptoJson] = useState('{}')
  const [pricesDirty, setPricesDirty] = useState(false)
  const [newCategory, setNewCategory] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hydrateFromSnapshot = useCallback((snap: FinancialsSnapshot, force = false): void => {
    setSnapshot(snap)
    if (force || !dirtyRef.current) {
      setSettingsDraft(snap.settings)
      setEquitiesJson(JSON.stringify(snap.priceSources.equities, null, 2))
      setCryptoJson(JSON.stringify(snap.priceSources.crypto, null, 2))
      setPricesDirty(false)
      dirtyRef.current = false
    }
  }, [])

  const loadSnapshot = useCallback(
    async (force = false): Promise<void> => {
      if (!ctx.vaultPath) {
        setLoaded(true)
        return
      }
      try {
        const snap = await rpcClient.getSnapshot()
        if (!mountedRef.current) return
        hydrateFromSnapshot(snap, force)
        setErrorMsg(null)
      } catch (err) {
        if (!mountedRef.current) return
        setErrorMsg(err instanceof Error ? err.message : String(err))
      } finally {
        if (mountedRef.current) setLoaded(true)
      }
    },
    [ctx.vaultPath, hydrateFromSnapshot, rpcClient]
  )

  useEffect(() => {
    void loadSnapshot(true)
    const off = rpcClient.onChanged(() => {
      void loadSnapshot(false)
    })
    return () => {
      off()
    }
  }, [loadSnapshot, rpcClient])

  const patchSettings = (updater: (prev: FinancialsSettings) => FinancialsSettings): void => {
    dirtyRef.current = true
    setSavedMsg(null)
    setErrorMsg(null)
    setSettingsDraft((prev) => (prev ? updater(prev) : prev))
  }

  const handleAddCategory = (): void => {
    const trimmed = newCategory.trim()
    if (!trimmed || !settingsDraft) return
    if (settingsDraft.categories.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
      setNewCategory('')
      return
    }
    patchSettings((prev) => ({
      ...prev,
      categories: [...prev.categories, trimmed].sort((a, b) => a.localeCompare(b))
    }))
    setNewCategory('')
  }

  const handleRemoveCategory = (cat: string): void => {
    if (!settingsDraft || settingsDraft.categories.length <= 1) return
    patchSettings((prev) => ({
      ...prev,
      categories: prev.categories.filter((c) => c !== cat)
    }))
  }

  const handleSave = async (): Promise<void> => {
    if (!settingsDraft || !snapshot) return
    setErrorMsg(null)
    setSavedMsg(null)

    if (!isValidScheduleTime(settingsDraft.quoteRefreshSchedule.time)) {
      setErrorMsg('Invalid quote refresh time: expected HH:MM (24-hour, e.g. 20:00).')
      return
    }
    if (!isValidTimeZone(settingsDraft.quoteRefreshSchedule.timezone)) {
      setErrorMsg(
        `Invalid quote refresh timezone "${settingsDraft.quoteRefreshSchedule.timezone}".`
      )
      return
    }

    let nextPrices: PriceSourcesConfig | null = null
    if (pricesDirty) {
      let parsedEquities: unknown
      let parsedCrypto: unknown
      try {
        parsedEquities = JSON.parse(equitiesJson)
      } catch (err) {
        setErrorMsg(`Invalid Equities JSON: ${err instanceof Error ? err.message : String(err)}`)
        return
      }
      if (!parsedEquities || typeof parsedEquities !== 'object' || Array.isArray(parsedEquities)) {
        setErrorMsg('Invalid Equities JSON: expected a JSON object.')
        return
      }
      try {
        parsedCrypto = JSON.parse(cryptoJson)
      } catch (err) {
        setErrorMsg(`Invalid Crypto JSON: ${err instanceof Error ? err.message : String(err)}`)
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
      let latest = await rpcClient.updateSettings(settingsDraft)
      if (nextPrices) {
        latest = await rpcClient.updatePriceSources(nextPrices)
      }
      if (!mountedRef.current) return
      hydrateFromSnapshot(latest, true)
      setSavedMsg('Financials settings saved.')
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleRefreshNow = async (): Promise<void> => {
    if (!settingsDraft) return
    setRefreshing(true)
    setErrorMsg(null)
    try {
      const res = await rpcClient.refreshPrices({ mode: settingsDraft.quoteRefreshSchedule.mode })
      if (!mountedRef.current) return
      setSnapshot(res.snapshot)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
      void loadSnapshot(false)
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }

  if (!loaded) {
    return <LoadingState label="Loading Financials settings…" />
  }

  if (!ctx.vaultPath || !settingsDraft || !snapshot) {
    return (
      <SettingsStack>
        <SettingsHeader
          title="Financials"
          lead="Open a vault to configure Financials categories, spending rules, price sources, and quote schedules."
        />
        {errorMsg ? <Banner tone="err">{errorMsg}</Banner> : null}
      </SettingsStack>
    )
  }

  const tzInPresets = COMMON_TIMEZONES.some(
    (z) => z.value === settingsDraft.quoteRefreshSchedule.timezone
  )
  const quoteStatus = snapshot.quoteRefreshStatus

  return (
    <div className="fin-settings-root">
      <SettingsStack>
        <SettingsHeader
          title="Financials"
          lead="Configure categories, spending rules, price sources, and the daily quote refresh schedule for this vault."
          actions={
            <Button
              variant="primary"
              size="sm"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? 'Saving…' : 'Save Settings'}
            </Button>
          }
        />

        {errorMsg ? (
          <Banner tone="err" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </Banner>
        ) : null}

        {savedMsg ? (
          <Banner tone="ok" onDismiss={() => setSavedMsg(null)}>
            {savedMsg}
          </Banner>
        ) : null}

        <SettingsSection>
          <h4>General</h4>
          <div className="fin-form-grid">
            <div className="fin-field">
              <label>Base Reporting Currency</label>
              <Input
                controlSize="sm"
                aria-label="Base Reporting Currency"
                value={settingsDraft.baseCurrency}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    baseCurrency: e.target.value.toUpperCase()
                  }))
                }
              />
            </div>
            <div className="fin-field">
              <label>Cross-Bank Transfer Window (days)</label>
              <Input
                controlSize="sm"
                type="number"
                aria-label="Cross-Bank Transfer Window"
                value={settingsDraft.transferWindowDays}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    transferWindowDays: Number(e.target.value) || 7
                  }))
                }
              />
            </div>
          </div>
          <Checkbox
            label="Omit unmatched own-account transfers from Review Queue"
            checked={settingsDraft.reviewRules.omitUnmatchedOwnAccountTransfers}
            onChange={(e) =>
              patchSettings((prev) => ({
                ...prev,
                reviewRules: {
                  ...prev.reviewRules,
                  omitUnmatchedOwnAccountTransfers: e.target.checked
                }
              }))
            }
          />
          <Checkbox
            label="Omit ATM cash withdrawals from Review Queue"
            checked={settingsDraft.reviewRules.omitCashWithdrawals}
            onChange={(e) =>
              patchSettings((prev) => ({
                ...prev,
                reviewRules: {
                  ...prev.reviewRules,
                  omitCashWithdrawals: e.target.checked
                }
              }))
            }
          />
        </SettingsSection>

        <SettingsSection>
          <h4>Categories</h4>
          <p className="fin-subtitle">
            Used for category dropdowns in Ledger Transactions, Review Queue, and Manual Entries.
          </p>
          <div className="fin-inline-group">
            <Input
              controlSize="sm"
              aria-label="New category name"
              placeholder="Add a category…"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAddCategory()
                }
              }}
            />
            <Button variant="secondary" size="sm" onClick={handleAddCategory}>
              Add Category
            </Button>
          </div>
          <div className="fin-category-chips">
            {settingsDraft.categories.map((cat) => (
              <span key={cat} className="fin-category-chip">
                <span>{cat}</span>
                {settingsDraft.categories.length > 1 ? (
                  <button
                    type="button"
                    className="fin-category-chip-remove"
                    aria-label={`Remove category ${cat}`}
                    onClick={() => handleRemoveCategory(cat)}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        </SettingsSection>

        <SettingsSection>
          <h4>Quote Refresh Schedule</h4>
          <SettingsToggleRow
            title="Automatic daily quote refresh"
            description="Refresh live equity, crypto, and ECB FX quotes automatically once per day at the scheduled time. If a refresh fails, the error stays visible in the Financials top row until the next successful attempt."
            ariaLabel="Automatic daily quote refresh"
            checked={settingsDraft.quoteRefreshSchedule.enabled}
            onCheckedChange={(checked) =>
              patchSettings((prev) => ({
                ...prev,
                quoteRefreshSchedule: { ...prev.quoteRefreshSchedule, enabled: checked }
              }))
            }
          />
          <div className="fin-form-grid">
            <div className="fin-field">
              <label>Daily Time (24h HH:MM)</label>
              <Input
                controlSize="sm"
                type="time"
                aria-label="Quote refresh time"
                value={settingsDraft.quoteRefreshSchedule.time}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    quoteRefreshSchedule: { ...prev.quoteRefreshSchedule, time: e.target.value }
                  }))
                }
              />
            </div>
            <div className="fin-field">
              <label>Timezone</label>
              <Select
                controlSize="sm"
                aria-label="Quote refresh timezone"
                value={settingsDraft.quoteRefreshSchedule.timezone}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    quoteRefreshSchedule: {
                      ...prev.quoteRefreshSchedule,
                      timezone: e.target.value
                    }
                  }))
                }
              >
                {!tzInPresets ? (
                  <option value={settingsDraft.quoteRefreshSchedule.timezone}>
                    {settingsDraft.quoteRefreshSchedule.timezone}
                  </option>
                ) : null}
                {COMMON_TIMEZONES.map((z) => (
                  <option key={z.value} value={z.value}>
                    {z.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="fin-field">
              <label>Quote Mode</label>
              <Select
                controlSize="sm"
                aria-label="Quote refresh mode"
                value={settingsDraft.quoteRefreshSchedule.mode}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    quoteRefreshSchedule: {
                      ...prev.quoteRefreshSchedule,
                      mode: e.target.value === 'latest' ? 'latest' : 'close'
                    }
                  }))
                }
              >
                <option value="close">Market Close</option>
                <option value="latest">Latest Intraday</option>
              </Select>
            </div>
          </div>
          <div className="fin-inline-group" style={{ justifyContent: 'space-between' }}>
            <span className="fin-subtitle">
              {quoteStatus.lastError
                ? `Last error: ${quoteStatus.lastError}`
                : quoteStatus.lastSuccessAt
                  ? `Last successful refresh: ${quoteStatus.lastSuccessAt}`
                  : 'No quote refresh recorded yet.'}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={refreshing || !snapshot.initialized}
              onClick={() => void handleRefreshNow()}
            >
              {refreshing ? 'Refreshing…' : 'Refresh Now'}
            </Button>
          </div>
        </SettingsSection>

        <SettingsSection>
          <h4>Spending Groups & /10 Score Weights</h4>
          <div className="fin-form-grid">
            <div className="fin-field">
              <label>Red Penalty Unit ({settingsDraft.baseCurrency} / pt)</label>
              <Input
                controlSize="sm"
                type="number"
                value={settingsDraft.spendingScore.redPenaltyUnit}
                onChange={(e) =>
                  patchSettings((prev) => ({
                    ...prev,
                    spendingScore: {
                      ...prev.spendingScore,
                      redPenaltyUnit: Number(e.target.value) || 200
                    }
                  }))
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
                  patchSettings((prev) => ({
                    ...prev,
                    spendingScore: {
                      ...prev.spendingScore,
                      yellowPenaltyUnit: Number(e.target.value) || 400
                    }
                  }))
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
                patchSettings((prev) => ({
                  ...prev,
                  spendingGroups: {
                    ...prev.spendingGroups,
                    necessityMerchants: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  }
                }))
              }
            />
          </div>
          <div className="fin-field">
            <label>Necessity Categories (comma-separated)</label>
            <textarea
              className="fin-textarea"
              value={settingsDraft.spendingGroups.necessityCategories.join(', ')}
              onChange={(e) =>
                patchSettings((prev) => ({
                  ...prev,
                  spendingGroups: {
                    ...prev.spendingGroups,
                    necessityCategories: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  }
                }))
              }
            />
          </div>
          <div className="fin-field">
            <label>Justifiable Categories (comma-separated)</label>
            <textarea
              className="fin-textarea"
              value={settingsDraft.spendingGroups.justifiableCategories.join(', ')}
              onChange={(e) =>
                patchSettings((prev) => ({
                  ...prev,
                  spendingGroups: {
                    ...prev.spendingGroups,
                    justifiableCategories: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  }
                }))
              }
            />
          </div>
        </SettingsSection>

        <SettingsSection>
          <h4>Price Sources</h4>
          <div className="fin-field">
            <label>
              Equities JSON ({`{ "Airbus": { "symbol": "AIR.PA", "currency": "EUR" } }`})
            </label>
            <textarea
              className="fin-textarea fin-mono"
              aria-label="Equities JSON"
              style={{ minHeight: 140 }}
              value={equitiesJson}
              onChange={(e) => {
                setEquitiesJson(e.target.value)
                setPricesDirty(true)
                dirtyRef.current = true
                setSavedMsg(null)
                setErrorMsg(null)
              }}
            />
          </div>
          <div className="fin-field">
            <label>Crypto CoinGecko IDs JSON ({`{ "SOL": "solana" }`})</label>
            <textarea
              className="fin-textarea fin-mono"
              aria-label="Crypto CoinGecko IDs JSON"
              style={{ minHeight: 90 }}
              value={cryptoJson}
              onChange={(e) => {
                setCryptoJson(e.target.value)
                setPricesDirty(true)
                dirtyRef.current = true
                setSavedMsg(null)
                setErrorMsg(null)
              }}
            />
          </div>
        </SettingsSection>
      </SettingsStack>
    </div>
  )
}
