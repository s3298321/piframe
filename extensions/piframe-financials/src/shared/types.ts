/**
 * Authoritative shared types for `piframe-financials` (pure accounting engine,
 * file-backed store, Electron main RPCs, Pi extension tools, and glass-shell UI).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-financials'
export const FINANCIALS_REL_ROOT = '.pi/piframe-extension-data/piframe-financials'
export const EVENT_FINANCIALS_CHANGED = 'financials.changed'

// =============================================================================
// piframe Host Context Contracts
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface VaultFileLayerStatus {
  registered: boolean
  extensionId: string | null
  label: string | null
  initialized: boolean
  locked: boolean
  promptEntryUrl: string | null
  protectedFileCount: number
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: VaultTreeNode[]
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface FileTreeContextActionProvider {
  getContextActions: (
    vaultPath: string,
    node: VaultTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionBackendFileLayerApi {
  getStatus: () => VaultFileLayerStatus
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  lock: () => void
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  services: ExtensionBackendServicesApi
  fileLayer: ExtensionBackendFileLayerApi
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (
    handler: (event: { extensionId: string; event: string; payload?: unknown }) => void
  ) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string | null
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly navigation?: ExtensionNavigationApi
  readonly getTheme?: () => ThemeState
  readonly onThemeChange?: (cb: (theme: ThemeState) => void) => () => void
  readonly sendQuoteToChat?: (quote: ChatQuote) => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly vaultPath: string | null
  readonly projectTrusted?: boolean
  readonly theme?: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings?: ExtensionSettingsApi
  readonly onClose?: () => void
}

// =============================================================================
// Financials Canonical Enums & Navigation
// =============================================================================

export const CANONICAL_FLOWS = [
  'Expense',
  'Refund',
  'Income',
  'Internal transfer',
  'Investment transfer',
  'FX transfer',
  'Cash withdrawal',
  'Capital payment',
  'Unclassified outflow',
  'Unclassified inflow'
] as const

export type FinancialsFlow = (typeof CANONICAL_FLOWS)[number]

export const SPENDING_GROUPS = ['Necessities', 'Justifiable', 'Unjustifiable'] as const
export type SpendingGroup = (typeof SPENDING_GROUPS)[number]

export const FINANCIALS_TABS = [
  'overview',
  'spending',
  'net-worth',
  'portfolio',
  'ledger'
] as const
export type FinancialsTab = (typeof FINANCIALS_TABS)[number]

export type FinancialsSheetKind = 'import' | null

export type CsvAdapterId =
  | 'caisse-epargne-fr'
  | 'revolut-consolidated-fr'
  | 'revolut-cfd-statement'
  | 'generic-csv'

export type CsvAdapterSelection = 'auto' | CsvAdapterId

export interface FinancialsActiveContext {
  tab: FinancialsTab
  subview: string | null
  selectedMonth: string | null
  selectedTransactionId: string | null
  openSheet: FinancialsSheetKind
}

export interface FinancialsNavigationPayload {
  tab?: FinancialsTab
  subview?: string | null
  month?: string | null
  transactionId?: string | null
  sheet?: FinancialsSheetKind
}

export interface FinancialsGlobalBridge {
  vaultPath: string | null
  getActiveContext: () => FinancialsActiveContext
  notifyChanged: () => void
}

// =============================================================================
// Config Models (`config/`)
// =============================================================================

export interface CsvImportProfile {
  id: string
  name: string
  bank: string
  account: string
  delimiter: ',' | ';' | '\t'
  encoding: 'utf-8' | 'windows-1252'
  skipRows: number
  dateFormat: 'auto' | 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY' | 'DD.MM.YY'
  decimalSeparator: '.' | ','
  defaultCurrency: string
  columns: {
    date: string
    operationDate?: string
    description: string
    amount?: string
    debit?: string
    credit?: string
    currency?: string
    baseAmount?: string
    balance?: string
    sourceCategory?: string
    sourceType?: string
    reference?: string
  }
}

export interface AccountRule {
  id: string
  accountPattern?: string
  descriptionPattern?: string
  sourceCategoryPattern?: string
  direction?: 'inflow' | 'outflow' | 'any'
  flow: FinancialsFlow
  category: string
  note?: string
}

export interface AccountCoverageConfig {
  activeFrom?: string
  excludeFromCoverage?: boolean
  coverageStart?: string
  coverageEnd?: string
}

export interface RebatePairRule {
  rebateMerchant: string
  chargeMerchant: string
  sameDayOnly: boolean
}

export interface EmployerReimbursementRule {
  payerMerchant: string
  category: string
  windowDays: number
}

export interface SpendingGroupsConfig {
  necessityMerchants: string[]
  necessityCategories: string[]
  justifiableCategories: string[]
  unplannedRequiredCategory: string
  unplannedOptionalCategory: string
}

export interface SpendingScoreConfig {
  maxScore: number
  redPenaltyUnit: number
  yellowPenaltyUnit: number
  scoreRecommendationsFromMonth?: string
}

export interface ReviewRulesConfig {
  omitUnmatchedOwnAccountTransfers: boolean
  omitCashWithdrawals: boolean
}

export interface QuoteRefreshSchedule {
  enabled: boolean
  /** 24-hour local time in HH:MM format, e.g. '20:00' */
  time: string
  /** IANA timezone identifier, e.g. 'Europe/Paris' (CET/CEST) */
  timezone: string
  mode: 'close' | 'latest'
}

export interface QuoteRefreshStatus {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastScheduledSlot: string | null
  lastError: string | null
}

export const DEFAULT_CATEGORIES: readonly string[] = [
  'Bank fees',
  'Books and newsagents',
  'Clothing and equipment',
  'Digital subscriptions',
  'Education',
  'Employer benefits',
  'Entertainment',
  'Fitness',
  'Food delivery',
  'Groceries',
  'Health',
  'Insurance',
  'Laundry',
  'Own-account transfer',
  'Personal care',
  'Phone and internet',
  'Postage',
  'Property purchase deposit',
  'Rent and housing',
  'Restaurants and cafes',
  'Salary',
  'Shopping and electronics',
  'Software and cloud',
  'Taxes and administration',
  'Tobacco and vaping',
  'Transport',
  'Travel and accommodation',
  'Uncategorized',
  'Unplanned - optional',
  'Unplanned - required',
  'Utilities'
]

export interface FinancialsSettings {
  baseCurrency: string
  reportStart: string
  reportEnd: string
  transferWindowDays: number
  categories: string[]
  quoteRefreshSchedule: QuoteRefreshSchedule
  merchantRules: Array<[string, string]>
  sourceCategoryMap: Record<string, string>
  accountRules: AccountRule[]
  spendingGroups: SpendingGroupsConfig
  spendingScore: SpendingScoreConfig
  reviewRules: ReviewRulesConfig
  rebatePairs: RebatePairRule[]
  employerReimbursementRules: EmployerReimbursementRule[]
  manualRefundLinks: Record<string, string>
  accounts: Record<string, AccountCoverageConfig>
  csvProfiles: CsvImportProfile[]
}

export interface TransactionOverride {
  transactionId: string
  flow: FinancialsFlow | ''
  category: string
  note: string
  resolved?: boolean
  baseAmountMinorOverride?: number | null
}

export interface CashSnapshot {
  asOf: string
  account: string
  currency: string
  balance: number
  source: string
}

export interface HoldingSnapshot {
  asOf: string
  account: string
  instrument: string
  units: number
  costBasisBase?: number | null
  source: string
}

export interface EquityPriceSource {
  symbol: string
  currency: string
  isin?: string
  exchange?: string
  note?: string
}

export interface PriceSourcesConfig {
  equities: Record<string, EquityPriceSource>
  crypto: Record<string, string>
  equityFeed: string
  cryptoFeed: string
  fxFeed: string
}

export interface RecurringMerchantRule {
  id: string
  name: string
  aliases: string[]
  cadence: string
  note: string
}

// =============================================================================
// Ledger, Investment, Transfer & Quality Models (`derived/`)
// =============================================================================

export interface RawParsedTransaction {
  transactionId: string
  bank: string
  account: string
  date: string
  operationDate: string
  description: string
  amountMinor: number
  baseAmountMinor: number | null
  currency: string
  balanceMinor: number | null
  feeMinor: number
  sourceCategory: string
  sourceType: string
  sourceDetail: string
  sourceReference: string
  sourceFile: string
  sourceRow: number
  isManual?: boolean
}

export interface CashTransaction extends RawParsedTransaction {
  flow: FinancialsFlow
  category: string
  note: string
  overrideApplied: boolean
  overrideResolved: boolean
  transferGroup: string
  matchStatus: string
  month: string
  inReport: boolean
  reviewReason: string
  incomeMinor: number
  spendingMinor: number
  cashWithdrawalMinor: number
  unclassifiedOutMinor: number
}

export interface InvestmentEvent {
  eventId: string
  date: string
  assetClass: 'Stocks' | 'CFD' | 'Crypto'
  event: 'Acquisition' | 'Sale' | 'Staking' | 'Dividend' | 'Other broker event'
  instrument: string
  symbol: string
  quantityNano: string
  quantity: number
  grossBase: number
  soldCostBase: number
  gainBase: number
  feeBase: number
  taxBase: number
  netSaleResultBase: number
  acquisitionDate: string
  sourceFile: string
  sourceRow: number
  /** Preserved raw native USD amounts for CFD supplement 1:1 matching */
  rawCloseValueUsd?: number | null
  rawOpenValueUsd?: number | null
  rawGrossPnlUsd?: number | null
}

export interface TransferMatch {
  transferGroup: string
  outTransactionId: string
  inTransactionId: string
  outAccount: string
  inAccount: string
  outDate: string
  inDate: string
  outAmountMinor: number
  inAmountMinor: number
  currency: string
  dayGap: number
  method: string
  note: string
}

export interface ReviewQueueItem {
  transactionId: string
  date: string
  account: string
  description: string
  baseAmountMinor: number | null
  amountMinor: number
  currency: string
  flow: FinancialsFlow
  category: string
  reason: string
  note: string
}

export interface ProvenanceRecord {
  recordId: string
  sourceFile: string
  sourceSha256: string
  sourceRow: number
}

export interface QualityCheck {
  check: string
  sourceFile: string
  sourceRow: number
  difference: number
  status: 'OK' | 'Opening inferred' | 'Review'
  note: string
}

export interface InvestmentControl {
  assetClass: 'Stocks' | 'CFD' | 'Crypto'
  metric: string
  sourceValueBase: number
  sourceFile: string
  sourceRow: number
}

export interface InvestmentControlResult {
  assetClass: 'Stocks' | 'CFD' | 'Crypto'
  metric: string
  sourceSummaryBase: number
  detailSumBase: number
  differenceBase: number
  status: string
}

export interface ExportedCashBalance {
  account: string
  asOf: string
  currency: string
  balance: number
  sourceFile: string
  note: string
}

export interface ImportManifestEntry {
  file: string
  sha256: string
  adapter: CsvAdapterId
  bank: string
  encoding: string
  role: 'primary' | 'cfd-supplement'
  firstDate: string | null
  lastDate: string | null
  cashTransactions: number
  investmentEvents: number
}

export interface CfdClosedTrade {
  recordId: string
  dateOpened: string
  dateClosed: string
  symbol: string
  securityName: string
  direction: 'Buy (Long)' | 'Sell (Short)'
  quantity: number
  leverage: string
  openPrice: number
  closePrice: number
  openValueUsd: number
  closeValueUsd: number
  grossPnlUsd: number
  currency: string
  sourceFile: string
  sourceRow: number
  matchedEventId?: string
  originalSourceRow?: number
  grossPnlBaseFromOriginal?: number
}

export interface CfdFee {
  recordId: string
  date: string
  description: string
  symbol: string
  amountUsd: number
  currency: string
  sourceFile: string
  sourceRow: number
}

export interface CfdSignAuditRow {
  sourceRow: number
  saleDate: string
  instrument: string
  saleValueBase: number
  purchaseValueBase: number
  saleMinusPurchaseBase: number
  reportedGainBase: number
  gapBase: number
  reversed: boolean
}

export interface CfdSignAuditSummary {
  rows: CfdSignAuditRow[]
  reversedCount: number
  totalCount: number
  saleValueBase: number
  purchaseValueBase: number
  recapDiffBase: number
  reportedGainBase: number
  totalGapBase: number
}

export interface CfdReconciliation {
  hasDedicatedStatement: boolean
  sources: Array<{ file: string; sha256: string }>
  closedTradesCount: number
  longTrades: number
  shortTrades: number
  matchedOriginalTrades: number
  grossPnlUsd: number
  feeTotalsUsd: Record<string, number>
  netPnlUsd: number
  grossPnlBaseOriginal: number
  netPnlBase: number | null
  status: string
  closedTrades: CfdClosedTrade[]
  fees: CfdFee[]
  signAudit: CfdSignAuditSummary
}

// =============================================================================
// Overview, Monthly, Spending & Score Models
// =============================================================================

export interface AccountCoverageWindow {
  account: string
  firstDate: string
  lastDate: string
  activeFrom?: string
  excluded: boolean
}

export type AccountCoverageMap = Record<string, AccountCoverageWindow>

export interface ComparablePeriodSummary {
  label: string
  startDate: string
  endDate: string
  incomeMinor: number
  netSpendMinor: number
  cashAndUnknownMinor: number
}

export interface OverviewSummary {
  reportStart: string
  reportEnd: string
  baseCurrency: string
  incomeMinor: number
  netSpendingMinor: number
  cashWithdrawalsMinor: number
  unclassifiedOutflowsMinor: number
  residualMinor: number
  capitalPaymentsMinor: number
  unclassifiedInflowsMinor: number
  netInvestmentOutflowMinor: number
  transactionCount: number
  investmentEventCount: number
  matchedTransferPairs: number
  matchedTransferVolumeMinor: number
  runningBalanceDiscrepancies: number
  fullMonthAvgSpendingMinor: number | null
  comparablePeriods: ComparablePeriodSummary[]
}

export interface MonthlyCashFlowRow {
  month: string
  incomeMinor: number
  netSpendMinor: number
  cashMinor: number
  unknownOutMinor: number
  residualMinor: number
  capitalMinor: number
  investmentNetOutMinor: number
  coverage: 'Full month' | 'Partial month'
  coverageDetail: string
}

export interface CategoryBreakdownRow {
  category: string
  netMinor: number
  group: SpendingGroup
  transactionCount: number
}

export interface RefundAttributionRow {
  creditId: string
  refundDate: string
  payer: string
  creditMinor: number
  purchaseDate: string
  purchaseId: string
  appliedMinor: number
  basis: string
}

export interface MonthlySpendingGroupRow {
  month: string
  necessitiesMinor: number
  justifiableMinor: number
  unjustifiableMinor: number
  totalMinor: number
}

export interface ReductionTargetRow {
  category: string
  group: 'Justifiable' | 'Unjustifiable'
  netMinor: number
  transactionCount: number
}

export interface SpendingAnalysisSummary {
  startDate: string
  endDate: string
  necessitiesMinor: number
  justifiableMinor: number
  unjustifiableMinor: number
  yellowPlusRedMinor: number
  totalMinor: number
  monthly: MonthlySpendingGroupRow[]
  reductionTargets: ReductionTargetRow[]
  refunds: RefundAttributionRow[]
}

export interface SpendingScoreNote {
  recommendation: string
  updatedAt?: string
}

export interface SpendingScoreCategoryDriver {
  category: string
  group: 'Justifiable' | 'Unjustifiable'
  netMinor: number
  count: number
}

export interface SpendingScoreRow {
  month: string
  score: number
  redMinor: number
  yellowMinor: number
  necessitiesMinor: number
  coverageStatus: 'Full month' | 'Partial' | 'In progress'
  coverageLabel: string
  provisional: boolean
  recommendation: string
  drivers: SpendingScoreCategoryDriver[]
}

export interface RecurringMerchantSummary {
  id: string
  name: string
  aliases: string[]
  cadence: string
  note: string
  chargeCount: number
  netMinor: number
  latestDate: string | null
  latestMinor: number | null
}

// =============================================================================
// Portfolio & Valuation Models
// =============================================================================

export interface InferredPosition {
  assetClass: 'Stocks' | 'Crypto'
  instrument: string
  bought: number
  sold: number
  stakingUnits: number
  inferredUnits: number
  inferredUnitsNano: string
  firstAcquisitionDate: string | null
  latestEventDate: string | null
}

export interface MergedHolding {
  account: string
  assetClass: 'Stocks' | 'Crypto' | 'Other'
  instrument: string
  units: number
  unitsNano: string
  basis: 'inferred' | 'confirmed'
  unitsAsOf: string
  splitCheckAfter: string
  costBasisBase: number | null
  staleSnapshotWarning: string | null
}

export interface SplitEventRecord {
  date: number
  numerator: number
  denominator: number
  splitRatio?: string
}

export interface ParsedQuote {
  price: number
  currency: string
  quoteAt: string
  quoteKind: string
  marketDate: string
  sourceUrl: string
  sourceName: string
  coinId?: string
  ageDays?: number
  splits: SplitEventRecord[]
}

export interface LatestQuotesFile {
  retrievedAt: string
  mode: 'close' | 'latest'
  quotes: Record<string, ParsedQuote>
  errors: Record<string, string>
  fxUnitsPerEur: Record<string, number>
  fxDate: string | null
  fxSource: string
}

export interface ValuedHoldingRow {
  account: string
  instrument: string
  assetClass: 'Stocks' | 'Crypto' | 'Other'
  units: number
  basis: 'inferred' | 'confirmed'
  unitsAsOf: string
  price: number | null
  currency: string | null
  basePerUnitCurrency: number | null
  valueBase: number | null
  costBasisBase: number | null
  quoteAt: string
  quoteKind: string
  sourceUrl: string
  status: string
  hasWarning: boolean
}

export interface RecordedCashRow {
  account: string
  asOf: string
  currency: string
  nativeBalance: number
  baseBalance: number | null
  source: string
  basis: 'confirmed' | 'exported'
  fxWarning: string | null
}

export interface ValuationSnapshot {
  retrievedAt: string | null
  mode: 'close' | 'latest' | null
  baseCurrency: string
  holdingsValuedBase: number | null
  pricedCount: number
  totalHoldingsCount: number
  recordedCashBase: number | null
  cashHasMissingFx: boolean
  fxDate: string | null
  fxUnitsPerEur: Record<string, number>
  holdings: ValuedHoldingRow[]
  cash: RecordedCashRow[]
  warnings: string[]
  statusSummary: string
}

// =============================================================================
// Net Worth & Projection Models (`state/`)
// =============================================================================

export type AdditionalAccountType = 'asset' | 'retirement' | 'debt' | 'non_cash'

export interface AdditionalAccountEntry {
  id: string
  name: string
  type: AdditionalAccountType
  balance: number | null
  currency?: string
  unit?: string
  balanceDate: string
  sourceNote: string
}

export interface MortgageLedgerEntry {
  id: string
  postingDate: string
  principalRepaid: number
  newBorrowing: number
  loanReference: string
  note: string
}

export interface PropertyEntry {
  id: string
  name: string
  plannedContributionTotal: number | null
  escrowTransactionId: string | null
  escrowPaidManual: number | null
  escrowDate: string
  closingDate: string
  propertyValue: number | null
  valuationDate: string
  statementLoanBalance: number | null
  statementDate: string
  cashReconciledThrough: string
  mortgageLedger: MortgageLedgerEntry[]
  note: string
}

export interface NetWorthState {
  properties: PropertyEntry[]
  additionalAccounts: AdditionalAccountEntry[]
}

export interface ComputedProperty {
  id: string
  name: string
  stage: 'pre_closing' | 'completed'
  plannedContributionTotal: number | null
  escrowPaid: number | null
  remainingPlanned: number | null
  propertyValue: number | null
  statementLoanBalance: number | null
  principalPaidSinceStatement: number | null
  drawdownsSinceStatement: number | null
  mortgageOutstanding: number | null
  totalPrincipalLogged: number
  equity: number | null
  countedValue: number | null
  pendingReason: string | null
  raw: PropertyEntry
}

export interface NetWorthComputed {
  baseCurrency: string
  status: 'ok' | 'pending_inputs' | 'fx_unavailable'
  pendingReasons: string[]
  trackedNetWorth: number | null
  bankAndBrokerCash: number | null
  cashNote: string
  portfolioHoldings: number | null
  portfolioDate: string | null
  portfolioNote: string
  retirementSavings: number | null
  otherAssets: number | null
  propertiesTotal: number | null
  otherDebts: number | null
  nonCashItems: Array<{ id: string; name: string; balance: number; unit: string; balanceDate: string; sourceNote: string }>
  properties: ComputedProperty[]
  additionalAccounts: Array<AdditionalAccountEntry & { baseBalance: number | null; fxWarning: string | null }>
}

export interface ProjectionLoan {
  id: string
  name: string
  openingBalance: number
  annualRatePct: number
  monthlyPI: number
  firstDebitDate: string
  insuranceYear1: number
  insuranceYear2: number
}

export interface ProjectionProvision {
  id: string
  label: string
  monthlyAmount: number
}

export interface ProjectionMonthOverride {
  income?: number
  greenLiving?: number
  yellowCap?: number
  redCap?: number
  provisions?: number
}

export interface ProjectionState {
  title: string
  horizonMonths: number
  openingDate: string
  closingDate: string
  openingCash: number
  openingPortfolio: number
  openingRetirement: number
  openingPropertyValue: number
  monthlyIncomeTarget: number
  greenLivingTarget: number
  yellowTarget: number
  redTarget: number
  monthlyInvestmentCeiling: number
  annualPortfolioReturnPct: number
  reserveMonths: number
  minLiquidReserve: number
  stressTestIncome: number | null
  shockAmount: number
  loans: ProjectionLoan[]
  provisions: ProjectionProvision[]
  monthOverrides: Record<string, ProjectionMonthOverride>
  actualNetInvestedByMonth: Record<string, number | null>
  notes: string
}

export interface ProjectionMonthColumn {
  month: string
  incomeTarget: number
  greenTarget: number
  yellowTarget: number
  redTarget: number
  provisionsTotal: number
  mortgageInclInsurance: number
  totalSpendingAndDues: number
  cashLeftBeforeInvesting: number
  investTarget: number
  endCash: number
  cumulativeInvested: number
  endPortfolio: number
  endRetirement: number
  principalPaidThisMonth: number
  cumulativePrincipalPaid: number
  mortgageOutstanding: number
  loanBalancesById: Record<string, number>
  homeEquity: number
  trackedNetWorth: number
  netWorthGainSinceOpening: number
  netWorthGainThisMonth: number
  cashAboveReserve: number
  actualYellow: number | null
  actualRed: number | null
  spendingCapCheck: 'Within caps' | 'Over cap' | 'Partial month' | null
  actualSalary: number | null
  salaryTargetCheck: 'Met' | 'Below target' | null
  actualNetInvested: number | null
  investmentTargetCheck: 'Met' | 'Below target' | null
}

export interface ProjectionComputed {
  baseCurrency: string
  openingHomeEquity: number
  openingTrackedWealth: number
  provisionsTotal: number
  reserveTarget: number
  monthlySurplusAfterCaps: number
  targetSpendingScore: number
  openingGapToMinimum: number
  cashAfterShock: number
  firstInvestmentMonth: string | null
  totalPlannedContributions: number
  cumulativePrincipalPaid: number
  endingHomeEquity: number
  endingCash: number
  endingTrackedNetWorth: number
  stressTestSurplus: number | null
  months: ProjectionMonthColumn[]
}

// =============================================================================
// Full Workspace Snapshot & Query Contracts
// =============================================================================

export interface FinancialsSnapshot {
  initialized: boolean
  vaultPath: string | null
  baseCurrency: string
  settings: FinancialsSettings
  overview: OverviewSummary
  monthly: MonthlyCashFlowRow[]
  categories: CategoryBreakdownRow[]
  spendingAnalysis: SpendingAnalysisSummary
  spendingScores: SpendingScoreRow[]
  recurringMerchants: RecurringMerchantSummary[]
  netWorthState: NetWorthState
  netWorth: NetWorthComputed
  projectionState: ProjectionState
  projection: ProjectionComputed
  valuation: ValuationSnapshot
  inferredPositions: InferredPosition[]
  holdingSnapshots: HoldingSnapshot[]
  cashSnapshots: CashSnapshot[]
  priceSources: PriceSourcesConfig
  quoteRefreshStatus: QuoteRefreshStatus
  investmentControls: InvestmentControlResult[]
  cfdReconciliation: CfdReconciliation
  investmentEvents: InvestmentEvent[]
  transfers: TransferMatch[]
  reviewQueue: ReviewQueueItem[]
  manifest: ImportManifestEntry[]
  qualityChecks: QualityCheck[]
  accounts: string[]
  allCategories: string[]
  totalTransactionCount: number
}

export interface TransactionQueryFilter {
  search?: string
  account?: string
  flow?: FinancialsFlow | 'all'
  category?: string
  group?: SpendingGroup | 'all'
  startDate?: string
  endDate?: string
  reviewOnly?: boolean
  offset?: number
  limit?: number
}

export interface TransactionQueryResult {
  total: number
  offset: number
  limit: number
  items: CashTransaction[]
}

export interface SetOverrideInput {
  transactionId: string
  flow?: FinancialsFlow | ''
  category?: string
  note?: string
  resolved?: boolean
  baseAmountMinorOverride?: number | null
}

export interface ManualTransactionInput {
  date: string
  operationDate?: string
  account: string
  bank?: string
  description: string
  amountMinor: number
  currency: string
  baseAmountMinor?: number | null
  flow: FinancialsFlow
  category: string
  note?: string
}

export interface ImportRawCsvInput {
  filename: string
  contentBase64: string
  batchDate?: string
  adapter?: CsvAdapterSelection
  profileId?: string
  accountOverride?: string
}

export interface ImportRawCsvResult {
  archivedPath: string
  adapter: CsvAdapterId
  addedTransactions: number
  deduplicatedTransactions: number
  addedInvestmentEvents: number
  learnedOverridesCount: number
  snapshot: FinancialsSnapshot
}

export interface LegacyStateSeed {
  netWorth?: NetWorthState
  projection?: ProjectionState
  spendingScores?: Record<string, SpendingScoreNote>
}

export interface ImportLegacyFilesInput {
  files: Array<{ relPath: string; contentBase64: string }>
  seed?: LegacyStateSeed
}

export interface ImportLegacyResult {
  importedRawFiles: number
  importedOverrides: number
  importedCashSnapshots: number
  importedHoldingSnapshots: number
  importedQuotes: boolean
  snapshot: FinancialsSnapshot
}

// =============================================================================
// Default Factories
// =============================================================================

export function createDefaultQuoteRefreshSchedule(): QuoteRefreshSchedule {
  return {
    enabled: true,
    time: '20:00',
    timezone: 'Europe/Paris',
    mode: 'close'
  }
}

export function createDefaultQuoteRefreshStatus(): QuoteRefreshStatus {
  return {
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastScheduledSlot: null,
    lastError: null
  }
}

export function createDefaultSettings(): FinancialsSettings {
  return {
    baseCurrency: 'EUR',
    reportStart: '',
    reportEnd: '',
    transferWindowDays: 7,
    categories: [...DEFAULT_CATEGORIES],
    quoteRefreshSchedule: createDefaultQuoteRefreshSchedule(),
    merchantRules: [
      ['carrefour|auchan|casino|intermarche|intermarché|lidl|vival|monoprix|migros|leclerc|aldi|trader joe|whole foods', 'Groceries'],
      ['uber eats|deliveroo|doordash|just eat|seazon', 'Food delivery'],
      ['starbucks|mcdonald|kfc|subway|cafe|café|restaurant|trattoria|brioche', 'Restaurants and cafes'],
      ['amazon web|openai|anthropic|cursor|perplexity|github|proton|infomaniak|cloudflare', 'Software and cloud'],
      ['amazon prime|youtube|netflix|disney|spotify|patreon', 'Digital subscriptions'],
      ['trainline|sncf|^uber$|ratp|flixbus|blablacar', 'Transport'],
      ['airbnb|booking|hotel|hôtel', 'Travel and accommodation'],
      ['pharma|dentiste|docteur|^dr ', 'Health'],
      ['basic.fit|basic fit|gym|fitness', 'Fitness'],
      ['free mobile|bouygues|sfr|orange', 'Phone and internet'],
      ['gaz et electricite|^geg$|edf|engie|utilities', 'Utilities'],
      ['emeria|foncia|rent|loyer', 'Rent and housing'],
      ['^maaf|axa|allianz|insurance|assurance', 'Insurance'],
      ['dgfip|drfip|impot|tax', 'Taxes and administration']
    ],
    sourceCategoryMap: {
      'Hyper/supermarche': 'Groceries',
      'Alimentation - autre': 'Groceries',
      'Logement - autre': 'Rent and housing',
      'Internet et telephonie': 'Phone and internet',
      'Energie eau, gaz, electricite, fioul': 'Utilities',
      'Sport, Gym et Equipement': 'Fitness',
      'Frais bancaires': 'Bank fees',
      Restaurant: 'Restaurants and cafes',
      'Restauration rapide': 'Restaurants and cafes',
      Bar: 'Restaurants and cafes',
      'Tabac-Presse': 'Tobacco and vaping',
      Pharmacie: 'Health',
      'Consultation medicale': 'Health',
      'Remboursements de soins': 'Health',
      'Impots et taxes - autre': 'Taxes and administration',
      'Juridique et administratif - autre': 'Taxes and administration',
      'Vetements et chaussures': 'Clothing and equipment',
      'High-Tech/Electromenager': 'Shopping and electronics',
      'Ameublement et appareil': 'Shopping and electronics',
      'Shopping et services - autre': 'Shopping and electronics',
      'Transports en commun': 'Transport',
      'Trains, avions et ferrys': 'Transport',
      Carburant: 'Transport',
      Hotel: 'Travel and accommodation',
      'Video, Musique et jeux': 'Entertainment',
      'Expo, musee, cinema': 'Entertainment',
      'Loisirs et vacances - autre': 'Entertainment',
      'Coiffeurs et soins du corps': 'Personal care',
      Pressing: 'Laundry',
      'Poste et colis': 'Postage',
      'Livres, Magazines': 'Books and newsagents'
    },
    accountRules: [],
    spendingGroups: {
      necessityMerchants: [],
      necessityCategories: [
        'Rent and housing',
        'Utilities',
        'Phone and internet',
        'Groceries',
        'Taxes and administration',
        'Insurance',
        'Postage',
        'Laundry',
        'Health',
        'Personal care'
      ],
      justifiableCategories: [
        'Software and cloud',
        'Books and newsagents',
        'Clothing and equipment',
        'Education'
      ],
      unplannedRequiredCategory: 'Unplanned - required',
      unplannedOptionalCategory: 'Unplanned - optional'
    },
    spendingScore: {
      maxScore: 10,
      redPenaltyUnit: 200,
      yellowPenaltyUnit: 400
    },
    reviewRules: {
      omitUnmatchedOwnAccountTransfers: true,
      omitCashWithdrawals: true
    },
    rebatePairs: [
      {
        rebateMerchant: 'REMISE COTISATIONS',
        chargeMerchant: 'COTISATIONS BANCAIRES',
        sameDayOnly: true
      }
    ],
    employerReimbursementRules: [],
    manualRefundLinks: {},
    accounts: {},
    csvProfiles: []
  }
}

export function createDefaultPriceSources(): PriceSourcesConfig {
  return {
    equities: {},
    crypto: {},
    equityFeed: 'https://query1.finance.yahoo.com/v8/finance/chart/',
    cryptoFeed: 'https://api.coingecko.com/api/v3/simple/price',
    fxFeed: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
  }
}

export function createDefaultNetWorthState(): NetWorthState {
  return {
    properties: [],
    additionalAccounts: []
  }
}

export function createDefaultProjectionState(openingDate = ''): ProjectionState {
  const today = openingDate || new Date().toISOString().slice(0, 10)
  return {
    title: '12-Month Net Worth Projection',
    horizonMonths: 12,
    openingDate: today,
    closingDate: '',
    openingCash: 0,
    openingPortfolio: 0,
    openingRetirement: 0,
    openingPropertyValue: 0,
    monthlyIncomeTarget: 0,
    greenLivingTarget: 0,
    yellowTarget: 150,
    redTarget: 0,
    monthlyInvestmentCeiling: 500,
    annualPortfolioReturnPct: 0,
    reserveMonths: 6,
    minLiquidReserve: 5000,
    stressTestIncome: null,
    shockAmount: 2000,
    loans: [],
    provisions: [],
    monthOverrides: {},
    actualNetInvestedByMonth: {},
    notes: ''
  }
}
