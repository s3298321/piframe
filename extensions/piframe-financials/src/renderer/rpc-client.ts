/**
 * Typed RPC client wrapper for `piframe-financials` renderer components.
 */

import {
  EVENT_FINANCIALS_CHANGED,
  EXTENSION_ID,
  type CashSnapshot,
  type ExtensionRpcApi,
  type FinancialsActiveContext,
  type FinancialsSettings,
  type FinancialsSnapshot,
  type HoldingSnapshot,
  type ImportLegacyFilesInput,
  type ImportLegacyResult,
  type ImportRawCsvInput,
  type ImportRawCsvResult,
  type ManualTransactionInput,
  type NetWorthState,
  type PriceSourcesConfig,
  type ProjectionState,
  type RecurringMerchantRule,
  type SetOverrideInput,
  type SpendingAnalysisSummary,
  type TransactionQueryFilter,
  type TransactionQueryResult,
  type ValuationSnapshot
} from '../shared/types'

export interface FinancialsRpcClient {
  getSnapshot: (opts?: { todayIso?: string }) => Promise<FinancialsSnapshot>
  getSpendingAnalysis: (range?: {
    startDate?: string
    endDate?: string
  }) => Promise<SpendingAnalysisSummary>
  listTransactions: (filter?: TransactionQueryFilter) => Promise<TransactionQueryResult>
  setTransactionOverride: (input: SetOverrideInput) => Promise<FinancialsSnapshot>
  deleteTransactionOverride: (transactionId: string) => Promise<FinancialsSnapshot>
  addManualTransaction: (
    input: ManualTransactionInput
  ) => Promise<{ transactionId: string; snapshot: FinancialsSnapshot }>
  updateManualTransaction: (
    transactionId: string,
    patch: Partial<ManualTransactionInput>
  ) => Promise<FinancialsSnapshot>
  deleteManualTransaction: (transactionId: string) => Promise<FinancialsSnapshot>
  importRawCsv: (input: ImportRawCsvInput) => Promise<ImportRawCsvResult>
  previewGenericCsv: (input: {
    contentBase64: string
    delimiter: ',' | ';' | '\t'
    encoding: 'utf-8' | 'windows-1252'
    skipRows?: number
  }) => Promise<{ headers: string[]; sampleRows: string[][] }>
  importLegacyFiles: (input: ImportLegacyFilesInput) => Promise<ImportLegacyResult>
  rebuild: () => Promise<FinancialsSnapshot>
  updateSettings: (patch: Partial<FinancialsSettings>) => Promise<FinancialsSnapshot>
  upsertCashSnapshot: (snap: CashSnapshot) => Promise<FinancialsSnapshot>
  deleteCashSnapshot: (account: string, asOf: string) => Promise<FinancialsSnapshot>
  upsertHoldingSnapshot: (snap: HoldingSnapshot) => Promise<FinancialsSnapshot>
  deleteHoldingSnapshot: (
    account: string,
    instrument: string,
    asOf: string
  ) => Promise<FinancialsSnapshot>
  updatePriceSources: (next: PriceSourcesConfig) => Promise<FinancialsSnapshot>
  refreshPrices: (opts?: {
    mode?: 'close' | 'latest'
  }) => Promise<{ valuation: ValuationSnapshot; snapshot: FinancialsSnapshot }>
  updateRecurringMerchants: (rules: RecurringMerchantRule[]) => Promise<FinancialsSnapshot>
  setSpendingScoreNote: (month: string, recommendation: string) => Promise<FinancialsSnapshot>
  updateNetWorth: (next: NetWorthState) => Promise<FinancialsSnapshot>
  updateProjection: (next: ProjectionState) => Promise<FinancialsSnapshot>
  setActiveContext: (ctx: FinancialsActiveContext) => Promise<{ ok: boolean }>
  onChanged: (cb: () => void) => () => void
}

export function createFinancialsRpcClient(rpc: ExtensionRpcApi): FinancialsRpcClient {
  return {
    getSnapshot: (opts) => rpc.call<FinancialsSnapshot>('financials.getSnapshot', opts ?? {}),
    getSpendingAnalysis: (range) =>
      rpc.call<SpendingAnalysisSummary>('financials.getSpendingAnalysis', range ?? {}),
    listTransactions: (filter) =>
      rpc.call<TransactionQueryResult>('financials.listTransactions', filter ?? {}),
    setTransactionOverride: (input) =>
      rpc.call<FinancialsSnapshot>('financials.setTransactionOverride', input),
    deleteTransactionOverride: (transactionId) =>
      rpc.call<FinancialsSnapshot>('financials.deleteTransactionOverride', { transactionId }),
    addManualTransaction: (input) =>
      rpc.call<{ transactionId: string; snapshot: FinancialsSnapshot }>(
        'financials.addManualTransaction',
        input
      ),
    updateManualTransaction: (transactionId, patch) =>
      rpc.call<FinancialsSnapshot>('financials.updateManualTransaction', { transactionId, patch }),
    deleteManualTransaction: (transactionId) =>
      rpc.call<FinancialsSnapshot>('financials.deleteManualTransaction', { transactionId }),
    importRawCsv: (input) => rpc.call<ImportRawCsvResult>('financials.importRawCsv', input),
    previewGenericCsv: (input) =>
      rpc.call<{ headers: string[]; sampleRows: string[][] }>('financials.previewGenericCsv', input),
    importLegacyFiles: (input) =>
      rpc.call<ImportLegacyResult>('financials.importLegacyFiles', input),
    rebuild: () => rpc.call<FinancialsSnapshot>('financials.rebuild', {}),
    updateSettings: (patch) => rpc.call<FinancialsSnapshot>('financials.updateSettings', patch),
    upsertCashSnapshot: (snap) =>
      rpc.call<FinancialsSnapshot>('financials.upsertCashSnapshot', snap),
    deleteCashSnapshot: (account, asOf) =>
      rpc.call<FinancialsSnapshot>('financials.deleteCashSnapshot', { account, asOf }),
    upsertHoldingSnapshot: (snap) =>
      rpc.call<FinancialsSnapshot>('financials.upsertHoldingSnapshot', snap),
    deleteHoldingSnapshot: (account, instrument, asOf) =>
      rpc.call<FinancialsSnapshot>('financials.deleteHoldingSnapshot', {
        account,
        instrument,
        asOf
      }),
    updatePriceSources: (next) =>
      rpc.call<FinancialsSnapshot>('financials.updatePriceSources', next),
    refreshPrices: (opts) =>
      rpc.call<{ valuation: ValuationSnapshot; snapshot: FinancialsSnapshot }>(
        'financials.refreshPrices',
        opts ?? { mode: 'close' }
      ),
    updateRecurringMerchants: (rules) =>
      rpc.call<FinancialsSnapshot>('financials.updateRecurringMerchants', { rules }),
    setSpendingScoreNote: (month, recommendation) =>
      rpc.call<FinancialsSnapshot>('financials.setSpendingScoreNote', { month, recommendation }),
    updateNetWorth: (next) => rpc.call<FinancialsSnapshot>('financials.updateNetWorth', next),
    updateProjection: (next) => rpc.call<FinancialsSnapshot>('financials.updateProjection', next),
    setActiveContext: (ctx) => rpc.call<{ ok: boolean }>('financials.setActiveContext', ctx),
    onChanged: (cb) =>
      rpc.onEvent((ev) => {
        if (ev.extensionId === EXTENSION_ID && ev.event === EVENT_FINANCIALS_CHANGED) {
          cb()
        }
      })
  }
}
