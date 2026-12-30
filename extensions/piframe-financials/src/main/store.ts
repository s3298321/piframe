/**
 * Atomic plain-file store for `piframe-financials` shared by Electron Main RPCs
 * and the zero-dependency Pi CLI extension.
 *
 * All data resides under `<vault>/.pi/piframe-extension-data/piframe-financials/`
 * (created lazily on first write). Every write is atomic (temp file + rename)
 * and path-confined with canonical `realpath` checks blocking traversal and
 * escaping symlinks.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseCsvObjects, serializeCsv } from '../shared/csv'
import {
  computeImportTimeLearnedOverrides,
  computeOverviewAndMonthly,
  reconcileLedger
} from '../shared/ledger'
import { formatIsoDate, isValidIsoDate, parseNumberFlexible } from '../shared/money'
import { netWorthFallbackSafe } from './store-helpers'
import { computeNetWorth } from '../shared/net-worth'
import {
  detectCsvAdapter,
  parseRawBankFile,
  type ParsedRawFileResult
} from '../shared/parsers'
import {
  buildInvestmentControlChecks,
  mergeHoldings,
  reconcileCfdSupplement,
  reconstructPositions
} from '../shared/portfolio'
import { computeProjection } from '../shared/projection'
import {
  computeRecurringMerchants,
  computeSpendingAnalysis,
  computeSpendingScores,
  resolveSpendingGroup
} from '../shared/spending'
import {
  CANONICAL_FLOWS,
  FINANCIALS_REL_ROOT,
  createDefaultNetWorthState,
  createDefaultPriceSources,
  createDefaultProjectionState,
  createDefaultQuoteRefreshStatus,
  createDefaultSettings,
  type CashSnapshot,
  type CashTransaction,
  type CfdClosedTrade,
  type CfdFee,
  type CsvAdapterId,
  type FinancialsFlow,
  type FinancialsSettings,
  type FinancialsSnapshot,
  type HoldingSnapshot,
  type ImportLegacyFilesInput,
  type ImportLegacyResult,
  type ImportRawCsvInput,
  type ImportRawCsvResult,
  type LatestQuotesFile,
  type LegacyStateSeed,
  type ManualTransactionInput,
  type NetWorthState,
  type PriceSourcesConfig,
  type ProjectionState,
  type QuoteRefreshStatus,
  type RecurringMerchantRule,
  type SetOverrideInput,
  type SpendingAnalysisSummary,
  type SpendingScoreNote,
  type TransactionOverride,
  type TransactionQueryFilter,
  type TransactionQueryResult,
  type ValuationSnapshot
} from '../shared/types'
import {
  isScheduledQuoteRefreshDue,
  isValidScheduleTime,
  isValidTimeZone
} from '../shared/schedule'
import { valuePortfolio } from '../shared/valuation'
import { fetchLiveQuotes, type HttpGetFn } from './price-fetcher'

export class FinancialsValidationError extends Error {
  readonly code = 'EVALIDATION' as const
  constructor(message: string) {
    super(message)
    this.name = 'FinancialsValidationError'
  }
}

export class FinancialsNotFoundError extends Error {
  readonly code = 'ENOTFOUND' as const
  constructor(message: string) {
    super(message)
    this.name = 'FinancialsNotFoundError'
  }
}

export class FinancialsSecurityError extends Error {
  readonly code = 'ESECURITY' as const
  constructor(message: string) {
    super(message)
    this.name = 'FinancialsSecurityError'
  }
}

const VALID_FLOW_SET = new Set<string>(CANONICAL_FLOWS)

interface RawFileMetaRecord {
  adapter: CsvAdapterId
  profileId?: string
  accountOverride?: string
}

function assertSafeFilenameSegment(name: string, label: string): string {
  const trimmed = name.trim()
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new FinancialsSecurityError(`Unsafe ${label}: "${name}"`)
  }
  return trimmed
}

function assertSafeRelativePosixPath(relPath: string): string {
  if (!relPath || relPath.includes('\0') || relPath.startsWith('/') || relPath.startsWith('\\')) {
    throw new FinancialsSecurityError(`Unsafe relative path: "${relPath}"`)
  }
  const normalized = relPath.replaceAll('\\', '/')
  const parts = normalized.split('/').filter((p) => p.length > 0)
  if (parts.length === 0) {
    throw new FinancialsSecurityError(`Empty relative path: "${relPath}"`)
  }
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new FinancialsSecurityError(`Path traversal blocked: "${relPath}"`)
    }
  }
  return parts.join('/')
}

function resolveClosestExistingAncestor(targetPath: string): string {
  let cur = path.resolve(targetPath)
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return cur
}

function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const ancestor = resolveClosestExistingAncestor(resolved)
  const realAncestor = fs.realpathSync(ancestor)
  const tail = path.relative(ancestor, resolved)
  return tail ? path.join(realAncestor, tail) : realAncestor
}

function assertFiniteNumber(value: unknown, label: string): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) {
    throw new FinancialsValidationError(`Invalid ${label}: expected a finite number`)
  }
  return num
}

function assertPathContained(vaultPath: string, rootDir: string, targetPath: string): string {
  const resolvedVault = path.resolve(vaultPath)
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)

  // Lexical checks: target must be inside rootDir and rootDir inside vaultPath
  const relFromRoot = path.relative(resolvedRoot, resolvedTarget)
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new FinancialsSecurityError(`Path escapes financials store root: "${targetPath}"`)
  }
  const relFromVault = path.relative(resolvedVault, resolvedTarget)
  if (relFromVault.startsWith('..') || path.isAbsolute(relFromVault)) {
    throw new FinancialsSecurityError(`Path escapes vault root: "${targetPath}"`)
  }

  // Canonicalize vault root (must exist or resolve closest ancestor)
  const realVault = fs.existsSync(resolvedVault)
    ? fs.realpathSync(resolvedVault)
    : canonicalizePath(resolvedVault)

  // Walk EVERY existing component from vaultPath down to targetPath (catches pre-init .pi symlink escapes)
  const vaultSegments = relFromVault ? relFromVault.split(path.sep) : []
  let probe = resolvedVault
  for (const seg of vaultSegments) {
    probe = path.join(probe, seg)
    if (fs.existsSync(probe)) {
      const stat = fs.lstatSync(probe)
      if (stat.isSymbolicLink()) {
        const realProbe = fs.realpathSync(probe)
        const relProbeToVault = path.relative(realVault, realProbe)
        if (relProbeToVault.startsWith('..') || path.isAbsolute(relProbeToVault)) {
          throw new FinancialsSecurityError(`Escaping symlink blocked: "${probe}"`)
        }
      }
    }
  }

  // Canonical target must remain inside canonical vault and canonical rootDir
  const canonicalTarget = canonicalizePath(resolvedTarget)
  const relCanonVault = path.relative(realVault, canonicalTarget)
  if (relCanonVault.startsWith('..') || path.isAbsolute(relCanonVault)) {
    throw new FinancialsSecurityError(`Symlink escape detected for path: "${targetPath}"`)
  }

  if (fs.existsSync(resolvedRoot)) {
    const realRoot = fs.realpathSync(resolvedRoot)
    const relCanonRoot = path.relative(realRoot, canonicalTarget)
    if (relCanonRoot.startsWith('..') || path.isAbsolute(relCanonRoot)) {
      throw new FinancialsSecurityError(`Symlink escape detected for path: "${targetPath}"`)
    }
  }

  return resolvedTarget
}

function writeAtomicBytes(
  vaultPath: string,
  rootDir: string,
  targetPath: string,
  data: Uint8Array | string
): void {
  const safePath = assertPathContained(vaultPath, rootDir, targetPath)
  const parent = path.dirname(safePath)
  assertPathContained(vaultPath, rootDir, parent)
  fs.mkdirSync(parent, { recursive: true })
  const tmpPath = `${safePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, safePath)
}

function writeAtomicJson(
  vaultPath: string,
  rootDir: string,
  targetPath: string,
  value: unknown
): void {
  writeAtomicBytes(vaultPath, rootDir, targetPath, `${JSON.stringify(value, null, 2)}\n`)
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  const text = fs.readFileSync(filePath, 'utf-8')
  return JSON.parse(text) as T
}

function walkCsvFiles(baseDir: string, currentDir = baseDir): string[] {
  if (!fs.existsSync(currentDir)) return []
  const out: string[] = []
  const entries = fs.readdirSync(currentDir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(currentDir, entry.name)
    if (entry.isSymbolicLink()) {
      const realFull = fs.realpathSync(full)
      const realBase = fs.realpathSync(baseDir)
      const rel = path.relative(realBase, realFull)
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new FinancialsSecurityError(`Escaping symlink inside raw/: "${full}"`)
      }
    }
    if (entry.isDirectory()) {
      out.push(...walkCsvFiles(baseDir, full))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.csv')) {
      out.push(path.relative(baseDir, full).split(path.sep).join('/'))
    }
  }
  return out
}

export class FinancialsStore {
  readonly vaultPath: string
  readonly rootDir: string
  private readonly httpGet?: HttpGetFn

  constructor(vaultPath: string, httpGet?: HttpGetFn) {
    if (!vaultPath || !vaultPath.trim()) {
      throw new FinancialsValidationError('vaultPath is required')
    }
    this.vaultPath = path.resolve(vaultPath)
    this.rootDir = path.join(this.vaultPath, ...FINANCIALS_REL_ROOT.split('/'))
    this.httpGet = httpGet
  }

  isInitialized(): boolean {
    return (
      fs.existsSync(path.join(this.rootDir, 'raw')) ||
      fs.existsSync(path.join(this.rootDir, 'config')) ||
      fs.existsSync(path.join(this.rootDir, 'state'))
    )
  }

  private configPath(name: string): string {
    return path.join(this.rootDir, 'config', name)
  }

  private statePath(name: string): string {
    return path.join(this.rootDir, 'state', name)
  }

  private derivedPath(name: string): string {
    return path.join(this.rootDir, 'derived', name)
  }

  private rawPath(...segments: string[]): string {
    return path.join(this.rootDir, 'raw', ...segments)
  }

  // ---------------------------------------------------------------------------
  // Config & State Readers
  // ---------------------------------------------------------------------------

  readSettings(): FinancialsSettings {
    const defaults = createDefaultSettings()
    const raw = readJsonIfExists<Partial<FinancialsSettings>>(this.configPath('settings.json'))
    if (!raw) return defaults
    return {
      ...defaults,
      ...raw,
      categories:
        Array.isArray(raw.categories) && raw.categories.length > 0
          ? Array.from(
              new Set(
                raw.categories
                  .map((c) => (typeof c === 'string' ? c.trim() : ''))
                  .filter(Boolean)
              )
            )
          : defaults.categories,
      quoteRefreshSchedule: {
        ...defaults.quoteRefreshSchedule,
        ...(raw.quoteRefreshSchedule ?? {})
      },
      spendingGroups: { ...defaults.spendingGroups, ...(raw.spendingGroups ?? {}) },
      spendingScore: { ...defaults.spendingScore, ...(raw.spendingScore ?? {}) },
      reviewRules: { ...defaults.reviewRules, ...(raw.reviewRules ?? {}) },
      sourceCategoryMap: raw.sourceCategoryMap ?? defaults.sourceCategoryMap,
      merchantRules: raw.merchantRules ?? defaults.merchantRules,
      accountRules: raw.accountRules ?? defaults.accountRules,
      rebatePairs: raw.rebatePairs ?? defaults.rebatePairs,
      employerReimbursementRules: raw.employerReimbursementRules ?? defaults.employerReimbursementRules,
      manualRefundLinks: raw.manualRefundLinks ?? defaults.manualRefundLinks,
      accounts: raw.accounts ?? defaults.accounts,
      csvProfiles: raw.csvProfiles ?? defaults.csvProfiles
    }
  }

  readOverrides(): TransactionOverride[] {
    const file = this.configPath('overrides.csv')
    if (!fs.existsSync(file)) return []
    const rows = parseCsvObjects(fs.readFileSync(file, 'utf-8'))
    return rows
      .filter((r) => (r.transaction_id ?? '').trim().length > 0)
      .map((r) => {
        const flowRaw = (r.flow ?? '').trim()
        const flow = VALID_FLOW_SET.has(flowRaw) ? (flowRaw as FinancialsFlow) : ''
        const baseOverrideRaw = (r.base_amount_minor ?? '').trim()
        return {
          transactionId: r.transaction_id.trim(),
          flow,
          category: (r.category ?? '').trim(),
          note: r.note ?? '',
          resolved: (r.resolved ?? '').trim().toLowerCase() === 'true' || (r.resolved ?? '').trim() === '1',
          baseAmountMinorOverride:
            baseOverrideRaw !== '' && Number.isFinite(Number(baseOverrideRaw))
              ? Math.round(Number(baseOverrideRaw))
              : null
        }
      })
  }

  private writeOverrides(overrides: TransactionOverride[]): void {
    const csv = serializeCsv(
      ['transaction_id', 'flow', 'category', 'note', 'resolved', 'base_amount_minor'],
      overrides.map((o) => ({
        transaction_id: o.transactionId,
        flow: o.flow,
        category: o.category,
        note: o.note,
        resolved: o.resolved ? 'true' : '',
        base_amount_minor:
          o.baseAmountMinorOverride !== undefined && o.baseAmountMinorOverride !== null
            ? String(o.baseAmountMinorOverride)
            : ''
      }))
    )
    writeAtomicBytes(this.vaultPath, this.rootDir, this.configPath('overrides.csv'), csv)
  }

  readCashSnapshots(): CashSnapshot[] {
    const file = this.configPath('cash-snapshots.csv')
    if (!fs.existsSync(file)) return []
    const rows = parseCsvObjects(fs.readFileSync(file, 'utf-8'))
    return rows
      .filter((r) => (r.account ?? '').trim().length > 0)
      .map((r) => ({
        asOf: (r.as_of ?? '').trim(),
        account: r.account.trim(),
        currency: ((r.currency ?? 'EUR').trim() || 'EUR').toUpperCase(),
        balance: parseNumberFlexible(r.balance ?? '0'),
        source: (r.source ?? '').trim()
      }))
  }

  private writeCashSnapshots(snapshots: CashSnapshot[]): void {
    const csv = serializeCsv(
      ['as_of', 'account', 'currency', 'balance', 'source'],
      snapshots.map((s) => ({
        as_of: s.asOf,
        account: s.account,
        currency: s.currency,
        balance: s.balance,
        source: s.source
      }))
    )
    writeAtomicBytes(this.vaultPath, this.rootDir, this.configPath('cash-snapshots.csv'), csv)
  }

  readHoldingSnapshots(): HoldingSnapshot[] {
    const file = this.configPath('holdings-snapshots.csv')
    if (!fs.existsSync(file)) return []
    const rows = parseCsvObjects(fs.readFileSync(file, 'utf-8'))
    return rows
      .filter((r) => (r.instrument ?? '').trim().length > 0)
      .map((r) => {
        const costRaw = (r.cost_basis_base ?? r.cost_basis_eur ?? '').trim()
        return {
          asOf: (r.as_of ?? '').trim(),
          account: (r.account ?? '').trim(),
          instrument: r.instrument.trim(),
          units: parseNumberFlexible(r.units ?? '0'),
          costBasisBase: costRaw ? parseNumberFlexible(costRaw) : null,
          source: (r.source ?? '').trim()
        }
      })
  }

  private writeHoldingSnapshots(snapshots: HoldingSnapshot[]): void {
    const csv = serializeCsv(
      ['as_of', 'account', 'instrument', 'units', 'cost_basis_base', 'source'],
      snapshots.map((s) => ({
        as_of: s.asOf,
        account: s.account,
        instrument: s.instrument,
        units: s.units,
        cost_basis_base:
          s.costBasisBase !== undefined && s.costBasisBase !== null ? s.costBasisBase : '',
        source: s.source
      }))
    )
    writeAtomicBytes(this.vaultPath, this.rootDir, this.configPath('holdings-snapshots.csv'), csv)
  }

  readPriceSources(): PriceSourcesConfig {
    const defaults = createDefaultPriceSources()
    const raw = readJsonIfExists<Partial<PriceSourcesConfig>>(this.configPath('price-sources.json'))
    if (!raw) return defaults
    return {
      ...defaults,
      ...raw,
      equities: raw.equities ?? defaults.equities,
      crypto: raw.crypto ?? defaults.crypto
    }
  }

  readRecurringMerchants(): RecurringMerchantRule[] {
    return (
      readJsonIfExists<RecurringMerchantRule[]>(this.configPath('recurring-merchants.json')) ?? []
    )
  }

  readManualTransactions(): CashTransaction[] {
    const file = this.statePath('manual-transactions.csv')
    if (!fs.existsSync(file)) return []
    const rows = parseCsvObjects(fs.readFileSync(file, 'utf-8'))
    return rows
      .filter((r) => (r.transaction_id ?? '').trim().length > 0)
      .map((r) => {
        const amountMinor = Math.round(Number(r.amount_minor ?? 0))
        const baseRaw = (r.base_amount_minor ?? '').trim()
        const baseAmountMinor = baseRaw === '' ? null : Math.round(Number(baseRaw))
        const date = (r.date ?? '').trim()
        const flowRaw = (r.flow ?? 'Expense').trim()
        const flow = VALID_FLOW_SET.has(flowRaw) ? (flowRaw as FinancialsFlow) : 'Expense'
        return {
          transactionId: r.transaction_id.trim(),
          bank: (r.bank ?? 'Manual').trim() || 'Manual',
          account: (r.account ?? 'Manual').trim() || 'Manual',
          date,
          operationDate: (r.operation_date ?? '').trim() || date,
          description: r.description ?? '',
          amountMinor,
          baseAmountMinor,
          currency: ((r.currency ?? 'EUR').trim() || 'EUR').toUpperCase(),
          balanceMinor: null,
          feeMinor: 0,
          sourceCategory: '',
          sourceType: 'Manual entry',
          sourceDetail: '',
          sourceReference: '',
          sourceFile: 'state/manual-transactions.csv',
          sourceRow: 0,
          isManual: true,
          flow,
          category: (r.category ?? 'Uncategorized').trim() || 'Uncategorized',
          note: r.note ?? '',
          overrideApplied: false,
          overrideResolved: false,
          transferGroup: '',
          matchStatus: 'Not applicable',
          month: date.slice(0, 7),
          inReport: true,
          reviewReason: '',
          incomeMinor: 0,
          spendingMinor: 0,
          cashWithdrawalMinor: 0,
          unclassifiedOutMinor: 0
        }
      })
  }

  private writeManualTransactions(items: CashTransaction[]): void {
    const csv = serializeCsv(
      [
        'transaction_id',
        'date',
        'operation_date',
        'bank',
        'account',
        'description',
        'amount_minor',
        'currency',
        'base_amount_minor',
        'flow',
        'category',
        'note'
      ],
      items.map((t) => ({
        transaction_id: t.transactionId,
        date: t.date,
        operation_date: t.operationDate,
        bank: t.bank,
        account: t.account,
        description: t.description,
        amount_minor: t.amountMinor,
        currency: t.currency,
        base_amount_minor: t.baseAmountMinor === null ? '' : t.baseAmountMinor,
        flow: t.flow,
        category: t.category,
        note: t.note
      }))
    )
    writeAtomicBytes(this.vaultPath, this.rootDir, this.statePath('manual-transactions.csv'), csv)
  }

  readNetWorthState(): NetWorthState {
    const raw = readJsonIfExists<NetWorthState>(this.statePath('net-worth.json'))
    return netWorthFallbackSafe(raw ?? createDefaultNetWorthState())
  }

  readProjectionState(): ProjectionState {
    const defaults = createDefaultProjectionState()
    const raw = readJsonIfExists<Partial<ProjectionState>>(this.statePath('projection.json'))
    if (!raw) return defaults
    return {
      ...defaults,
      ...raw,
      loans: raw.loans ?? defaults.loans,
      provisions: raw.provisions ?? defaults.provisions,
      monthOverrides: raw.monthOverrides ?? defaults.monthOverrides,
      actualNetInvestedByMonth: raw.actualNetInvestedByMonth ?? defaults.actualNetInvestedByMonth
    }
  }

  readSpendingScoreNotes(): Record<string, SpendingScoreNote> {
    return (
      readJsonIfExists<Record<string, SpendingScoreNote>>(this.statePath('spending-scores.json')) ??
      {}
    )
  }

  readLatestQuotes(): LatestQuotesFile | null {
    return readJsonIfExists<LatestQuotesFile>(this.derivedPath('latest-quotes.json'))
  }

  readQuoteRefreshStatus(): QuoteRefreshStatus {
    const defaults = createDefaultQuoteRefreshStatus()
    const raw = readJsonIfExists<Partial<QuoteRefreshStatus>>(
      this.derivedPath('quote-refresh-status.json')
    )
    if (!raw) return defaults
    return {
      lastAttemptAt: typeof raw.lastAttemptAt === 'string' ? raw.lastAttemptAt : null,
      lastSuccessAt: typeof raw.lastSuccessAt === 'string' ? raw.lastSuccessAt : null,
      lastScheduledSlot: typeof raw.lastScheduledSlot === 'string' ? raw.lastScheduledSlot : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null
    }
  }

  private writeQuoteRefreshStatus(status: QuoteRefreshStatus): void {
    writeAtomicJson(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('quote-refresh-status.json'),
      status
    )
  }

  private readRawMeta(): Record<string, RawFileMetaRecord> {
    return readJsonIfExists<Record<string, RawFileMetaRecord>>(this.configPath('raw-meta.json')) ?? {}
  }

  private writeRawMeta(meta: Record<string, RawFileMetaRecord>): void {
    writeAtomicJson(this.vaultPath, this.rootDir, this.configPath('raw-meta.json'), meta)
  }

  // ---------------------------------------------------------------------------
  // Core Compute & Deterministic Rebuild
  // ---------------------------------------------------------------------------

  private parseAllRawFiles(settings: FinancialsSettings): ParsedRawFileResult[] {
    const rawRoot = this.rawPath()
    if (!fs.existsSync(rawRoot)) return []
    const relFiles = walkCsvFiles(rawRoot)
    const meta = this.readRawMeta()
    const profileById = new Map(settings.csvProfiles.map((p) => [p.id, p]))
    const results: ParsedRawFileResult[] = []

    for (const rel of relFiles) {
      const fullPath = assertPathContained(this.vaultPath, this.rootDir, path.join(rawRoot, rel))
      const bytes = fs.readFileSync(fullPath)
      const fileMeta = meta[rel]
      const profile = fileMeta?.profileId ? profileById.get(fileMeta.profileId) : undefined
      const parsed = parseRawBankFile({
        sourceFile: rel,
        bytes,
        adapter: fileMeta?.adapter ?? 'auto',
        profile,
        baseCurrency: settings.baseCurrency,
        accountOverride: fileMeta?.accountOverride
      })
      results.push(parsed)
    }
    return results
  }

  private computeSnapshotInternal(
    todayIso: string,
    writeDerived: boolean
  ): FinancialsSnapshot {
    const initialized = this.isInitialized()
    const settings = this.readSettings()
    const overrides = this.readOverrides()
    const manualTransactions = this.readManualTransactions()
    const cashSnapshots = this.readCashSnapshots()
    const holdingSnapshots = this.readHoldingSnapshots()
    const priceSources = this.readPriceSources()
    const recurringRules = this.readRecurringMerchants()
    const netWorthState = this.readNetWorthState()
    const projectionState = this.readProjectionState()
    const scoreNotes = this.readSpendingScoreNotes()
    const latestQuotes = this.readLatestQuotes()
    const quoteRefreshStatus = this.readQuoteRefreshStatus()

    const parsedFiles = initialized ? this.parseAllRawFiles(settings) : []
    const ledger = reconcileLedger({
      parsedFiles,
      manualTransactions,
      overrides,
      settings
    })

    // Collect deduplicated CFD trades & fees from supplementary CFD files
    const cfdTradeMap = new Map<string, CfdClosedTrade>()
    const cfdFeeMap = new Map<string, CfdFee>()
    const cfdSources: Array<{ file: string; sha256: string }> = []
    for (const f of parsedFiles) {
      if (f.role === 'cfd-supplement') {
        cfdSources.push({ file: f.sourceFile, sha256: f.sha256 })
        for (const t of f.cfdTrades) {
          if (!cfdTradeMap.has(t.recordId)) cfdTradeMap.set(t.recordId, t)
        }
        for (const fee of f.cfdFees) {
          if (!cfdFeeMap.has(fee.recordId)) cfdFeeMap.set(fee.recordId, fee)
        }
      }
    }

    const matchedTransferVolumeMinor = ledger.transfers.reduce(
      (acc, t) => acc + Math.abs(t.outAmountMinor),
      0
    )
    const runningBalanceDiscrepancies = ledger.qualityChecks.filter(
      (q) => q.check.startsWith('Running balance') && q.status === 'Review'
    ).length

    const { overview, monthly, categories } = computeOverviewAndMonthly(
      ledger.transactions,
      settings,
      ledger.accountCoverage,
      todayIso,
      {
        investmentEventCount: ledger.investmentEvents.length,
        matchedTransferPairs: ledger.transfers.length,
        matchedTransferVolumeMinor,
        runningBalanceDiscrepancies
      }
    )

    const spendingAnalysis = computeSpendingAnalysis(ledger.transactions, settings)
    const spendingScores = computeSpendingScores(
      ledger.transactions,
      settings,
      ledger.accountCoverage,
      scoreNotes,
      todayIso
    )
    const recurringMerchants = computeRecurringMerchants(ledger.transactions, recurringRules)

    const inferredPositions = reconstructPositions(ledger.investmentEvents)
    const mergedHoldings = mergeHoldings(
      inferredPositions,
      ledger.investmentEvents,
      holdingSnapshots,
      overview.reportEnd
    )
    const investmentControls = buildInvestmentControlChecks(
      ledger.investmentEvents,
      ledger.investmentControls
    )
    const cfdReconciliation = reconcileCfdSupplement(
      ledger.investmentEvents,
      Array.from(cfdTradeMap.values()),
      Array.from(cfdFeeMap.values()),
      cfdSources
    )

    const valuation = valuePortfolio({
      holdings: mergedHoldings,
      cashBalances: ledger.cashBalances,
      cashSnapshots,
      quotesFile: latestQuotes,
      baseCurrency: settings.baseCurrency,
      todayIso
    })

    const netWorth = computeNetWorth({
      state: netWorthState,
      valuation,
      transactions: ledger.transactions,
      latestQuotes,
      baseCurrency: settings.baseCurrency,
      todayIso
    })

    const projection = computeProjection({
      state: projectionState,
      transactions: ledger.transactions,
      spendingScores,
      settings
    })

    if (writeDerived && initialized) {
      this.persistDerivedFiles({
        ledger,
        inferredPositions,
        investmentControls,
        cfdReconciliation,
        valuation
      })
    }

    const accountSet = new Set<string>()
    for (const tx of ledger.transactions) accountSet.add(tx.account)
    for (const c of valuation.cash) accountSet.add(c.account)

    const categorySet = new Set<string>([
      ...settings.categories,
      ...settings.spendingGroups.necessityCategories,
      ...settings.spendingGroups.justifiableCategories,
      settings.spendingGroups.unplannedRequiredCategory,
      settings.spendingGroups.unplannedOptionalCategory
    ])
    for (const tx of ledger.transactions) {
      if (tx.category) categorySet.add(tx.category)
    }
    categorySet.delete('')

    return {
      initialized,
      vaultPath: this.vaultPath,
      baseCurrency: settings.baseCurrency,
      settings,
      overview,
      monthly,
      categories,
      spendingAnalysis,
      spendingScores,
      recurringMerchants,
      netWorthState,
      netWorth,
      projectionState,
      projection,
      valuation,
      inferredPositions,
      holdingSnapshots,
      cashSnapshots,
      priceSources,
      quoteRefreshStatus,
      investmentControls,
      cfdReconciliation,
      investmentEvents: ledger.investmentEvents,
      transfers: ledger.transfers,
      reviewQueue: ledger.reviewQueue,
      manifest: ledger.manifest,
      qualityChecks: ledger.qualityChecks,
      accounts: Array.from(accountSet).sort(),
      allCategories: Array.from(categorySet).sort(),
      totalTransactionCount: ledger.transactions.length
    }
  }

  private persistDerivedFiles(data: {
    ledger: ReturnType<typeof reconcileLedger>
    inferredPositions: ReturnType<typeof reconstructPositions>
    investmentControls: ReturnType<typeof buildInvestmentControlChecks>
    cfdReconciliation: ReturnType<typeof reconcileCfdSupplement>
    valuation: ValuationSnapshot
  }): void {
    const { ledger, inferredPositions, investmentControls, cfdReconciliation, valuation } = data

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('transactions.csv'),
      serializeCsv(
        [
          'transaction_id',
          'date',
          'operation_date',
          'bank',
          'account',
          'description',
          'amount_minor',
          'currency',
          'base_amount_minor',
          'flow',
          'category',
          'note',
          'transfer_group',
          'match_status',
          'month',
          'in_report',
          'source_file',
          'source_row'
        ],
        ledger.transactions.map((t) => ({
          transaction_id: t.transactionId,
          date: t.date,
          operation_date: t.operationDate,
          bank: t.bank,
          account: t.account,
          description: t.description,
          amount_minor: t.amountMinor,
          currency: t.currency,
          base_amount_minor: t.baseAmountMinor === null ? '' : t.baseAmountMinor,
          flow: t.flow,
          category: t.category,
          note: t.note,
          transfer_group: t.transferGroup,
          match_status: t.matchStatus,
          month: t.month,
          in_report: t.inReport ? 1 : 0,
          source_file: t.sourceFile,
          source_row: t.sourceRow
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('investment-events.csv'),
      serializeCsv(
        [
          'event_id',
          'date',
          'asset_class',
          'event',
          'instrument',
          'symbol',
          'quantity',
          'gross_base',
          'sold_cost_base',
          'gain_base',
          'fee_base',
          'tax_base',
          'net_sale_result_base',
          'acquisition_date',
          'source_file',
          'source_row'
        ],
        ledger.investmentEvents.map((e) => ({
          event_id: e.eventId,
          date: e.date,
          asset_class: e.assetClass,
          event: e.event,
          instrument: e.instrument,
          symbol: e.symbol,
          quantity: e.quantity,
          gross_base: e.grossBase,
          sold_cost_base: e.soldCostBase,
          gain_base: e.gainBase,
          fee_base: e.feeBase,
          tax_base: e.taxBase,
          net_sale_result_base: e.netSaleResultBase,
          acquisition_date: e.acquisitionDate,
          source_file: e.sourceFile,
          source_row: e.sourceRow
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('transfer-matches.csv'),
      serializeCsv(
        [
          'transfer_group',
          'out_transaction_id',
          'in_transaction_id',
          'out_account',
          'in_account',
          'out_date',
          'in_date',
          'out_amount_minor',
          'in_amount_minor',
          'currency',
          'day_gap',
          'method',
          'note'
        ],
        ledger.transfers.map((m) => ({
          transfer_group: m.transferGroup,
          out_transaction_id: m.outTransactionId,
          in_transaction_id: m.inTransactionId,
          out_account: m.outAccount,
          in_account: m.inAccount,
          out_date: m.outDate,
          in_date: m.inDate,
          out_amount_minor: m.outAmountMinor,
          in_amount_minor: m.inAmountMinor,
          currency: m.currency,
          day_gap: m.dayGap,
          method: m.method,
          note: m.note
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('positions.csv'),
      serializeCsv(
        ['asset_class', 'instrument', 'bought', 'sold', 'staking_units', 'inferred_units'],
        inferredPositions.map((p) => ({
          asset_class: p.assetClass,
          instrument: p.instrument,
          bought: p.bought,
          sold: p.sold,
          staking_units: p.stakingUnits,
          inferred_units: p.inferredUnits
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('cash-balances.csv'),
      serializeCsv(
        ['account', 'as_of', 'currency', 'balance', 'source_file', 'note'],
        ledger.cashBalances.map((c) => ({
          account: c.account,
          as_of: c.asOf,
          currency: c.currency,
          balance: c.balance,
          source_file: c.sourceFile,
          note: c.note
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('review-queue.csv'),
      serializeCsv(
        ['transaction_id', 'date', 'account', 'description', 'base_amount_minor', 'flow', 'category', 'reason', 'note'],
        ledger.reviewQueue.map((r) => ({
          transaction_id: r.transactionId,
          date: r.date,
          account: r.account,
          description: r.description,
          base_amount_minor: r.baseAmountMinor === null ? '' : r.baseAmountMinor,
          flow: r.flow,
          category: r.category,
          reason: r.reason,
          note: r.note
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('provenance.csv'),
      serializeCsv(
        ['record_id', 'source_file', 'source_sha256', 'source_row'],
        ledger.provenance.map((p) => ({
          record_id: p.recordId,
          source_file: p.sourceFile,
          source_sha256: p.sourceSha256,
          source_row: p.sourceRow
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('quality-checks.csv'),
      serializeCsv(
        ['check', 'source_file', 'source_row', 'difference', 'status', 'note'],
        ledger.qualityChecks.map((q) => ({
          check: q.check,
          source_file: q.sourceFile,
          source_row: q.sourceRow,
          difference: q.difference,
          status: q.status,
          note: q.note
        }))
      )
    )

    writeAtomicBytes(
      this.vaultPath,
      this.rootDir,
      this.derivedPath('investment-controls.csv'),
      serializeCsv(
        ['asset_class', 'metric', 'source_summary_base', 'detail_sum_base', 'difference_base', 'status'],
        investmentControls.map((c) => ({
          asset_class: c.assetClass,
          metric: c.metric,
          source_summary_base: c.sourceSummaryBase,
          detail_sum_base: c.detailSumBase,
          difference_base: c.differenceBase,
          status: c.status
        }))
      )
    )

    writeAtomicJson(this.vaultPath, this.rootDir, this.derivedPath('import-manifest.json'), ledger.manifest)
    writeAtomicJson(this.vaultPath, this.rootDir, this.derivedPath('cfd-reconciliation.json'), cfdReconciliation)
    writeAtomicJson(this.vaultPath, this.rootDir, this.derivedPath('valuation.json'), valuation)

    if (cfdReconciliation.hasDedicatedStatement) {
      writeAtomicBytes(
        this.vaultPath,
        this.rootDir,
        this.derivedPath('cfd-closed-trades.csv'),
        serializeCsv(
          ['record_id', 'date_opened', 'date_closed', 'symbol', 'direction', 'quantity', 'open_value_usd', 'close_value_usd', 'gross_pnl_usd', 'matched_event_id'],
          cfdReconciliation.closedTrades.map((t) => ({
            record_id: t.recordId,
            date_opened: t.dateOpened,
            date_closed: t.dateClosed,
            symbol: t.symbol,
            direction: t.direction,
            quantity: t.quantity,
            open_value_usd: t.openValueUsd,
            close_value_usd: t.closeValueUsd,
            gross_pnl_usd: t.grossPnlUsd,
            matched_event_id: t.matchedEventId ?? ''
          }))
        )
      )
      writeAtomicBytes(
        this.vaultPath,
        this.rootDir,
        this.derivedPath('cfd-fees.csv'),
        serializeCsv(
          ['record_id', 'date', 'description', 'symbol', 'amount_usd', 'currency'],
          cfdReconciliation.fees.map((f) => ({
            record_id: f.recordId,
            date: f.date,
            description: f.description,
            symbol: f.symbol,
            amount_usd: f.amountUsd,
            currency: f.currency
          }))
        )
      )
    }
  }

  // ---------------------------------------------------------------------------
  // Public Store Operations
  // ---------------------------------------------------------------------------

  getSnapshot(opts?: { todayIso?: string }): FinancialsSnapshot {
    const todayIso = opts?.todayIso || formatIsoDate(new Date())
    return this.computeSnapshotInternal(todayIso, false)
  }

  rebuild(opts?: { todayIso?: string }): FinancialsSnapshot {
    const todayIso = opts?.todayIso || formatIsoDate(new Date())
    return this.computeSnapshotInternal(todayIso, true)
  }

  getSpendingAnalysis(range?: {
    startDate?: string
    endDate?: string
  }): SpendingAnalysisSummary {
    const settings = this.readSettings()
    const overrides = this.readOverrides()
    const manualTransactions = this.readManualTransactions()
    const parsedFiles = this.isInitialized() ? this.parseAllRawFiles(settings) : []
    const ledger = reconcileLedger({ parsedFiles, manualTransactions, overrides, settings })
    return computeSpendingAnalysis(ledger.transactions, settings, range)
  }

  listTransactions(filter: TransactionQueryFilter = {}): TransactionQueryResult {
    const settings = this.readSettings()
    const overrides = this.readOverrides()
    const manualTransactions = this.readManualTransactions()
    const parsedFiles = this.isInitialized() ? this.parseAllRawFiles(settings) : []
    const ledger = reconcileLedger({ parsedFiles, manualTransactions, overrides, settings })
    const reviewIds = new Set(ledger.reviewQueue.map((r) => r.transactionId))

    const search = (filter.search ?? '').trim().toLowerCase()
    const filtered = ledger.transactions.filter((tx) => {
      if (filter.account && filter.account !== 'all' && tx.account !== filter.account) return false
      if (filter.flow && filter.flow !== 'all' && tx.flow !== filter.flow) return false
      if (filter.category && filter.category !== 'all' && tx.category !== filter.category) return false
      if (filter.startDate && tx.date < filter.startDate) return false
      if (filter.endDate && tx.date > filter.endDate) return false
      if (filter.reviewOnly && !reviewIds.has(tx.transactionId)) return false
      if (filter.group && filter.group !== 'all') {
        if (tx.flow !== 'Expense' && tx.flow !== 'Refund') return false
        if (resolveSpendingGroup(tx.description, tx.category, settings) !== filter.group) return false
      }
      if (search) {
        const hay = `${tx.description} ${tx.category} ${tx.flow} ${tx.note} ${tx.account} ${tx.transactionId}`.toLowerCase()
        if (!hay.includes(search)) return false
      }
      return true
    })

    // Most recent first for Ledger browsing
    filtered.sort((a, b) =>
      a.date !== b.date ? b.date.localeCompare(a.date) : b.transactionId.localeCompare(a.transactionId)
    )

    const offset = Math.max(0, Math.floor(filter.offset ?? 0))
    const limit = Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 200)))
    return {
      total: filtered.length,
      offset,
      limit,
      items: filtered.slice(offset, offset + limit)
    }
  }

  importRawCsv(input: ImportRawCsvInput): ImportRawCsvResult {
    const safeFilename = assertSafeFilenameSegment(input.filename, 'CSV filename')
    const batchDate = input.batchDate?.trim() || formatIsoDate(new Date())
    if (!isValidIsoDate(batchDate)) {
      throw new FinancialsValidationError(`Invalid batchDate "${batchDate}": expected YYYY-MM-DD`)
    }
    const bytes = Buffer.from(input.contentBase64, 'base64')
    if (bytes.length === 0) {
      throw new FinancialsValidationError('Uploaded CSV payload is empty.')
    }

    const settings = this.readSettings()
    const profile = input.profileId
      ? settings.csvProfiles.find((p) => p.id === input.profileId)
      : undefined

    // Preserve raw/ byte-immutability on filename collisions:
    // reuse exact filename if bytes are identical; otherwise pick first free suffixed name (-2, -3, ...).
    const incomingSha = crypto.createHash('sha256').update(bytes).digest('hex')
    const ext = path.extname(safeFilename)
    const stem = ext ? safeFilename.slice(0, -ext.length) : safeFilename
    let finalFilename = safeFilename
    let shouldWriteRaw = true
    let suffix = 1
    for (;;) {
      const candidatePath = assertPathContained(
        this.vaultPath,
        this.rootDir,
        this.rawPath(batchDate, finalFilename)
      )
      if (!fs.existsSync(candidatePath)) {
        shouldWriteRaw = true
        break
      }
      const existingSha = crypto
        .createHash('sha256')
        .update(fs.readFileSync(candidatePath))
        .digest('hex')
      if (existingSha === incomingSha) {
        shouldWriteRaw = false
        break
      }
      suffix += 1
      finalFilename = `${stem}-${suffix}${ext}`
    }

    // Validate parse BEFORE writing to disk
    const relArchivePath = `${batchDate}/${finalFilename}`
    const parsedIncoming = parseRawBankFile({
      sourceFile: relArchivePath,
      bytes,
      adapter: input.adapter ?? 'auto',
      profile,
      baseCurrency: settings.baseCurrency,
      accountOverride: input.accountOverride
    })

    // Snapshot existing transactions before writing so we can count new vs deduplicated & learn overrides
    const existingOverrides = this.readOverrides()
    const existingManual = this.readManualTransactions()
    const existingParsed = this.isInitialized() ? this.parseAllRawFiles(settings) : []
    const beforeLedger = reconcileLedger({
      parsedFiles: existingParsed,
      manualTransactions: existingManual,
      overrides: existingOverrides,
      settings
    })
    const existingIds = new Set(beforeLedger.transactions.map((t) => t.transactionId))
    const existingEventIds = new Set(beforeLedger.investmentEvents.map((e) => e.eventId))

    // Archive original bytes immutably (never overwrite a different file)
    if (shouldWriteRaw) {
      writeAtomicBytes(
        this.vaultPath,
        this.rootDir,
        this.rawPath(batchDate, finalFilename),
        bytes
      )
    }

    // Save adapter metadata if non-auto or custom profile/account
    if (
      parsedIncoming.adapter === 'generic-csv' ||
      input.profileId ||
      input.accountOverride
    ) {
      const meta = this.readRawMeta()
      meta[relArchivePath] = {
        adapter: parsedIncoming.adapter,
        profileId: input.profileId,
        accountOverride: input.accountOverride
      }
      this.writeRawMeta(meta)
    }

    // Reconcile preview to identify truly new transactions and compute import-time learned overrides
    const afterParsed = this.parseAllRawFiles(settings)
    const previewLedger = reconcileLedger({
      parsedFiles: afterParsed,
      manualTransactions: existingManual,
      overrides: existingOverrides,
      settings
    })
    const newlyAddedTxs = previewLedger.transactions.filter((t) => !existingIds.has(t.transactionId))
    const learned = computeImportTimeLearnedOverrides(
      beforeLedger.transactions,
      existingOverrides,
      newlyAddedTxs
    )
    if (learned.length > 0) {
      this.writeOverrides([...existingOverrides, ...learned])
    }

    const addedTransactions = newlyAddedTxs.length
    const deduplicatedTransactions = Math.max(
      0,
      parsedIncoming.transactions.length - addedTransactions
    )
    const addedInvestmentEvents = parsedIncoming.investmentEvents.filter(
      (e) => !existingEventIds.has(e.eventId)
    ).length

    const snapshot = this.rebuild()
    return {
      archivedPath: relArchivePath,
      adapter: parsedIncoming.adapter,
      addedTransactions,
      deduplicatedTransactions,
      addedInvestmentEvents,
      learnedOverridesCount: learned.length,
      snapshot
    }
  }

  importLegacyFiles(input: ImportLegacyFilesInput): ImportLegacyResult {
    if (!Array.isArray(input.files) || input.files.length === 0) {
      throw new FinancialsValidationError('No legacy files supplied for import.')
    }

    // Validate and parse EVERY incoming file into an in-memory staging plan BEFORE writing anything to disk
    const validated = input.files.map((f) => ({
      relPath: assertSafeRelativePosixPath(f.relPath),
      bytes: Buffer.from(f.contentBase64, 'base64')
    }))

    let importedRawFiles = 0
    let importedOverrides = 0
    let importedCashSnapshots = 0
    let importedHoldingSnapshots = 0
    let importedQuotes = false

    const settings = this.readSettings()
    const stagedWrites: Array<{ dest: string; data: Uint8Array | string }> = []
    let stagedOverrides: TransactionOverride[] | null = null
    let stagedCashSnapshots: CashSnapshot[] | null = null
    let stagedHoldingSnapshots: HoldingSnapshot[] | null = null

    for (const file of validated) {
      const lower = file.relPath.toLowerCase()
      if (lower.startsWith('raw/') && lower.endsWith('.csv')) {
        const subRel = file.relPath.slice('raw/'.length)
        const parts = subRel.split('/')
        const dest = assertPathContained(this.vaultPath, this.rootDir, this.rawPath(...parts))
        stagedWrites.push({ dest, data: file.bytes })
        importedRawFiles += 1
      } else if (lower === 'config/settings.json') {
        const legacy = JSON.parse(file.bytes.toString('utf-8')) as Record<string, unknown>
        if (typeof legacy.report_start === 'string') settings.reportStart = legacy.report_start
        if (typeof legacy.report_end === 'string') settings.reportEnd = legacy.report_end
        if (typeof legacy.base_currency === 'string') settings.baseCurrency = legacy.base_currency
        if (typeof legacy.transfer_window_days === 'number') {
          settings.transferWindowDays = legacy.transfer_window_days
        }
        if (Array.isArray(legacy.merchant_rules)) {
          settings.merchantRules = legacy.merchant_rules as Array<[string, string]>
        }
        if (legacy.ce_category_map && typeof legacy.ce_category_map === 'object') {
          settings.sourceCategoryMap = {
            ...settings.sourceCategoryMap,
            ...(legacy.ce_category_map as Record<string, string>)
          }
        }
        if (Array.isArray(legacy.necessity_merchants)) {
          settings.spendingGroups.necessityMerchants = Array.from(
            new Set([
              ...settings.spendingGroups.necessityMerchants,
              ...legacy.necessity_merchants.map(String)
            ])
          )
        }
        if (Array.isArray(legacy.employer_reimbursement_rules)) {
          settings.employerReimbursementRules =
            legacy.employer_reimbursement_rules as FinancialsSettings['employerReimbursementRules']
        }
        stagedWrites.push({
          dest: this.configPath('settings.json'),
          data: `${JSON.stringify(settings, null, 2)}\n`
        })
      } else if (lower === 'config/overrides.csv') {
        const rows = parseCsvObjects(file.bytes.toString('utf-8'))
        const base: TransactionOverride[] = stagedOverrides ?? this.readOverrides()
        const byId = new Map<string, TransactionOverride>(base.map((o) => [o.transactionId, o]))
        for (const r of rows) {
          const tid = (r.transaction_id ?? '').trim()
          if (!tid) continue
          const flowRaw = (r.flow ?? '').trim()
          byId.set(tid, {
            transactionId: tid,
            flow: VALID_FLOW_SET.has(flowRaw) ? (flowRaw as FinancialsFlow) : '',
            category: (r.category ?? '').trim(),
            note: r.note ?? '',
            resolved: true
          })
          importedOverrides += 1
        }
        stagedOverrides = Array.from(byId.values())
      } else if (lower === 'config/cash-snapshots.csv') {
        const rows = parseCsvObjects(file.bytes.toString('utf-8'))
        const snaps: CashSnapshot[] = rows
          .filter((r) => (r.account ?? '').trim())
          .map((r) => ({
            asOf: (r.as_of ?? '').trim(),
            account: r.account.trim(),
            currency: ((r.currency ?? 'EUR').trim() || 'EUR').toUpperCase(),
            balance: parseNumberFlexible(r.balance ?? '0'),
            source: (r.source ?? '').trim()
          }))
        importedCashSnapshots = snaps.length
        stagedCashSnapshots = snaps
      } else if (lower === 'config/holdings-snapshots.csv') {
        const rows = parseCsvObjects(file.bytes.toString('utf-8'))
        const snaps: HoldingSnapshot[] = rows
          .filter((r) => (r.instrument ?? '').trim())
          .map((r) => {
            const costRaw = (r.cost_basis_eur ?? r.cost_basis_base ?? '').trim()
            return {
              asOf: (r.as_of ?? '').trim(),
              account: (r.account ?? '').trim(),
              instrument: r.instrument.trim(),
              units: parseNumberFlexible(r.units ?? '0'),
              costBasisBase: costRaw ? parseNumberFlexible(costRaw) : null,
              source: (r.source ?? '').trim()
            }
          })
        importedHoldingSnapshots = snaps.length
        stagedHoldingSnapshots = snaps
      } else if (lower === 'config/price-sources.json') {
        const legacy = JSON.parse(file.bytes.toString('utf-8')) as Record<string, unknown>
        const next: PriceSourcesConfig = {
          equities: (legacy.equities as PriceSourcesConfig['equities']) ?? {},
          crypto: (legacy.crypto as Record<string, string>) ?? {},
          equityFeed:
            (typeof legacy.equity_feed === 'string' && legacy.equity_feed) ||
            (typeof legacy.equityFeed === 'string' && legacy.equityFeed) ||
            createDefaultPriceSources().equityFeed,
          cryptoFeed:
            (typeof legacy.crypto_feed === 'string' && legacy.crypto_feed) ||
            (typeof legacy.cryptoFeed === 'string' && legacy.cryptoFeed) ||
            createDefaultPriceSources().cryptoFeed,
          fxFeed:
            (typeof legacy.fx_feed === 'string' && legacy.fx_feed) ||
            (typeof legacy.fxFeed === 'string' && legacy.fxFeed) ||
            createDefaultPriceSources().fxFeed
        }
        stagedWrites.push({
          dest: this.configPath('price-sources.json'),
          data: `${JSON.stringify(next, null, 2)}\n`
        })
      } else if (lower === 'config/recurring-merchants.json') {
        const parsed = JSON.parse(file.bytes.toString('utf-8')) as unknown
        if (Array.isArray(parsed)) {
          const rules: RecurringMerchantRule[] = parsed.map((item, idx) => {
            if (Array.isArray(item)) {
              return {
                id: `rec-${idx + 1}`,
                name: String(item[0] ?? ''),
                aliases: Array.isArray(item[1]) ? item[1].map(String) : [],
                cadence: String(item[2] ?? ''),
                note: String(item[3] ?? '')
              }
            }
            const obj = item as Partial<RecurringMerchantRule>
            return {
              id: obj.id || `rec-${idx + 1}`,
              name: obj.name || '',
              aliases: Array.isArray(obj.aliases) ? obj.aliases : [],
              cadence: obj.cadence || '',
              note: obj.note || ''
            }
          })
          stagedWrites.push({
            dest: this.configPath('recurring-merchants.json'),
            data: `${JSON.stringify(rules, null, 2)}\n`
          })
        }
      } else if (lower === 'data/latest-quotes.json') {
        const legacy = JSON.parse(file.bytes.toString('utf-8')) as Record<string, unknown>
        const translatedQuotes: LatestQuotesFile['quotes'] = {}
        const rawQuotes = (legacy.quotes ?? {}) as Record<string, Record<string, unknown>>
        for (const [k, q] of Object.entries(rawQuotes)) {
          translatedQuotes[k] = {
            price: Number(q.price),
            currency: String(q.currency ?? 'EUR'),
            quoteAt: String(q.quote_at ?? q.quoteAt ?? ''),
            quoteKind: String(q.quote_kind ?? q.quoteKind ?? ''),
            marketDate: String(q.market_date ?? q.marketDate ?? ''),
            sourceUrl: String(q.source_url ?? q.sourceUrl ?? ''),
            sourceName: String(q.source_name ?? q.sourceName ?? ''),
            coinId: typeof q.coin_id === 'string' ? q.coin_id : undefined,
            splits: Array.isArray(q.splits) ? (q.splits as LatestQuotesFile['quotes'][string]['splits']) : []
          }
        }
        const translated: LatestQuotesFile = {
          retrievedAt: String(legacy.retrieved_at ?? legacy.retrievedAt ?? new Date().toISOString()),
          mode: legacy.mode === 'latest' ? 'latest' : 'close',
          quotes: translatedQuotes,
          errors: (legacy.errors as Record<string, string>) ?? {},
          fxUnitsPerEur:
            (legacy.fx_units_per_eur as Record<string, number>) ??
            (legacy.fxUnitsPerEur as Record<string, number>) ?? { EUR: 1.0 },
          fxDate:
            typeof legacy.fx_date === 'string'
              ? legacy.fx_date
              : typeof legacy.fxDate === 'string'
                ? legacy.fxDate
                : null,
          fxSource: String(legacy.fx_source ?? legacy.fxSource ?? '')
        }
        stagedWrites.push({
          dest: this.derivedPath('latest-quotes.json'),
          data: `${JSON.stringify(translated, null, 2)}\n`
        })
        importedQuotes = true
      } else if (lower.startsWith('data/valuation-history/') && lower.endsWith('.json')) {
        JSON.parse(file.bytes.toString('utf-8'))
        const name = assertSafeFilenameSegment(path.basename(file.relPath), 'valuation history filename')
        stagedWrites.push({
          dest: path.join(this.rootDir, 'derived', 'valuation-history', name),
          data: file.bytes
        })
      } else if (lower === 'state/net-worth.json') {
        JSON.parse(file.bytes.toString('utf-8'))
        stagedWrites.push({ dest: this.statePath('net-worth.json'), data: file.bytes })
      } else if (lower === 'state/projection.json') {
        JSON.parse(file.bytes.toString('utf-8'))
        stagedWrites.push({ dest: this.statePath('projection.json'), data: file.bytes })
      } else if (lower === 'state/spending-scores.json') {
        JSON.parse(file.bytes.toString('utf-8'))
        stagedWrites.push({ dest: this.statePath('spending-scores.json'), data: file.bytes })
      }
    }

    // All files parsed & validated cleanly — now commit staged writes atomically
    for (const item of stagedWrites) {
      writeAtomicBytes(this.vaultPath, this.rootDir, item.dest, item.data)
    }
    if (stagedOverrides) this.writeOverrides(stagedOverrides)
    if (stagedCashSnapshots) this.writeCashSnapshots(stagedCashSnapshots)
    if (stagedHoldingSnapshots) this.writeHoldingSnapshots(stagedHoldingSnapshots)

    if (input.seed?.netWorth) {
      writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('net-worth.json'), input.seed.netWorth)
    }
    if (input.seed?.projection) {
      writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('projection.json'), input.seed.projection)
    }
    if (input.seed?.spendingScores) {
      writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('spending-scores.json'), input.seed.spendingScores)
    }

    const snapshot = this.rebuild()
    return {
      importedRawFiles,
      importedOverrides,
      importedCashSnapshots,
      importedHoldingSnapshots,
      importedQuotes,
      snapshot
    }
  }

  /**
   * Read-only folder import for Pi CLI / Pi tools (`financials_import_legacy_folder`).
   * Never exposed over renderer RPC.
   */
  importLegacyFolderFromDisk(
    sourceFolderPath: string,
    seed?: LegacyStateSeed
  ): ImportLegacyResult {
    if (!sourceFolderPath || sourceFolderPath.includes('\0')) {
      throw new FinancialsSecurityError('Invalid source folder path.')
    }
    const resolvedSrc = path.resolve(sourceFolderPath)
    if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isDirectory()) {
      throw new FinancialsNotFoundError(`Source folder not found: "${sourceFolderPath}"`)
    }
    const realSrc = fs.realpathSync(resolvedSrc)
    const canonicalRoot = canonicalizePath(this.rootDir)
    if (realSrc === canonicalRoot || realSrc.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new FinancialsSecurityError('Source folder cannot point inside the Financials store.')
    }

    const files: Array<{ relPath: string; contentBase64: string }> = []
    const collectDir = (subDir: string, exts: string[]): void => {
      const base = path.join(realSrc, subDir)
      if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) return
      const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue
          const full = path.join(dir, entry.name)
          const realEntry = fs.realpathSync(full)
          const relToSrc = path.relative(realSrc, realEntry)
          if (relToSrc.startsWith('..') || path.isAbsolute(relToSrc)) {
            throw new FinancialsSecurityError(`Symlink escapes source folder: "${full}"`)
          }
          if (entry.isDirectory()) {
            walk(full)
          } else if (
            entry.isFile() &&
            exts.some((ext) => entry.name.toLowerCase().endsWith(ext))
          ) {
            const relPosix = path.relative(realSrc, full).split(path.sep).join('/')
            files.push({
              relPath: relPosix,
              contentBase64: fs.readFileSync(full).toString('base64')
            })
          }
        }
      }
      walk(base)
    }

    collectDir('raw', ['.csv'])
    collectDir('config', ['.json', '.csv'])
    collectDir('state', ['.json', '.csv'])
    const latestQuotesPath = path.join(realSrc, 'data', 'latest-quotes.json')
    if (fs.existsSync(latestQuotesPath) && fs.statSync(latestQuotesPath).isFile()) {
      files.push({
        relPath: 'data/latest-quotes.json',
        contentBase64: fs.readFileSync(latestQuotesPath).toString('base64')
      })
    }
    collectDir('data/valuation-history', ['.json'])

    return this.importLegacyFiles({ files, seed })
  }

  /**
   * Read-only single CSV file import for Pi CLI / Pi tools (`financials_import_csv`).
   * Never exposed over renderer RPC.
   */
  importRawCsvFromDisk(
    sourceFilePath: string,
    opts?: { batchDate?: string; adapter?: ImportRawCsvInput['adapter']; profileId?: string; accountOverride?: string }
  ): ImportRawCsvResult {
    if (!sourceFilePath || sourceFilePath.includes('\0')) {
      throw new FinancialsSecurityError('Invalid source CSV file path.')
    }
    const resolved = path.resolve(sourceFilePath)
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new FinancialsNotFoundError(`CSV file not found: "${sourceFilePath}"`)
    }
    const realFile = fs.realpathSync(resolved)
    const canonicalRoot = canonicalizePath(this.rootDir)
    if (realFile === canonicalRoot || realFile.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new FinancialsSecurityError('Source CSV cannot point inside the Financials store.')
    }
    const bytes = fs.readFileSync(realFile)
    const filename = path.basename(realFile)
    return this.importRawCsv({
      filename,
      contentBase64: bytes.toString('base64'),
      batchDate: opts?.batchDate,
      adapter: opts?.adapter,
      profileId: opts?.profileId,
      accountOverride: opts?.accountOverride
    })
  }

  setTransactionOverride(input: SetOverrideInput): FinancialsSnapshot {
    const tid = input.transactionId?.trim()
    if (!tid) throw new FinancialsValidationError('transactionId is required')
    if (input.flow && !VALID_FLOW_SET.has(input.flow)) {
      throw new FinancialsValidationError(`Invalid flow "${input.flow}"`)
    }

    if (
      input.baseAmountMinorOverride !== undefined &&
      input.baseAmountMinorOverride !== null
    ) {
      assertFiniteNumber(input.baseAmountMinorOverride, 'baseAmountMinorOverride')
    }

    const overrides = this.readOverrides()
    const idx = overrides.findIndex((o) => o.transactionId === tid)
    const prev = idx >= 0 ? overrides[idx] : null
    const hasClassificationUpdate =
      (input.flow !== undefined && input.flow !== '') ||
      (input.category !== undefined && input.category.trim() !== '')
    const next: TransactionOverride = {
      transactionId: tid,
      flow: input.flow !== undefined ? input.flow : (prev?.flow ?? ''),
      category: input.category !== undefined ? input.category.trim() : (prev?.category ?? ''),
      note: input.note !== undefined ? input.note : (prev?.note ?? ''),
      resolved:
        input.resolved !== undefined
          ? input.resolved
          : (prev?.resolved ?? hasClassificationUpdate),
      baseAmountMinorOverride:
        input.baseAmountMinorOverride !== undefined
          ? input.baseAmountMinorOverride
          : (prev?.baseAmountMinorOverride ?? null)
    }

    if (idx >= 0) overrides[idx] = next
    else overrides.push(next)

    this.writeOverrides(overrides)
    return this.rebuild()
  }

  deleteTransactionOverride(transactionId: string): FinancialsSnapshot {
    const tid = transactionId.trim()
    const overrides = this.readOverrides()
    const next = overrides.filter((o) => o.transactionId !== tid)
    this.writeOverrides(next)
    return this.rebuild()
  }

  addManualTransaction(input: ManualTransactionInput): { transactionId: string; snapshot: FinancialsSnapshot } {
    if (!isValidIsoDate(input.date)) {
      throw new FinancialsValidationError(`Invalid date "${input.date}"`)
    }
    if (!VALID_FLOW_SET.has(input.flow)) {
      throw new FinancialsValidationError(`Invalid flow "${input.flow}"`)
    }
    const safeAmountMinor = Math.round(assertFiniteNumber(input.amountMinor, 'amountMinor'))
    if (input.baseAmountMinor !== undefined && input.baseAmountMinor !== null) {
      assertFiniteNumber(input.baseAmountMinor, 'baseAmountMinor')
    }
    const settings = this.readSettings()
    const currency = (input.currency || settings.baseCurrency).trim().toUpperCase()
    const baseAmountMinor =
      input.baseAmountMinor !== undefined
        ? input.baseAmountMinor === null
          ? null
          : Math.round(input.baseAmountMinor)
        : currency === settings.baseCurrency.toUpperCase()
          ? safeAmountMinor
          : null

    const id = `manual-${crypto.randomUUID().slice(0, 12)}`
    const items = this.readManualTransactions()
    items.push({
      transactionId: id,
      bank: input.bank?.trim() || 'Manual',
      account: input.account.trim() || 'Manual',
      date: input.date,
      operationDate: input.operationDate?.trim() || input.date,
      description: input.description.trim(),
      amountMinor: safeAmountMinor,
      baseAmountMinor,
      currency,
      balanceMinor: null,
      feeMinor: 0,
      sourceCategory: '',
      sourceType: 'Manual entry',
      sourceDetail: '',
      sourceReference: '',
      sourceFile: 'state/manual-transactions.csv',
      sourceRow: 0,
      isManual: true,
      flow: input.flow,
      category: input.category.trim() || 'Uncategorized',
      note: input.note ?? '',
      overrideApplied: false,
      overrideResolved: false,
      transferGroup: '',
      matchStatus: 'Not applicable',
      month: input.date.slice(0, 7),
      inReport: true,
      reviewReason: '',
      incomeMinor: 0,
      spendingMinor: 0,
      cashWithdrawalMinor: 0,
      unclassifiedOutMinor: 0
    })
    this.writeManualTransactions(items)
    return { transactionId: id, snapshot: this.rebuild() }
  }

  updateManualTransaction(
    transactionId: string,
    patch: Partial<ManualTransactionInput>
  ): FinancialsSnapshot {
    const items = this.readManualTransactions()
    const idx = items.findIndex((t) => t.transactionId === transactionId)
    if (idx < 0) {
      throw new FinancialsNotFoundError(`Manual transaction "${transactionId}" not found.`)
    }
    const cur = items[idx]
    if (patch.date && !isValidIsoDate(patch.date)) {
      throw new FinancialsValidationError(`Invalid date "${patch.date}"`)
    }
    if (patch.flow && !VALID_FLOW_SET.has(patch.flow)) {
      throw new FinancialsValidationError(`Invalid flow "${patch.flow}"`)
    }
    if (patch.amountMinor !== undefined) {
      assertFiniteNumber(patch.amountMinor, 'amountMinor')
    }
    if (patch.baseAmountMinor !== undefined && patch.baseAmountMinor !== null) {
      assertFiniteNumber(patch.baseAmountMinor, 'baseAmountMinor')
    }
    items[idx] = {
      ...cur,
      date: patch.date ?? cur.date,
      operationDate: patch.operationDate ?? cur.operationDate,
      account: patch.account ?? cur.account,
      bank: patch.bank ?? cur.bank,
      description: patch.description ?? cur.description,
      amountMinor: patch.amountMinor !== undefined ? Math.round(patch.amountMinor) : cur.amountMinor,
      currency: patch.currency ? patch.currency.toUpperCase() : cur.currency,
      baseAmountMinor: patch.baseAmountMinor !== undefined ? patch.baseAmountMinor : cur.baseAmountMinor,
      flow: patch.flow ?? cur.flow,
      category: patch.category ?? cur.category,
      note: patch.note ?? cur.note
    }
    this.writeManualTransactions(items)
    return this.rebuild()
  }

  deleteManualTransaction(transactionId: string): FinancialsSnapshot {
    const items = this.readManualTransactions()
    const next = items.filter((t) => t.transactionId !== transactionId)
    if (next.length === items.length) {
      throw new FinancialsNotFoundError(`Manual transaction "${transactionId}" not found.`)
    }
    this.writeManualTransactions(next)
    return this.rebuild()
  }

  updateSettings(patch: Partial<FinancialsSettings>): FinancialsSnapshot {
    const cur = this.readSettings()
    const mergedSchedule = {
      ...cur.quoteRefreshSchedule,
      ...(patch.quoteRefreshSchedule ?? {})
    }
    if (!isValidScheduleTime(mergedSchedule.time)) {
      throw new FinancialsValidationError(
        `Invalid quote refresh schedule time "${mergedSchedule.time}": expected HH:MM (24-hour)`
      )
    }
    if (!isValidTimeZone(mergedSchedule.timezone)) {
      throw new FinancialsValidationError(
        `Invalid quote refresh timezone "${mergedSchedule.timezone}"`
      )
    }
    const mergedCategories =
      patch.categories !== undefined
        ? Array.from(
            new Set(
              patch.categories
                .map((c) => (typeof c === 'string' ? c.trim() : ''))
                .filter(Boolean)
            )
          )
        : cur.categories
    if (mergedCategories.length === 0) {
      throw new FinancialsValidationError('At least one category must be defined in settings.')
    }

    const next: FinancialsSettings = {
      ...cur,
      ...patch,
      categories: mergedCategories,
      quoteRefreshSchedule: {
        enabled: Boolean(mergedSchedule.enabled),
        time: mergedSchedule.time.trim(),
        timezone: mergedSchedule.timezone.trim(),
        mode: mergedSchedule.mode === 'latest' ? 'latest' : 'close'
      },
      spendingGroups: { ...cur.spendingGroups, ...(patch.spendingGroups ?? {}) },
      spendingScore: { ...cur.spendingScore, ...(patch.spendingScore ?? {}) },
      reviewRules: { ...cur.reviewRules, ...(patch.reviewRules ?? {}) }
    }
    writeAtomicJson(this.vaultPath, this.rootDir, this.configPath('settings.json'), next)
    return this.rebuild()
  }

  upsertCashSnapshot(snap: CashSnapshot): FinancialsSnapshot {
    if (!isValidIsoDate(snap.asOf)) {
      throw new FinancialsValidationError(`Invalid cash snapshot date "${snap.asOf}"`)
    }
    if (!snap.account.trim()) {
      throw new FinancialsValidationError('Cash snapshot account is required')
    }
    const balance = assertFiniteNumber(snap.balance, 'cash snapshot balance')
    const snaps = this.readCashSnapshots()
    const idx = snaps.findIndex(
      (s) => s.account === snap.account.trim() && s.asOf === snap.asOf
    )
    const clean: CashSnapshot = {
      asOf: snap.asOf,
      account: snap.account.trim(),
      currency: (snap.currency || 'EUR').trim().toUpperCase(),
      balance,
      source: snap.source.trim() || 'User confirmation'
    }
    if (idx >= 0) snaps[idx] = clean
    else snaps.push(clean)
    this.writeCashSnapshots(snaps)
    return this.rebuild()
  }

  deleteCashSnapshot(account: string, asOf: string): FinancialsSnapshot {
    const snaps = this.readCashSnapshots().filter(
      (s) => !(s.account === account && s.asOf === asOf)
    )
    this.writeCashSnapshots(snaps)
    return this.rebuild()
  }

  upsertHoldingSnapshot(snap: HoldingSnapshot): FinancialsSnapshot {
    if (!isValidIsoDate(snap.asOf)) {
      throw new FinancialsValidationError(`Invalid holding snapshot date "${snap.asOf}"`)
    }
    if (!snap.account.trim() || !snap.instrument.trim()) {
      throw new FinancialsValidationError('Holding snapshot account and instrument are required')
    }
    const units = assertFiniteNumber(snap.units, 'holding snapshot units')
    const costBasisBase =
      snap.costBasisBase !== undefined && snap.costBasisBase !== null
        ? assertFiniteNumber(snap.costBasisBase, 'holding snapshot costBasisBase')
        : null
    const snaps = this.readHoldingSnapshots()
    const idx = snaps.findIndex(
      (s) =>
        s.account === snap.account.trim() &&
        s.instrument === snap.instrument.trim() &&
        s.asOf === snap.asOf
    )
    const clean: HoldingSnapshot = {
      asOf: snap.asOf,
      account: snap.account.trim(),
      instrument: snap.instrument.trim(),
      units,
      costBasisBase,
      source: snap.source.trim() || 'User confirmation'
    }
    if (idx >= 0) snaps[idx] = clean
    else snaps.push(clean)
    this.writeHoldingSnapshots(snaps)
    return this.rebuild()
  }

  deleteHoldingSnapshot(account: string, instrument: string, asOf: string): FinancialsSnapshot {
    const snaps = this.readHoldingSnapshots().filter(
      (s) => !(s.account === account && s.instrument === instrument && s.asOf === asOf)
    )
    this.writeHoldingSnapshots(snaps)
    return this.rebuild()
  }

  updatePriceSources(next: PriceSourcesConfig): FinancialsSnapshot {
    writeAtomicJson(this.vaultPath, this.rootDir, this.configPath('price-sources.json'), next)
    return this.rebuild()
  }

  updateRecurringMerchants(rules: RecurringMerchantRule[]): FinancialsSnapshot {
    writeAtomicJson(this.vaultPath, this.rootDir, this.configPath('recurring-merchants.json'), rules)
    return this.rebuild()
  }

  async refreshPrices(opts: {
    mode: 'close' | 'latest'
    now?: Date
    scheduledSlot?: string
  }): Promise<{ valuation: ValuationSnapshot; snapshot: FinancialsSnapshot }> {
    const now = opts.now ?? new Date()
    const prevStatus = this.readQuoteRefreshStatus()
    const priceSources = this.readPriceSources()
    let quotesFile: LatestQuotesFile
    try {
      quotesFile = await fetchLiveQuotes(priceSources, opts.mode, now, this.httpGet)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.writeQuoteRefreshStatus({
        lastAttemptAt: now.toISOString(),
        lastSuccessAt: prevStatus.lastSuccessAt,
        lastScheduledSlot: opts.scheduledSlot ?? prevStatus.lastScheduledSlot,
        lastError: `Quote refresh failed: ${message}`
      })
      throw err
    }

    writeAtomicJson(this.vaultPath, this.rootDir, this.derivedPath('latest-quotes.json'), quotesFile)

    const safeStamp = quotesFile.retrievedAt.replaceAll(':', '').replaceAll('+', '_')
    const histName = assertSafeFilenameSegment(`${safeStamp}-${opts.mode}.json`, 'history filename')
    writeAtomicJson(
      this.vaultPath,
      this.rootDir,
      path.join(this.rootDir, 'derived', 'valuation-history', histName),
      quotesFile
    )

    const errEntries = Object.entries(quotesFile.errors)
    if (errEntries.length > 0) {
      const summary = errEntries
        .slice(0, 3)
        .map(([k, v]) => `${k}: ${v}`)
        .join('; ')
      const extra = errEntries.length > 3 ? ` (+${errEntries.length - 3} more)` : ''
      this.writeQuoteRefreshStatus({
        lastAttemptAt: now.toISOString(),
        lastSuccessAt: prevStatus.lastSuccessAt,
        lastScheduledSlot: opts.scheduledSlot ?? prevStatus.lastScheduledSlot,
        lastError: `Quote refresh failed (${summary}${extra})`
      })
    } else {
      this.writeQuoteRefreshStatus({
        lastAttemptAt: now.toISOString(),
        lastSuccessAt: now.toISOString(),
        lastScheduledSlot: opts.scheduledSlot ?? prevStatus.lastScheduledSlot,
        lastError: null
      })
    }

    const snapshot = this.rebuild({ todayIso: now.toISOString().slice(0, 10) })
    return { valuation: snapshot.valuation, snapshot }
  }

  async runScheduledQuoteRefreshIfDue(
    now: Date = new Date()
  ): Promise<{ ran: boolean; ok: boolean; error: string | null }> {
    if (!this.isInitialized()) {
      return { ran: false, ok: true, error: null }
    }
    const settings = this.readSettings()
    const status = this.readQuoteRefreshStatus()
    const check = isScheduledQuoteRefreshDue(settings.quoteRefreshSchedule, status, now)
    if (!check.due) {
      return { ran: false, ok: true, error: status.lastError }
    }
    try {
      const res = await this.refreshPrices({
        mode: settings.quoteRefreshSchedule.mode,
        now,
        scheduledSlot: check.slotDate
      })
      const nextErr = res.snapshot.quoteRefreshStatus.lastError
      return { ran: true, ok: nextErr === null, error: nextErr }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ran: true, ok: false, error: message }
    }
  }

  setSpendingScoreNote(month: string, note: SpendingScoreNote): FinancialsSnapshot {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new FinancialsValidationError(`Invalid month "${month}": expected YYYY-MM`)
    }
    const notes = this.readSpendingScoreNotes()
    notes[month] = {
      recommendation: note.recommendation,
      updatedAt: note.updatedAt || new Date().toISOString()
    }
    writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('spending-scores.json'), notes)
    return this.getSnapshot()
  }

  updateNetWorth(next: NetWorthState): FinancialsSnapshot {
    writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('net-worth.json'), netWorthFallbackSafe(next))
    return this.getSnapshot()
  }

  updateProjection(next: ProjectionState): FinancialsSnapshot {
    writeAtomicJson(this.vaultPath, this.rootDir, this.statePath('projection.json'), next)
    return this.getSnapshot()
  }
}

export { detectCsvAdapter }
