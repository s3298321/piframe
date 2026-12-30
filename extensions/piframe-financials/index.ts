/**
 * Standard Pi extension entry for `piframe-financials`.
 *
 * Bundles `FinancialsStore`, shared pure accounting/valuation engines, and
 * `@piframe/navigation` into a single zero-runtime-dependency ESM bundle
 * (`dist/piframe/pi-extension.mjs`) running identically in `piframe` desktop
 * and vanilla `pi` CLI / TUI.
 */

import path from 'node:path'
import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import {
  FinancialsNotFoundError,
  FinancialsSecurityError,
  FinancialsStore,
  FinancialsValidationError
} from './src/main/store'
import {
  CANONICAL_FLOWS,
  EXTENSION_ID,
  FINANCIALS_TABS,
  type CashSnapshot,
  type FinancialsFlow,
  type FinancialsGlobalBridge,
  type FinancialsNavigationPayload,
  type FinancialsSettings,
  type FinancialsSheetKind,
  type FinancialsTab,
  type HoldingSnapshot,
  type LegacyStateSeed,
  type ManualTransactionInput,
  type NetWorthState,
  type PriceSourcesConfig,
  type ProjectionState,
  type RecurringMerchantRule,
  type SetOverrideInput,
  type TransactionQueryFilter
} from './src/shared/types'
import { computeSpendingAnalysis } from './src/shared/spending'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_FINANCIALS__: FinancialsGlobalBridge | undefined
}

const VALID_TABS = new Set<string>(FINANCIALS_TABS)
const VALID_SHEETS = new Set<string>(['import', 'rules'])

const READ_ANNOTATIONS = { readOnlyHint: true, idempotentHint: true }
const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false }

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function getVaultPath(ctx: PiToolContext): string {
  const bridgePath = globalThis.__PIFRAME_FINANCIALS__?.vaultPath
  if (bridgePath) return bridgePath
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim()) return path.resolve(ctx.cwd)
  return process.cwd()
}

function createStore(ctx: PiToolContext): FinancialsStore {
  return new FinancialsStore(getVaultPath(ctx))
}

function notifyChanged(): void {
  globalThis.__PIFRAME_FINANCIALS__?.notifyChanged()
}

function jsonResult<T>(details: T): PiToolResult<T> {
  return {
    content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
    details
  }
}

function errorResult(err: unknown): PiToolResult<{ error: string; code?: string }> {
  if (
    err instanceof FinancialsValidationError ||
    err instanceof FinancialsNotFoundError ||
    err instanceof FinancialsSecurityError
  ) {
    return {
      content: [{ type: 'text', text: err.message }],
      details: { error: err.message, code: err.code },
      isError: true
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: msg }],
    details: { error: msg },
    isError: true
  }
}

function wrapTool<TParams = Record<string, unknown>, TDetails = unknown>(config: {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, unknown>
  annotations: NonNullable<PiToolDefinition['annotations']>
  handler: (params: TParams, ctx: PiToolContext) => TDetails | Promise<TDetails>
}): PiToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    promptSnippet: config.promptSnippet,
    parameters: config.parameters,
    annotations: { ...config.annotations },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const result = await config.handler(params, ctx)
        return jsonResult(result)
      } catch (err) {
        return errorResult(err) as unknown as PiToolResult<TDetails>
      }
    }
  }
}

function createNavigateTool(): PiToolDefinition {
  return createWorkspaceNavigationTool<
    Record<string, unknown>,
    'navigate',
    FinancialsNavigationPayload,
    FinancialsNavigationPayload
  >({
    name: 'financials_navigate',
    label: 'Navigate Financials Workspace',
    description:
      'Open the Financials workspace in piframe and switch to a tab (overview, spending, net-worth, portfolio, ledger), optional subview, month, transaction, or sheet (import, rules).',
    promptSnippet: 'Open the Financials workspace to a specific tab, month, or sheet',
    parameters: {
      type: 'object',
      properties: {
        tab: { type: 'string', enum: [...FINANCIALS_TABS], description: 'Target workspace tab.' },
        subview: { type: ['string', 'null'], description: 'Optional subview within the tab.' },
        month: { type: ['string', 'null'], description: 'Optional YYYY-MM month to highlight.' },
        transactionId: { type: ['string', 'null'], description: 'Optional transaction ID to focus.' },
        sheet: { type: ['string', 'null'], enum: ['import', 'rules', null], description: 'Optional sheet to open.' }
      },
      additionalProperties: false
    },
    extensionId: EXTENSION_ID,
    workspaceId: 'financials',
    extensionLabel: 'Financials',
    prepare(params) {
      const rec = asRecord(params)
      if (rec.tab !== undefined && (typeof rec.tab !== 'string' || !VALID_TABS.has(rec.tab))) {
        return {
          ok: false,
          error: `Invalid tab "${String(rec.tab)}". Expected one of: ${FINANCIALS_TABS.join(', ')}.`
        }
      }
      if (
        rec.sheet !== undefined &&
        rec.sheet !== null &&
        (typeof rec.sheet !== 'string' || !VALID_SHEETS.has(rec.sheet))
      ) {
        return { ok: false, error: `Invalid sheet "${String(rec.sheet)}". Expected "import", "rules", or null.` }
      }
      const payload: FinancialsNavigationPayload = {
        ...(typeof rec.tab === 'string' ? { tab: rec.tab as FinancialsTab } : {}),
        ...(rec.subview !== undefined ? { subview: rec.subview as string | null } : {}),
        ...(rec.month !== undefined ? { month: rec.month as string | null } : {}),
        ...(rec.transactionId !== undefined ? { transactionId: rec.transactionId as string | null } : {}),
        ...(rec.sheet !== undefined ? { sheet: rec.sheet as FinancialsSheetKind } : {})
      }
      return { ok: true, action: 'navigate', payload, details: payload }
    }
  })
}

export function createFinancialsTools(): PiToolDefinition[] {
  return [
    // 1. Active Context
    wrapTool({
      name: 'financials_get_active_context',
      label: 'Get Financials Active Context',
      description:
        'Return the currently open tab, subview, selected month, transaction, or sheet in the Financials desktop UI (or { mode: "cli" } when running in standalone Pi CLI).',
      promptSnippet: 'Inspect what the user is currently viewing in Financials',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ANNOTATIONS,
      handler() {
        const bridge = globalThis.__PIFRAME_FINANCIALS__
        if (!bridge) return { mode: 'cli' }
        return { mode: 'desktop', ...bridge.getActiveContext() }
      }
    }),

    // 2. Overview
    wrapTool({
      name: 'financials_get_overview',
      label: 'Get Financials Overview',
      description:
        'Return cash-flow KPIs, monthly income/spending/residual breakdown, YoY comparable periods, and ranked spending categories.',
      promptSnippet: 'Get cash-flow overview, monthly table, and category totals',
      parameters: {
        type: 'object',
        properties: {
          todayIso: { type: 'string', description: 'Optional YYYY-MM-DD reference date.' }
        },
        additionalProperties: false
      },
      annotations: READ_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const snap = createStore(ctx).getSnapshot(
          typeof rec.todayIso === 'string' ? { todayIso: rec.todayIso } : undefined
        )
        return {
          initialized: snap.initialized,
          baseCurrency: snap.baseCurrency,
          overview: snap.overview,
          monthly: snap.monthly,
          categories: snap.categories,
          reviewQueueCount: snap.reviewQueue.length
        }
      }
    }),

    // 3. Spending Analysis
    wrapTool({
      name: 'financials_get_spending_analysis',
      label: 'Get Spending Analysis',
      description:
        'Return refund-adjusted Necessities / Justifiable / Unjustifiable spending totals, monthly series, ranked reduction targets, refund attribution audit, and recurring merchants.',
      promptSnippet: 'Analyze green/yellow/red spending, reduction targets, and refunds',
      parameters: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'Optional inclusive start date (YYYY-MM-DD).' },
          endDate: { type: 'string', description: 'Optional inclusive end date (YYYY-MM-DD).' }
        },
        additionalProperties: false
      },
      annotations: READ_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const store = createStore(ctx)
        const snap = store.getSnapshot()
        const startDate = typeof rec.startDate === 'string' ? rec.startDate : undefined
        const endDate = typeof rec.endDate === 'string' ? rec.endDate : undefined
        const analysis =
          startDate || endDate
            ? computeSpendingAnalysis(
                store.listTransactions({ limit: 100000 }).items,
                snap.settings,
                { startDate, endDate }
              )
            : snap.spendingAnalysis
        return {
          baseCurrency: snap.baseCurrency,
          spendingAnalysis: analysis,
          recurringMerchants: snap.recurringMerchants
        }
      }
    }),

    // 4. Spending Scores
    wrapTool({
      name: 'financials_get_spending_scores',
      label: 'Get Monthly Spending Scores',
      description:
        'Return every month’s /10 Spending Score, red/yellow totals, statement coverage status, category drivers, and next-month recommendations.',
      promptSnippet: 'Read monthly /10 spending scores, coverage, and recommendations',
      parameters: {
        type: 'object',
        properties: {
          todayIso: { type: 'string', description: 'Optional YYYY-MM-DD reference date.' }
        },
        additionalProperties: false
      },
      annotations: READ_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const snap = createStore(ctx).getSnapshot(
          typeof rec.todayIso === 'string' ? { todayIso: rec.todayIso } : undefined
        )
        return {
          baseCurrency: snap.baseCurrency,
          weights: snap.settings.spendingScore,
          scores: snap.spendingScores
        }
      }
    }),

    // 5. Net Worth
    wrapTool({
      name: 'financials_get_net_worth',
      label: 'Get Net Worth Balance Sheet',
      description:
        'Return the partial balance sheet (cash, portfolio holdings, retirement, extra assets, properties/mortgages, debts, non-cash items, and any Pending inputs / FX warnings).',
      promptSnippet: 'Inspect current tracked Net Worth, properties, and debts',
      parameters: {
        type: 'object',
        properties: {
          todayIso: { type: 'string', description: 'Optional YYYY-MM-DD reference date.' }
        },
        additionalProperties: false
      },
      annotations: READ_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const snap = createStore(ctx).getSnapshot(
          typeof rec.todayIso === 'string' ? { todayIso: rec.todayIso } : undefined
        )
        return {
          netWorth: snap.netWorth,
          netWorthState: snap.netWorthState
        }
      }
    }),

    // 6. Projection
    wrapTool({
      name: 'financials_get_projection',
      label: 'Get Projected Net Worth',
      description:
        'Return the multi-month Projected Net Worth scenario assumptions, stability checks, month-by-month cash/debt/wealth roll-forwards, and actual-vs-target checks.',
      promptSnippet: 'Inspect the 12-month Net Worth projection and actuals vs targets',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ANNOTATIONS,
      handler(_params, ctx) {
        const snap = createStore(ctx).getSnapshot()
        return {
          projection: snap.projection,
          projectionState: snap.projectionState
        }
      }
    }),

    // 7. Portfolio
    wrapTool({
      name: 'financials_get_portfolio',
      label: 'Get Portfolio & Valuation',
      description:
        'Return confirmed and inferred holdings, latest live Valuation with FX/split/staleness flags, recorded cash balances, realized P&L control checks, and CFD reconciliation.',
      promptSnippet: 'Inspect portfolio valuation, holdings, realized P&L, and CFD audit',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ANNOTATIONS,
      handler(_params, ctx) {
        const snap = createStore(ctx).getSnapshot()
        return {
          valuation: snap.valuation,
          inferredPositions: snap.inferredPositions,
          holdingSnapshots: snap.holdingSnapshots,
          cashSnapshots: snap.cashSnapshots,
          priceSources: snap.priceSources,
          investmentControls: snap.investmentControls,
          cfdReconciliation: snap.cfdReconciliation
        }
      }
    }),

    // 8. List Transactions & Review Queue
    wrapTool({
      name: 'financials_list_transactions',
      label: 'List Transactions',
      description:
        'Search and filter canonical cash transactions (by search text, account, flow, category, spending group, date range, or reviewOnly).',
      promptSnippet: 'Search or filter cash transactions and review queue items',
      parameters: {
        type: 'object',
        properties: {
          search: { type: 'string' },
          account: { type: 'string' },
          flow: { type: 'string', enum: ['all', ...CANONICAL_FLOWS] },
          category: { type: 'string' },
          group: { type: 'string', enum: ['all', 'Necessities', 'Justifiable', 'Unjustifiable'] },
          startDate: { type: 'string' },
          endDate: { type: 'string' },
          reviewOnly: { type: 'boolean' },
          offset: { type: 'number' },
          limit: { type: 'number' }
        },
        additionalProperties: false
      },
      annotations: READ_ANNOTATIONS,
      handler(params, ctx) {
        return createStore(ctx).listTransactions(params as TransactionQueryFilter)
      }
    }),

    // 9. Classify Transaction(s) (batch-friendly)
    wrapTool({
      name: 'financials_classify_transaction',
      label: 'Classify Transaction(s)',
      description:
        'Set durable Flow, Category, Note, resolved status, or baseAmountMinorOverride in overrides.csv for one or multiple transaction IDs.',
      promptSnippet: 'Classify or annotate one or more transactions durably by ID',
      parameters: {
        type: 'object',
        properties: {
          transactionId: { type: 'string', description: 'Single transaction ID (or use updates[] for batch).' },
          flow: { type: 'string', enum: ['', ...CANONICAL_FLOWS] },
          category: { type: 'string' },
          note: { type: 'string' },
          resolved: { type: 'boolean' },
          baseAmountMinorOverride: { type: ['number', 'null'] },
          updates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                transactionId: { type: 'string' },
                flow: { type: 'string', enum: ['', ...CANONICAL_FLOWS] },
                category: { type: 'string' },
                note: { type: 'string' },
                resolved: { type: 'boolean' },
                baseAmountMinorOverride: { type: ['number', 'null'] }
              },
              required: ['transactionId'],
              additionalProperties: false
            }
          }
        },
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const store = createStore(ctx)
        const updates: SetOverrideInput[] = Array.isArray(rec.updates)
          ? (rec.updates as SetOverrideInput[])
          : typeof rec.transactionId === 'string'
            ? [
                {
                  transactionId: rec.transactionId,
                  flow: rec.flow as FinancialsFlow | '' | undefined,
                  category: typeof rec.category === 'string' ? rec.category : undefined,
                  note: typeof rec.note === 'string' ? rec.note : undefined,
                  resolved: typeof rec.resolved === 'boolean' ? rec.resolved : undefined,
                  baseAmountMinorOverride:
                    typeof rec.baseAmountMinorOverride === 'number' || rec.baseAmountMinorOverride === null
                      ? (rec.baseAmountMinorOverride as number | null)
                      : undefined
                }
              ]
            : []
        if (updates.length === 0) {
          throw new FinancialsValidationError('Provide transactionId or non-empty updates[].')
        }
        let snap = store.getSnapshot()
        for (const u of updates) {
          snap = store.setTransactionOverride(u)
        }
        notifyChanged()
        return {
          updatedCount: updates.length,
          remainingReviewCount: snap.reviewQueue.length
        }
      }
    }),

    // 10. Add Manual Transaction
    wrapTool({
      name: 'financials_add_manual_transaction',
      label: 'Add Manual Transaction',
      description: 'Record a manual cash transaction in state/manual-transactions.csv and rebuild.',
      promptSnippet: 'Log a manual transaction not present in bank exports',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          operationDate: { type: 'string' },
          account: { type: 'string' },
          bank: { type: 'string' },
          description: { type: 'string' },
          amountMinor: { type: 'number', description: 'Signed integer cents (negative = outflow, positive = inflow).' },
          currency: { type: 'string' },
          baseAmountMinor: { type: ['number', 'null'] },
          flow: { type: 'string', enum: [...CANONICAL_FLOWS] },
          category: { type: 'string' },
          note: { type: 'string' }
        },
        required: ['date', 'account', 'description', 'amountMinor', 'currency', 'flow', 'category'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const res = createStore(ctx).addManualTransaction(params as unknown as ManualTransactionInput)
        notifyChanged()
        return { transactionId: res.transactionId, totalTransactionCount: res.snapshot.totalTransactionCount }
      }
    }),

    // 11. Import CSV from disk
    wrapTool({
      name: 'financials_import_csv',
      label: 'Import Bank CSV',
      description:
        'Import a raw bank CSV file from disk (read-only copy into raw/YYYY-MM-DD/) using auto-detected CE/Revolut/CFD adapters or a saved Generic CSV profile.',
      promptSnippet: 'Archive and ingest a raw bank CSV statement',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Local path to the CSV export file.' },
          batchDate: { type: 'string', description: 'Optional YYYY-MM-DD subfolder name.' },
          adapter: {
            type: 'string',
            enum: ['auto', 'caisse-epargne-fr', 'revolut-consolidated-fr', 'revolut-cfd-statement', 'generic-csv']
          },
          profileId: { type: 'string', description: 'Required when adapter is generic-csv.' },
          accountOverride: { type: 'string' }
        },
        required: ['filePath'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        if (typeof rec.filePath !== 'string' || !rec.filePath.trim()) {
          throw new FinancialsValidationError('filePath is required')
        }
        const res = createStore(ctx).importRawCsvFromDisk(rec.filePath, {
          batchDate: typeof rec.batchDate === 'string' ? rec.batchDate : undefined,
          adapter: typeof rec.adapter === 'string' ? (rec.adapter as 'auto') : undefined,
          profileId: typeof rec.profileId === 'string' ? rec.profileId : undefined,
          accountOverride: typeof rec.accountOverride === 'string' ? rec.accountOverride : undefined
        })
        notifyChanged()
        return {
          archivedPath: res.archivedPath,
          adapter: res.adapter,
          addedTransactions: res.addedTransactions,
          deduplicatedTransactions: res.deduplicatedTransactions,
          addedInvestmentEvents: res.addedInvestmentEvents,
          learnedOverridesCount: res.learnedOverridesCount,
          reviewQueueCount: res.snapshot.reviewQueue.length
        }
      }
    }),

    // 12. Import Legacy finance-tracker folder
    wrapTool({
      name: 'financials_import_legacy_folder',
      label: 'Import Legacy Finance Tracker Folder',
      description:
        'Migrate an existing finance-tracker directory (raw/, config/, optional data/latest-quotes.json and state seeds) into this vault.',
      promptSnippet: 'Migrate an existing finance-tracker folder into Financials',
      parameters: {
        type: 'object',
        properties: {
          folderPath: { type: 'string', description: 'Local path to the legacy finance-tracker directory.' },
          seed: { type: 'object', description: 'Optional { netWorth, projection, spendingScores } seed object.' }
        },
        required: ['folderPath'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        if (typeof rec.folderPath !== 'string' || !rec.folderPath.trim()) {
          throw new FinancialsValidationError('folderPath is required')
        }
        const res = createStore(ctx).importLegacyFolderFromDisk(
          rec.folderPath,
          rec.seed as LegacyStateSeed | undefined
        )
        notifyChanged()
        return {
          importedRawFiles: res.importedRawFiles,
          importedOverrides: res.importedOverrides,
          importedCashSnapshots: res.importedCashSnapshots,
          importedHoldingSnapshots: res.importedHoldingSnapshots,
          importedQuotes: res.importedQuotes,
          totalTransactionCount: res.snapshot.totalTransactionCount
        }
      }
    }),

    // 13. Set Spending Score Note
    wrapTool({
      name: 'financials_set_spending_score_note',
      label: 'Set Spending Score Recommendation',
      description: 'Write or update the tailored next-month recommendation note for a YYYY-MM row in Spending Score.',
      promptSnippet: 'Save a monthly Spending Score recommendation',
      parameters: {
        type: 'object',
        properties: {
          month: { type: 'string', description: 'YYYY-MM' },
          recommendation: { type: 'string' }
        },
        required: ['month', 'recommendation'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        createStore(ctx).setSpendingScoreNote(String(rec.month ?? ''), {
          recommendation: String(rec.recommendation ?? '')
        })
        notifyChanged()
        return { ok: true, month: rec.month }
      }
    }),

    // 14. Upsert Cash Snapshot
    wrapTool({
      name: 'financials_upsert_cash_snapshot',
      label: 'Upsert Cash Snapshot',
      description: 'Record a dated user-confirmed cash balance for an account in config/cash-snapshots.csv.',
      promptSnippet: 'Record a dated user-confirmed bank or broker cash balance',
      parameters: {
        type: 'object',
        properties: {
          asOf: { type: 'string', description: 'YYYY-MM-DD' },
          account: { type: 'string' },
          currency: { type: 'string' },
          balance: { type: 'number' },
          source: { type: 'string' }
        },
        required: ['asOf', 'account', 'currency', 'balance'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const snap = createStore(ctx).upsertCashSnapshot(params as unknown as CashSnapshot)
        notifyChanged()
        return { valuationCash: snap.valuation.cash, recordedCashBase: snap.valuation.recordedCashBase }
      }
    }),

    // 15. Upsert Holding Snapshot
    wrapTool({
      name: 'financials_upsert_holding_snapshot',
      label: 'Upsert Holding Snapshot',
      description: 'Record a dated user-confirmed holding quantity in config/holdings-snapshots.csv (units=0 marks position closed).',
      promptSnippet: 'Record a dated user-confirmed investment position',
      parameters: {
        type: 'object',
        properties: {
          asOf: { type: 'string', description: 'YYYY-MM-DD' },
          account: { type: 'string' },
          instrument: { type: 'string' },
          units: { type: 'number' },
          costBasisBase: { type: ['number', 'null'] },
          source: { type: 'string' }
        },
        required: ['asOf', 'account', 'instrument', 'units'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const snap = createStore(ctx).upsertHoldingSnapshot(params as unknown as HoldingSnapshot)
        notifyChanged()
        return { holdingsCount: snap.valuation.totalHoldingsCount, holdingsValuedBase: snap.valuation.holdingsValuedBase }
      }
    }),

    // 16. Refresh Prices
    wrapTool({
      name: 'financials_refresh_prices',
      label: 'Refresh Market Quotes',
      description:
        'Fetch on-demand public quotes (Yahoo Finance, CoinGecko, ECB FX) in "close" or "latest" mode, archive valuation history, and return any staleness/split/FX warnings.',
      promptSnippet: 'Refresh live market quotes and portfolio valuation',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['close', 'latest'], description: 'Defaults to "close".' }
        },
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      async handler(params, ctx) {
        const rec = asRecord(params)
        const mode: 'close' | 'latest' = rec.mode === 'latest' ? 'latest' : 'close'
        const res = await createStore(ctx).refreshPrices({ mode })
        notifyChanged()
        return { valuation: res.valuation }
      }
    }),

    // 17. Update Net Worth
    wrapTool({
      name: 'financials_update_net_worth',
      label: 'Update Net Worth State',
      description: 'Save updated properties, closing/mortgage ledger entries, or additional assets/debts/non-cash items in state/net-worth.json.',
      promptSnippet: 'Update Net Worth properties, mortgage ledger, or additional accounts',
      parameters: {
        type: 'object',
        properties: {
          properties: { type: 'array' },
          additionalAccounts: { type: 'array' }
        },
        required: ['properties', 'additionalAccounts'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const snap = createStore(ctx).updateNetWorth(params as unknown as NetWorthState)
        notifyChanged()
        return { netWorth: snap.netWorth }
      }
    }),

    // 18. Update Projection
    wrapTool({
      name: 'financials_update_projection',
      label: 'Update Projected Net Worth',
      description: 'Save updated projection assumptions, loans, provisions, monthly overrides, or actual monthly investments in state/projection.json.',
      promptSnippet: 'Update the 12-month Net Worth projection scenario or actuals',
      parameters: {
        type: 'object',
        properties: {
          projectionState: { type: 'object' }
        },
        required: ['projectionState'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const snap = createStore(ctx).updateProjection(rec.projectionState as ProjectionState)
        notifyChanged()
        return { projection: snap.projection }
      }
    }),

    // 19. Update Rules & Config
    wrapTool({
      name: 'financials_update_rules',
      label: 'Update Financial Rules & Config',
      description:
        'Patch settings.json (merchantRules, spendingGroups, spendingScore, csvProfiles, manualRefundLinks, reportStart/reportEnd), price-sources.json, and/or recurring-merchants.json.',
      promptSnippet: 'Update classification rules, CSV profiles, price sources, or recurring merchants',
      parameters: {
        type: 'object',
        properties: {
          settingsPatch: { type: 'object' },
          priceSources: { type: 'object' },
          recurringMerchants: { type: 'array' }
        },
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params)
        const store = createStore(ctx)
        let snap = store.getSnapshot()
        if (rec.settingsPatch && typeof rec.settingsPatch === 'object') {
          snap = store.updateSettings(rec.settingsPatch as Partial<FinancialsSettings>)
        }
        if (rec.priceSources && typeof rec.priceSources === 'object') {
          snap = store.updatePriceSources(rec.priceSources as PriceSourcesConfig)
        }
        if (Array.isArray(rec.recurringMerchants)) {
          snap = store.updateRecurringMerchants(rec.recurringMerchants as RecurringMerchantRule[])
        }
        notifyChanged()
        return {
          baseCurrency: snap.baseCurrency,
          reviewQueueCount: snap.reviewQueue.length,
          csvProfileCount: snap.settings.csvProfiles.length
        }
      }
    }),

    // 20. Navigate Workspace
    createNavigateTool()
  ]
}

export default function piframeFinancialsExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createFinancialsTools()) {
      pi.registerTool(tool)
    }
  }
}
