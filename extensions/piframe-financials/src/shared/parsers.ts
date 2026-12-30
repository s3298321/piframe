/**
 * Pure TypeScript bank CSV parsers (Caisse d’épargne CP1252, Revolut French
 * consolidated multi-section, Revolut CFD statement, and Generic profile-mapped
 * CSV) plus legacy-compatible SHA-256 deterministic fingerprinting.
 */

import crypto from 'node:crypto'
import { decodeTextBytes, parseCsv, parseCsvObjects } from './csv'
import {
  nanoToNumber,
  parseDecimalNano,
  parseFlexibleDate,
  parseNumberFlexible,
  parseSignedMinor,
  pythonJsonArray
} from './money'
import type {
  CfdClosedTrade,
  CfdFee,
  CsvAdapterId,
  CsvAdapterSelection,
  CsvImportProfile,
  ExportedCashBalance,
  InvestmentControl,
  InvestmentEvent,
  QualityCheck,
  RawParsedTransaction
} from './types'

export interface ParsedRawFileResult {
  sourceFile: string
  adapter: CsvAdapterId
  encoding: 'utf-8' | 'windows-1252'
  sha256: string
  bank: string
  role: 'primary' | 'cfd-supplement'
  transactions: RawParsedTransaction[]
  investmentEvents: InvestmentEvent[]
  cashBalances: ExportedCashBalance[]
  qualityChecks: QualityCheck[]
  investmentControls: InvestmentControl[]
  cfdTrades: CfdClosedTrade[]
  cfdFees: CfdFee[]
  firstDate: string | null
  lastDate: string | null
}

export interface ParseRawBankFileInput {
  sourceFile: string
  bytes: Uint8Array
  adapter?: CsvAdapterSelection
  profile?: CsvImportProfile
  baseCurrency: string
  accountOverride?: string
}

const CFD_TRADE_HEADERS = [
  'Date opened',
  'Date closed',
  'Symbol',
  'Security name',
  'Direction',
  'Quantity',
  'Leverage',
  'Open price',
  'Close price',
  'Open value',
  'Close value',
  'Gross PnL',
  'Currency'
]

const CFD_FEE_HEADERS = ['Date', 'Description', 'Symbol', 'Amount', 'Currency']

function sha256Hex(data: Uint8Array | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function digest24(text: string): string {
  return sha256Hex(text).slice(0, 24)
}

export function computeTransactionFingerprint(
  account: string,
  date: string,
  operationDate: string,
  description: string,
  amountMinor: number,
  currency: string
): string {
  return digest24(pythonJsonArray([account, date, operationDate, description, amountMinor, currency]))
}

export function detectCsvAdapter(
  bytes: Uint8Array
): 'caisse-epargne-fr' | 'revolut-consolidated-fr' | 'revolut-cfd-statement' | 'unknown' {
  if (bytes.length === 0) return 'unknown'
  const headUtf8 = decodeTextBytes(bytes.subarray(0, Math.min(bytes.length, 4096)), 'utf-8')
  const trimmed = headUtf8.trimStart()
  if (!trimmed) return 'unknown'

  if (trimmed.startsWith('Date de comptabilisation;')) {
    return 'caisse-epargne-fr'
  }
  if (trimmed.startsWith('Close trades')) {
    return 'revolut-cfd-statement'
  }
  if (
    trimmed.includes('Comptes courants Récapitulatifs') ||
    trimmed.includes('Comptes courants Relevés de transactions') ||
    trimmed.includes('Investment Services Relevés de transactions') ||
    trimmed.includes('Cryptos Relevés de transactions')
  ) {
    return 'revolut-consolidated-fr'
  }
  return 'unknown'
}

export function previewGenericCsv(
  bytes: Uint8Array,
  opts: { delimiter: ',' | ';' | '\t'; encoding: 'utf-8' | 'windows-1252'; skipRows?: number }
): { headers: string[]; sampleRows: string[][] } {
  const text = decodeTextBytes(bytes, opts.encoding)
  const rows = parseCsv(text, opts.delimiter)
  const skip = Math.max(0, opts.skipRows ?? 0)
  const sliced = rows.slice(skip)
  if (sliced.length === 0) return { headers: [], sampleRows: [] }
  return {
    headers: sliced[0].map((h) => h.trim()),
    sampleRows: sliced.slice(1, 11)
  }
}

function parseCaisseEpargne(
  sourceFile: string,
  bytes: Uint8Array,
  sha256: string,
  accountOverride?: string
): ParsedRawFileResult {
  const text = decodeTextBytes(bytes, 'windows-1252')
  const rows = parseCsvObjects(text, ';')
  if (rows.length === 0) {
    throw new Error(`Caisse d'épargne CSV "${sourceFile}" contains no transaction rows.`)
  }
  const firstRow = rows[0]
  if (
    !('Date de comptabilisation' in firstRow) ||
    !('Libelle simplifie' in firstRow) ||
    !('Debit' in firstRow)
  ) {
    throw new Error(`Invalid Caisse d'épargne schema in "${sourceFile}".`)
  }

  const account = accountOverride?.trim() || 'CE-current-EUR'
  const localCounts = new Map<string, number>()
  const transactions: RawParsedTransaction[] = []
  const dates: string[] = []

  rows.forEach((row, idx) => {
    const rawDate = (row['Date de comptabilisation'] ?? '').trim()
    if (!rawDate) return
    const date = parseFlexibleDate(rawDate, 'DD/MM/YYYY')
    const rawOpDate = (row['Date operation'] ?? '').trim()
    const operationDate = rawOpDate ? parseFlexibleDate(rawOpDate, 'DD/MM/YYYY') : date
    const amountMinor = parseSignedMinor(row['Debit'] ?? '', ',') + parseSignedMinor(row['Credit'] ?? '', ',')
    const description = row['Libelle simplifie'] ?? ''
    const fp = computeTransactionFingerprint(account, date, operationDate, description, amountMinor, 'EUR')
    const nextOcc = (localCounts.get(fp) ?? 0) + 1
    localCounts.set(fp, nextOcc)

    transactions.push({
      transactionId: `${fp}-${nextOcc}`,
      bank: 'Caisse d’épargne',
      account,
      date,
      operationDate,
      description,
      amountMinor,
      baseAmountMinor: amountMinor,
      currency: 'EUR',
      balanceMinor: null,
      feeMinor: 0,
      sourceCategory: row['Sous categorie'] ?? '',
      sourceType: row['Type operation'] ?? '',
      sourceDetail: `${row['Libelle operation'] ?? ''} | ${row['Informations complementaires'] ?? ''}`,
      sourceReference: row['Reference'] ?? '',
      sourceFile,
      sourceRow: idx + 2
    })
    dates.push(date)
  })

  dates.sort()
  return {
    sourceFile,
    adapter: 'caisse-epargne-fr',
    encoding: 'windows-1252',
    sha256,
    bank: 'Caisse d’épargne',
    role: 'primary',
    transactions,
    investmentEvents: [],
    cashBalances: [],
    qualityChecks: [],
    investmentControls: [],
    cfdTrades: [],
    cfdFees: [],
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null
  }
}

function parseRevolutConsolidated(
  sourceFile: string,
  bytes: Uint8Array,
  sha256: string
): ParsedRawFileResult {
  const text = decodeTextBytes(bytes, 'utf-8')
  const rows = parseCsv(text, ',')
  const transactions: RawParsedTransaction[] = []
  const investmentEvents: InvestmentEvent[] = []
  const cashBalances: ExportedCashBalance[] = []
  const qualityChecks: QualityCheck[] = []
  const investmentControls: InvestmentControl[] = []

  const localTxCounts = new Map<string, number>()
  const localEvCounts = new Map<string, number>()
  const prevBalance = new Map<string, number>()
  const prevDate = new Map<string, string>()
  const dates: string[] = []

  let section = ''
  let sub = ''
  let account = ''
  let header: string[] = []
  let saleTables = 0
  let returnSummaries = 0

  for (let i = 0; i < rows.length; i++) {
    const rowNum = i + 1
    const x = rows[i]
    const a = (x[0] ?? '').trim()

    if (
      a === 'Comptes courants Relevés de transactions' ||
      a === 'Investment Services Relevés de transactions' ||
      a === 'Cryptos Relevés de transactions'
    ) {
      section = a
      sub = ''
      header = []
      continue
    }

    if (!section) {
      if (x.length > 3 && (x[2] ?? '').trim() === 'Rendement net') {
        investmentControls.push({
          assetClass: returnSummaries === 0 ? 'Stocks' : 'CFD',
          metric: 'Net realized result',
          sourceValueBase: parseNumberFlexible(x[3] ?? ''),
          sourceFile,
          sourceRow: rowNum
        })
        returnSummaries += 1
      } else if (x.length > 3 && (x[2] ?? '').trim() === 'Revenu net de gains en capital') {
        investmentControls.push({
          assetClass: 'Crypto',
          metric: 'Net realized result',
          sourceValueBase: parseNumberFlexible(x[3] ?? ''),
          sourceFile,
          sourceRow: rowNum
        })
      } else if (a === 'Revenus de staking' && (x[1] ?? '').trim()) {
        investmentControls.push({
          assetClass: 'Crypto',
          metric: 'Staking rewards',
          sourceValueBase: parseNumberFlexible(x[1] ?? ''),
          sourceFile,
          sourceRow: rowNum
        })
      }
      continue
    }

    if (a.startsWith('Compte personnel')) {
      account = a.includes('USD') ? 'Revolut-USD' : 'Revolut-EUR'
      header = []
      continue
    }
    if (
      a.startsWith('Relevé de transaction') ||
      a === 'Unités vendues' ||
      a === 'Autres transactions de compte de courtier'
    ) {
      sub = a
      header = []
      continue
    }
    if (a.startsWith('Date')) {
      header = x
      if (section.startsWith('Investment') && a === 'Date (de la vente)') {
        saleTables += 1
      }
      continue
    }
    if (!a || a === '---------' || a === 'Total' || header.length === 0) {
      continue
    }

    const dt = parseFlexibleDate(a)

    if (section.startsWith('Comptes')) {
      const isUsd = account.endsWith('USD')
      const amountMinor = parseSignedMinor(x[3] ?? '')
      const baseAmountMinor = isUsd ? parseSignedMinor(x[4] ?? '') : amountMinor
      const balanceMinor = parseSignedMinor((isUsd ? x[5] : x[4]) ?? '')
      const feeMinor = parseSignedMinor((isUsd ? x[11] : x[7]) ?? '')
      const currency = isUsd ? 'USD' : 'EUR'
      const description = x[1] ?? ''
      const sourceCategory = x[2] ?? ''

      const isFirst = !prevBalance.has(account)
      const prior = prevBalance.get(account) ?? balanceMinor - amountMinor
      const delta = balanceMinor - prior - amountMinor
      prevBalance.set(account, balanceMinor)
      prevDate.set(account, dt)

      qualityChecks.push({
        check: `Running balance ${account}`,
        sourceFile,
        sourceRow: rowNum,
        difference: delta / 100,
        status: isFirst ? 'Opening inferred' : delta === 0 ? 'OK' : 'Review',
        note: isFirst
          ? 'Opening balance inferred from first row.'
          : 'Amount includes embedded fees. Do not add fee column again.'
      })

      const fp = computeTransactionFingerprint(account, dt, dt, description, amountMinor, currency)
      const nextOcc = (localTxCounts.get(fp) ?? 0) + 1
      localTxCounts.set(fp, nextOcc)

      transactions.push({
        transactionId: `${fp}-${nextOcc}`,
        bank: 'Revolut',
        account,
        date: dt,
        operationDate: dt,
        description,
        amountMinor,
        baseAmountMinor,
        currency,
        balanceMinor,
        feeMinor,
        sourceCategory,
        sourceType: 'Current-account transaction',
        sourceDetail: '',
        sourceReference: '',
        sourceFile,
        sourceRow: rowNum
      })
      dates.push(dt)
    } else {
      const assetClass: 'Stocks' | 'CFD' | 'Crypto' = section.startsWith('Cryptos')
        ? 'Crypto'
        : saleTables >= 2
          ? 'CFD'
          : 'Stocks'

      let kind: InvestmentEvent['event']
      let instrument = ''
      let qtyNano = 0n
      let grossBase = 0
      let soldCostBase = 0
      let gainBase = 0
      let feeBase = 0
      let taxBase = 0
      let acquisitionDate = ''
      let rawCloseValueUsd: number | null = null
      let rawOpenValueUsd: number | null = null
      let rawGrossPnlUsd: number | null = null

      if (assetClass === 'Crypto') {
        if (sub.includes('ventes uniquement')) {
          kind = 'Sale'
          instrument = (x[2] ?? '').trim()
          qtyNano = -parseDecimalNano(x[4] ?? '')
          grossBase = parseNumberFlexible(x[7] ?? '')
          soldCostBase = Math.abs(parseNumberFlexible(x[8] ?? ''))
          gainBase = parseNumberFlexible(x[9] ?? '')
          feeBase = parseNumberFlexible(x[10] ?? '')
          acquisitionDate = (x[1] ?? '').trim() ? parseFlexibleDate(x[1] ?? '') : ''
        } else {
          kind = sub.includes('staking') ? 'Staking' : 'Acquisition'
          instrument = (x[1] ?? '').trim()
          qtyNano = parseDecimalNano(x[2] ?? '')
          grossBase = parseNumberFlexible(x[4] ?? '')
          feeBase = parseNumberFlexible(x[5] ?? '')
        }
      } else if (sub === 'Unités vendues') {
        kind = 'Sale'
        instrument = (x[2] ?? '').trim()
        qtyNano = -parseDecimalNano(x[6] ?? '')
        grossBase = parseNumberFlexible(x[13] ?? '')
        soldCostBase = Math.abs(parseNumberFlexible(x[14] ?? ''))
        gainBase = parseNumberFlexible(x[16] ?? '')
        taxBase = parseNumberFlexible(x[18] ?? '')
        feeBase = parseNumberFlexible(x[22] ?? '')
        acquisitionDate = (x[1] ?? '').trim() ? parseFlexibleDate(x[1] ?? '') : ''
        if (assetClass === 'CFD') {
          rawCloseValueUsd = (x[11] ?? '').trim() ? parseNumberFlexible(x[11] ?? '') : null
          rawOpenValueUsd = (x[12] ?? '').trim() ? Math.abs(parseNumberFlexible(x[12] ?? '')) : null
          rawGrossPnlUsd = (x[15] ?? '').trim() ? parseNumberFlexible(x[15] ?? '') : null
        }
      } else if (sub === 'Autres transactions de compte de courtier') {
        kind = assetClass === 'CFD' ? 'Other broker event' : 'Acquisition'
        instrument = (x[1] ?? '').trim()
        qtyNano = parseDecimalNano(x[3] ?? '')
        grossBase = parseNumberFlexible(x[6] ?? '')
        taxBase = parseNumberFlexible(x[8] ?? '')
        feeBase = parseNumberFlexible(x[12] ?? '')
      } else {
        kind = 'Dividend'
        instrument = (x[1] ?? '').trim()
        qtyNano = 0n
        grossBase = parseNumberFlexible(x[5] ?? '')
        taxBase = parseNumberFlexible(x[7] ?? '')
        feeBase = parseNumberFlexible(x[11] ?? '')
      }

      const quantity = nanoToNumber(qtyNano)
      const symbol = instrument.split(/\s+/).pop() || instrument
      const netSaleResultBase = kind === 'Sale' ? Math.round((gainBase - feeBase - taxBase) * 100) / 100 : 0

      const fp = digest24(
        pythonJsonArray([
          dt,
          assetClass,
          kind,
          instrument,
          quantity,
          grossBase,
          soldCostBase,
          gainBase,
          feeBase,
          taxBase,
          acquisitionDate
        ])
      )
      const nextOcc = (localEvCounts.get(fp) ?? 0) + 1
      localEvCounts.set(fp, nextOcc)

      investmentEvents.push({
        eventId: `${fp}-${nextOcc}`,
        date: dt,
        assetClass,
        event: kind,
        instrument,
        symbol,
        quantityNano: qtyNano.toString(),
        quantity,
        grossBase,
        soldCostBase,
        gainBase,
        feeBase,
        taxBase,
        netSaleResultBase,
        acquisitionDate,
        sourceFile,
        sourceRow: rowNum,
        rawCloseValueUsd,
        rawOpenValueUsd,
        rawGrossPnlUsd
      })
    }
  }

  for (const [acct, balMinor] of prevBalance.entries()) {
    cashBalances.push({
      account: acct,
      asOf: prevDate.get(acct) ?? '',
      currency: acct.split('-').pop() || 'EUR',
      balance: balMinor / 100,
      sourceFile,
      note: 'Last transaction closing cash balance; not total portfolio value.'
    })
  }

  dates.sort()
  return {
    sourceFile,
    adapter: 'revolut-consolidated-fr',
    encoding: 'utf-8',
    sha256,
    bank: 'Revolut',
    role: 'primary',
    transactions,
    investmentEvents,
    cashBalances,
    qualityChecks,
    investmentControls,
    cfdTrades: [],
    cfdFees: [],
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null
  }
}

function parseRevolutCfdStatement(
  sourceFile: string,
  bytes: Uint8Array,
  sha256: string
): ParsedRawFileResult {
  const text = decodeTextBytes(bytes, 'utf-8')
  const rows = parseCsv(text, ',')
  if (rows.length < 2 || rows[0][0]?.trim() !== 'Close trades') {
    throw new Error(`Invalid Revolut CFD statement header in "${sourceFile}".`)
  }
  const actualTradeHeader = rows[1].map((h) => h.trim())
  if (actualTradeHeader.join(',') !== CFD_TRADE_HEADERS.join(',')) {
    throw new Error(`Unexpected Revolut CFD columns in "${sourceFile}".`)
  }

  const cfdTrades: CfdClosedTrade[] = []
  const cfdFees: CfdFee[] = []
  const localCounts = new Map<string, number>()
  const dates: string[] = []
  let section: 'trades' | 'fees' = 'trades'

  for (let i = 2; i < rows.length; i++) {
    const r = rows[i]
    const rowNum = i + 1
    if (r.length === 0 || (r.length === 1 && r[0].trim() === '')) continue
    if (r[0]?.trim() === 'Other income & fees') {
      section = 'fees'
      continue
    }
    if (r.map((c) => c.trim()).join(',') === CFD_FEE_HEADERS.join(',')) {
      continue
    }

    const fp = digest24(JSON.stringify([section, r]))
    const nextOcc = (localCounts.get(fp) ?? 0) + 1
    localCounts.set(fp, nextOcc)
    const recordId = `${fp}-${nextOcc}`

    if (section === 'trades') {
      if (r.length < CFD_TRADE_HEADERS.length) {
        throw new Error(`Malformed CFD trade row ${rowNum} in "${sourceFile}".`)
      }
      const direction = r[4].trim() as 'Buy (Long)' | 'Sell (Short)'
      if (direction !== 'Buy (Long)' && direction !== 'Sell (Short)') {
        throw new Error(`Unexpected CFD direction "${direction}" at row ${rowNum}.`)
      }
      const dateOpened = parseFlexibleDate(r[0])
      const dateClosed = parseFlexibleDate(r[1])
      dates.push(dateOpened, dateClosed)
      cfdTrades.push({
        recordId,
        dateOpened,
        dateClosed,
        symbol: r[2].trim(),
        securityName: r[3].trim(),
        direction,
        quantity: parseNumberFlexible(r[5]),
        leverage: r[6].trim(),
        openPrice: parseNumberFlexible(r[7]),
        closePrice: parseNumberFlexible(r[8]),
        openValueUsd: parseNumberFlexible(r[9]),
        closeValueUsd: parseNumberFlexible(r[10]),
        grossPnlUsd: parseNumberFlexible(r[11]),
        currency: r[12].trim() || 'USD',
        sourceFile,
        sourceRow: rowNum
      })
    } else {
      if (r.length < CFD_FEE_HEADERS.length) {
        throw new Error(`Malformed CFD fee row ${rowNum} in "${sourceFile}".`)
      }
      const date = parseFlexibleDate(r[0])
      dates.push(date)
      cfdFees.push({
        recordId,
        date,
        description: r[1].trim(),
        symbol: r[2].trim(),
        amountUsd: parseNumberFlexible(r[3]),
        currency: r[4].trim() || 'USD',
        sourceFile,
        sourceRow: rowNum
      })
    }
  }

  dates.sort()
  return {
    sourceFile,
    adapter: 'revolut-cfd-statement',
    encoding: 'utf-8',
    sha256,
    bank: 'Revolut CFD',
    role: 'cfd-supplement',
    transactions: [],
    investmentEvents: [],
    cashBalances: [],
    qualityChecks: [],
    investmentControls: [],
    cfdTrades,
    cfdFees,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null
  }
}

function parseGenericCsv(
  sourceFile: string,
  bytes: Uint8Array,
  sha256: string,
  profile: CsvImportProfile,
  baseCurrency: string,
  accountOverride?: string
): ParsedRawFileResult {
  const text = decodeTextBytes(bytes, profile.encoding)
  const rawRows = parseCsv(text, profile.delimiter).slice(Math.max(0, profile.skipRows))
  if (rawRows.length < 2) {
    throw new Error(`Generic CSV "${sourceFile}" has no data rows.`)
  }
  const headers = rawRows[0].map((h) => h.trim())
  const colIndex = (name?: string): number => {
    if (!name) return -1
    return headers.findIndex((h) => h === name.trim())
  }

  const dateIdx = colIndex(profile.columns.date)
  const descIdx = colIndex(profile.columns.description)
  const amountIdx = colIndex(profile.columns.amount)
  const debitIdx = colIndex(profile.columns.debit)
  const creditIdx = colIndex(profile.columns.credit)

  if (dateIdx < 0 || descIdx < 0 || (amountIdx < 0 && debitIdx < 0 && creditIdx < 0)) {
    throw new Error(
      `Generic CSV profile "${profile.name}" columns not found in "${sourceFile}".`
    )
  }

  const opDateIdx = colIndex(profile.columns.operationDate)
  const ccyIdx = colIndex(profile.columns.currency)
  const baseAmtIdx = colIndex(profile.columns.baseAmount)
  const balIdx = colIndex(profile.columns.balance)
  const catIdx = colIndex(profile.columns.sourceCategory)
  const typeIdx = colIndex(profile.columns.sourceType)
  const refIdx = colIndex(profile.columns.reference)

  const account = accountOverride?.trim() || profile.account
  const localCounts = new Map<string, number>()
  const transactions: RawParsedTransaction[] = []
  const dates: string[] = []
  const baseCcyUpper = baseCurrency.toUpperCase()
  let lastBalanceMinor: number | null = null
  let lastDate = ''

  for (let i = 1; i < rawRows.length; i++) {
    const r = rawRows[i]
    if (r.length === 1 && r[0].trim() === '') continue
    const rawDate = (r[dateIdx] ?? '').trim()
    if (!rawDate) continue

    const date = parseFlexibleDate(rawDate, profile.dateFormat)
    const rawOp = opDateIdx >= 0 ? (r[opDateIdx] ?? '').trim() : ''
    const operationDate = rawOp ? parseFlexibleDate(rawOp, profile.dateFormat) : date
    const description = (r[descIdx] ?? '').trim()

    let amountMinor: number
    if (amountIdx >= 0) {
      amountMinor = parseSignedMinor(r[amountIdx] ?? '', profile.decimalSeparator)
    } else {
      const debitRaw = debitIdx >= 0 ? (r[debitIdx] ?? '').trim() : ''
      const creditRaw = creditIdx >= 0 ? (r[creditIdx] ?? '').trim() : ''
      const debitVal = debitRaw ? parseSignedMinor(debitRaw, profile.decimalSeparator) : 0
      const creditVal = creditRaw ? parseSignedMinor(creditRaw, profile.decimalSeparator) : 0
      // Support both signed negative debits ("-50") and unsigned positive debits ("50")
      const signedDebit = debitVal > 0 ? -debitVal : debitVal
      amountMinor = signedDebit + Math.abs(creditVal)
    }

    const currency = (
      (ccyIdx >= 0 ? (r[ccyIdx] ?? '').trim() : '') ||
      profile.defaultCurrency ||
      baseCcyUpper
    ).toUpperCase()

    let baseAmountMinor: number | null = null
    if (currency === baseCcyUpper) {
      baseAmountMinor = amountMinor
    } else if (baseAmtIdx >= 0 && (r[baseAmtIdx] ?? '').trim()) {
      baseAmountMinor = parseSignedMinor(r[baseAmtIdx] ?? '', profile.decimalSeparator)
    }

    const balanceMinor =
      balIdx >= 0 && (r[balIdx] ?? '').trim()
        ? parseSignedMinor(r[balIdx] ?? '', profile.decimalSeparator)
        : null
    if (balanceMinor !== null) {
      lastBalanceMinor = balanceMinor
      lastDate = date
    }

    const fp = computeTransactionFingerprint(account, date, operationDate, description, amountMinor, currency)
    const nextOcc = (localCounts.get(fp) ?? 0) + 1
    localCounts.set(fp, nextOcc)

    transactions.push({
      transactionId: `${fp}-${nextOcc}`,
      bank: profile.bank,
      account,
      date,
      operationDate,
      description,
      amountMinor,
      baseAmountMinor,
      currency,
      balanceMinor,
      feeMinor: 0,
      sourceCategory: catIdx >= 0 ? (r[catIdx] ?? '').trim() : '',
      sourceType: typeIdx >= 0 ? (r[typeIdx] ?? '').trim() : '',
      sourceDetail: '',
      sourceReference: refIdx >= 0 ? (r[refIdx] ?? '').trim() : '',
      sourceFile,
      sourceRow: i + 1 + Math.max(0, profile.skipRows)
    })
    dates.push(date)
  }

  dates.sort()
  const cashBalances: ExportedCashBalance[] =
    lastBalanceMinor !== null
      ? [
          {
            account,
            asOf: lastDate,
            currency: profile.defaultCurrency || baseCcyUpper,
            balance: lastBalanceMinor / 100,
            sourceFile,
            note: 'Last exported closing balance from generic CSV.'
          }
        ]
      : []

  return {
    sourceFile,
    adapter: 'generic-csv',
    encoding: profile.encoding,
    sha256,
    bank: profile.bank,
    role: 'primary',
    transactions,
    investmentEvents: [],
    cashBalances,
    qualityChecks: [],
    investmentControls: [],
    cfdTrades: [],
    cfdFees: [],
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null
  }
}

export function parseRawBankFile(input: ParseRawBankFileInput): ParsedRawFileResult {
  if (input.bytes.length === 0) {
    throw new Error(`CSV file "${input.sourceFile}" is empty.`)
  }
  const sha256 = sha256Hex(input.bytes)
  const requested = input.adapter ?? 'auto'
  const detected = requested === 'auto' ? detectCsvAdapter(input.bytes) : requested

  if (detected === 'caisse-epargne-fr') {
    return parseCaisseEpargne(input.sourceFile, input.bytes, sha256, input.accountOverride)
  }
  if (detected === 'revolut-consolidated-fr') {
    return parseRevolutConsolidated(input.sourceFile, input.bytes, sha256)
  }
  if (detected === 'revolut-cfd-statement') {
    return parseRevolutCfdStatement(input.sourceFile, input.bytes, sha256)
  }
  if (detected === 'generic-csv') {
    if (!input.profile) {
      throw new Error(`Generic CSV adapter requires a CsvImportProfile for "${input.sourceFile}".`)
    }
    return parseGenericCsv(
      input.sourceFile,
      input.bytes,
      sha256,
      input.profile,
      input.baseCurrency,
      input.accountOverride
    )
  }
  throw new Error(
    `Unknown CSV schema for "${input.sourceFile}". Choose a Generic CSV profile or create a column mapping.`
  )
}
