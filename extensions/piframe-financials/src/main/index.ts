/**
 * `piframe.main` backend entry for `piframe-financials`.
 *
 * Registers all `financials.*` RPC handlers backed by `FinancialsStore` and
 * exposes `globalThis.__PIFRAME_FINANCIALS__` for the in-process Pi extension tools.
 */

import { previewGenericCsv } from '../shared/parsers'
import {
  EVENT_FINANCIALS_CHANGED,
  FINANCIALS_TABS,
  type CashSnapshot,
  type FinancialsActiveContext,
  type FinancialsGlobalBridge,
  type FinancialsSettings,
  type FinancialsSheetKind,
  type FinancialsTab,
  type HoldingSnapshot,
  type ImportLegacyFilesInput,
  type ImportRawCsvInput,
  type ManualTransactionInput,
  type NetWorthState,
  type PiframeMainContext,
  type PriceSourcesConfig,
  type ProjectionState,
  type RecurringMerchantRule,
  type SetOverrideInput,
  type SpendingScoreNote,
  type TransactionQueryFilter
} from '../shared/types'
import { FinancialsStore, FinancialsValidationError } from './store'

const VALID_TABS = new Set<string>(FINANCIALS_TABS)
const VALID_SHEETS = new Set<string>(['import'])

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_FINANCIALS__: FinancialsGlobalBridge | undefined
}

function defaultActiveContext(): FinancialsActiveContext {
  return {
    tab: 'overview',
    subview: null,
    selectedMonth: null,
    selectedTransactionId: null,
    openSheet: null
  }
}

function requireObj(params: unknown, method: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new FinancialsValidationError(`Invalid parameters for "${method}": expected object`)
  }
  return params as Record<string, unknown>
}

function requireStr(obj: Record<string, unknown>, field: string): string {
  const v = obj[field]
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new FinancialsValidationError(`Missing or invalid "${field}" parameter`)
  }
  return v
}

export function activate(ctx: PiframeMainContext): () => void {
  let activeContext: FinancialsActiveContext = defaultActiveContext()
  const store = ctx.vaultPath ? new FinancialsStore(ctx.vaultPath) : null

  const requireStore = (): FinancialsStore => {
    if (!store) {
      throw new FinancialsValidationError('No open vault — open a vault to use Financials.')
    }
    return store
  }

  const notifyChanged = (): void => {
    ctx.emit(EVENT_FINANCIALS_CHANGED, { ts: Date.now() })
  }

  const bridge: FinancialsGlobalBridge = {
    vaultPath: ctx.vaultPath,
    getActiveContext: () => ({ ...activeContext }),
    notifyChanged
  }
  globalThis.__PIFRAME_FINANCIALS__ = bridge

  ctx.registerRpc('financials.getSnapshot', (params) => {
    const rec = (params && typeof params === 'object' ? params : {}) as { todayIso?: string }
    return requireStore().getSnapshot(
      typeof rec.todayIso === 'string' ? { todayIso: rec.todayIso } : undefined
    )
  })

  ctx.registerRpc('financials.listTransactions', (params) => {
    const filter = (params && typeof params === 'object' ? params : {}) as TransactionQueryFilter
    return requireStore().listTransactions(filter)
  })

  ctx.registerRpc('financials.getSpendingAnalysis', (params) => {
    const rec = (params && typeof params === 'object' ? params : {}) as {
      startDate?: string
      endDate?: string
    }
    return requireStore().getSpendingAnalysis({
      startDate: typeof rec.startDate === 'string' && rec.startDate ? rec.startDate : undefined,
      endDate: typeof rec.endDate === 'string' && rec.endDate ? rec.endDate : undefined
    })
  })

  ctx.registerRpc('financials.setTransactionOverride', (params) => {
    const input = requireObj(params, 'financials.setTransactionOverride') as unknown as SetOverrideInput
    const snap = requireStore().setTransactionOverride(input)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.deleteTransactionOverride', (params) => {
    const rec = requireObj(params, 'financials.deleteTransactionOverride')
    const tid = requireStr(rec, 'transactionId')
    const snap = requireStore().deleteTransactionOverride(tid)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.addManualTransaction', (params) => {
    const input = requireObj(params, 'financials.addManualTransaction') as unknown as ManualTransactionInput
    const res = requireStore().addManualTransaction(input)
    notifyChanged()
    return res
  })

  ctx.registerRpc('financials.updateManualTransaction', (params) => {
    const rec = requireObj(params, 'financials.updateManualTransaction')
    const tid = requireStr(rec, 'transactionId')
    const patch = (rec.patch ?? rec) as Partial<ManualTransactionInput>
    const snap = requireStore().updateManualTransaction(tid, patch)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.deleteManualTransaction', (params) => {
    const rec = requireObj(params, 'financials.deleteManualTransaction')
    const tid = requireStr(rec, 'transactionId')
    const snap = requireStore().deleteManualTransaction(tid)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.importRawCsv', (params) => {
    const input = requireObj(params, 'financials.importRawCsv') as unknown as ImportRawCsvInput
    const res = requireStore().importRawCsv(input)
    notifyChanged()
    return res
  })

  ctx.registerRpc('financials.previewGenericCsv', (params) => {
    const rec = requireObj(params, 'financials.previewGenericCsv')
    const contentBase64 = requireStr(rec, 'contentBase64')
    const delimiter = (rec.delimiter === ';' || rec.delimiter === '\t' ? rec.delimiter : ',') as
      | ','
      | ';'
      | '\t'
    const encoding = (rec.encoding === 'windows-1252' ? 'windows-1252' : 'utf-8') as
      | 'utf-8'
      | 'windows-1252'
    const skipRows = typeof rec.skipRows === 'number' ? rec.skipRows : 0
    return previewGenericCsv(Buffer.from(contentBase64, 'base64'), {
      delimiter,
      encoding,
      skipRows
    })
  })

  ctx.registerRpc('financials.importLegacyFiles', (params) => {
    const input = requireObj(params, 'financials.importLegacyFiles') as unknown as ImportLegacyFilesInput
    const res = requireStore().importLegacyFiles(input)
    notifyChanged()
    return res
  })

  ctx.registerRpc('financials.rebuild', () => {
    const snap = requireStore().rebuild()
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.updateSettings', (params) => {
    const patch = requireObj(params, 'financials.updateSettings') as Partial<FinancialsSettings>
    const snap = requireStore().updateSettings(patch)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.upsertCashSnapshot', (params) => {
    const input = requireObj(params, 'financials.upsertCashSnapshot') as unknown as CashSnapshot
    const snap = requireStore().upsertCashSnapshot(input)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.deleteCashSnapshot', (params) => {
    const rec = requireObj(params, 'financials.deleteCashSnapshot')
    const snap = requireStore().deleteCashSnapshot(requireStr(rec, 'account'), requireStr(rec, 'asOf'))
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.upsertHoldingSnapshot', (params) => {
    const input = requireObj(params, 'financials.upsertHoldingSnapshot') as unknown as HoldingSnapshot
    const snap = requireStore().upsertHoldingSnapshot(input)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.deleteHoldingSnapshot', (params) => {
    const rec = requireObj(params, 'financials.deleteHoldingSnapshot')
    const snap = requireStore().deleteHoldingSnapshot(
      requireStr(rec, 'account'),
      requireStr(rec, 'instrument'),
      requireStr(rec, 'asOf')
    )
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.updatePriceSources', (params) => {
    const next = requireObj(params, 'financials.updatePriceSources') as unknown as PriceSourcesConfig
    const snap = requireStore().updatePriceSources(next)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.refreshPrices', async (params) => {
    const rec = (params && typeof params === 'object' ? params : {}) as { mode?: string }
    const mode: 'close' | 'latest' = rec.mode === 'latest' ? 'latest' : 'close'
    try {
      const res = await requireStore().refreshPrices({ mode })
      return res
    } finally {
      notifyChanged()
    }
  })

  ctx.registerRpc('financials.updateRecurringMerchants', (params) => {
    const rec = requireObj(params, 'financials.updateRecurringMerchants')
    const rules = (Array.isArray(rec.rules) ? rec.rules : []) as RecurringMerchantRule[]
    const snap = requireStore().updateRecurringMerchants(rules)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.setSpendingScoreNote', (params) => {
    const rec = requireObj(params, 'financials.setSpendingScoreNote')
    const month = requireStr(rec, 'month')
    const recommendation = typeof rec.recommendation === 'string' ? rec.recommendation : ''
    const note: SpendingScoreNote = { recommendation }
    const snap = requireStore().setSpendingScoreNote(month, note)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.updateNetWorth', (params) => {
    const next = requireObj(params, 'financials.updateNetWorth') as unknown as NetWorthState
    const snap = requireStore().updateNetWorth(next)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.updateProjection', (params) => {
    const next = requireObj(params, 'financials.updateProjection') as unknown as ProjectionState
    const snap = requireStore().updateProjection(next)
    notifyChanged()
    return snap
  })

  ctx.registerRpc('financials.setActiveContext', (params) => {
    const rec = requireObj(params, 'financials.setActiveContext')
    const tabRaw = typeof rec.tab === 'string' && VALID_TABS.has(rec.tab) ? (rec.tab as FinancialsTab) : 'overview'
    const openSheetRaw =
      typeof rec.openSheet === 'string' && VALID_SHEETS.has(rec.openSheet)
        ? (rec.openSheet as FinancialsSheetKind)
        : null
    activeContext = {
      tab: tabRaw,
      subview: typeof rec.subview === 'string' ? rec.subview : null,
      selectedMonth: typeof rec.selectedMonth === 'string' ? rec.selectedMonth : null,
      selectedTransactionId:
        typeof rec.selectedTransactionId === 'string' ? rec.selectedTransactionId : null,
      openSheet: openSheetRaw
    }
    return { ok: true }
  })

  let schedulerInFlight = false
  let disposed = false
  const tickScheduledRefresh = async (): Promise<void> => {
    if (disposed || !store || schedulerInFlight) return
    schedulerInFlight = true
    try {
      const res = await store.runScheduledQuoteRefreshIfDue(new Date())
      if (res.ran && !disposed) {
        notifyChanged()
      }
    } catch {
      // Errors are persisted inside store.refreshPrices; never throw from background timer
    } finally {
      schedulerInFlight = false
    }
  }

  const startupTimer = setTimeout(() => {
    void tickScheduledRefresh()
  }, 2_000)
  startupTimer.unref?.()

  const intervalTimer = setInterval(() => {
    void tickScheduledRefresh()
  }, 60_000)
  intervalTimer.unref?.()

  return () => {
    disposed = true
    clearTimeout(startupTimer)
    clearInterval(intervalTimer)
    if (globalThis.__PIFRAME_FINANCIALS__ === bridge) {
      delete globalThis.__PIFRAME_FINANCIALS__
    }
  }
}
