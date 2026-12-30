import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFinancialsTools } from '../index'
import { FinancialsSecurityError, FinancialsStore, FinancialsValidationError } from '../src/main/store'
import { classifyTransaction } from '../src/shared/ledger'
import { parseNumberFlexible, parseSignedMinor } from '../src/shared/money'
import { computeNetWorth } from '../src/shared/net-worth'
import { createDefaultSettings, FINANCIALS_REL_ROOT, type LatestQuotesFile } from '../src/shared/types'
import { valuePortfolio } from '../src/shared/valuation'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-fin-fix-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Final review Critical & Important fixes (core/store/engine)', () => {
  it('#1 removes hardcoded personal names and private counterparties from general-purpose classifier', () => {
    const ledgerSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/shared/ledger.ts'),
      'utf-8'
    )
    const storeSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/main/store.ts'),
      'utf-8'
    )
    const combined = `${ledgerSrc}\n${storeSrc}`.toLowerCase()
    expect(combined).not.toContain('sergei')
    expect(combined).not.toContain('kravtsov')
    expect(combined).not.toContain('audras')
    expect(combined).not.toContain('schneider electric')
    expect(combined).not.toContain('foncia alpes dauphine')

    // Generic CE rules still classify generic salary/revolut/rachat properly without PII
    const settings = createDefaultSettings()
    const sal = classifyTransaction(
      {
        transactionId: 't1',
        bank: 'Caisse d’épargne',
        account: 'CE-current-EUR',
        date: '2026-10-29',
        operationDate: '2026-10-29',
        description: 'EMPLOYER PAYROLL',
        amountMinor: 250000,
        baseAmountMinor: 250000,
        currency: 'EUR',
        balanceMinor: null,
        feeMinor: 0,
        sourceCategory: 'Salaires',
        sourceType: 'Virement recu',
        sourceDetail: '',
        sourceReference: '',
        sourceFile: 'ce.csv',
        sourceRow: 2
      },
      settings
    )
    expect(sal.flow).toBe('Income')
    expect(sal.category).toBe('Salary')
  })

  it('#2 financials_get_spending_analysis does not silently truncate ledgers over 1,000 transactions', async () => {
    const vault = makeTempDir()
    const store = new FinancialsStore(vault)
    const header =
      'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation'
    const rows: string[] = [header]
    // Create 1,050 transactions across 2025-01 and 2026-01 (oldest 50 in 2025-01 would be truncated by 1000-row cap!)
    for (let i = 0; i < 50; i++) {
      rows.push(
        `10/01/2025;Uber Eats;CB;R${i};;Carte;Resto;Restaurant;-10,00;;10/01/2025;10/01/2025;0`
      )
    }
    for (let i = 0; i < 1000; i++) {
      rows.push(
        `10/01/2026;Carrefour;CB;N${i};;Carte;Alim;Hyper/supermarche;-1,00;;10/01/2026;10/01/2026;0`
      )
    }
    store.importRawCsv({
      filename: 'big.csv',
      batchDate: '2026-02-01',
      contentBase64: Buffer.from(rows.join('\r\n'), 'latin1').toString('base64')
    })

    const tools = createFinancialsTools()
    const tool = tools.find((t) => t.name === 'financials_get_spending_analysis')!
    const res = await tool.execute(
      'c-big',
      { startDate: '2025-01-01', endDate: '2025-01-31' },
      undefined,
      undefined,
      { cwd: vault }
    )
    const details = res.details as { spendingAnalysis: { unjustifiableMinor: number } }
    // All 50 × €10 = €500 (50000 cents) from Jan 2025 must be present!
    expect(details.spendingAnalysis.unjustifiableMinor).toBe(50000)
  })

  it('#3 blocks pre-init .pi symlink escape outside vault and rejects self-import on canonicalized paths', () => {
    const vault = makeTempDir()
    const outside = makeTempDir()
    // Plant escaping symlink at <vault>/.pi BEFORE rootDir exists!
    fs.symlinkSync(outside, path.join(vault, '.pi'))
    const store = new FinancialsStore(vault)

    expect(() =>
      store.upsertCashSnapshot({
        asOf: '2026-11-05',
        account: 'Main',
        currency: 'EUR',
        balance: 100,
        source: 'Test'
      })
    ).toThrow(FinancialsSecurityError)

    // Verify self-import rejection via symlinked vault path alias
    const realVault = makeTempDir()
    const aliasParent = makeTempDir()
    const vaultAlias = path.join(aliasParent, 'vault-link')
    fs.symlinkSync(realVault, vaultAlias)
    const storeViaAlias = new FinancialsStore(vaultAlias)
    storeViaAlias.upsertCashSnapshot({
      asOf: '2026-11-05',
      account: 'Main',
      currency: 'EUR',
      balance: 100,
      source: 'Test'
    })
    const realStoreRoot = path.join(realVault, FINANCIALS_REL_ROOT)
    expect(() => storeViaAlias.importLegacyFolderFromDisk(realStoreRoot)).toThrow(
      FinancialsSecurityError
    )
  })

  it('#4 & #5 re-validates stale cached ECB FX against todayIso and withholds recordedCashBase when FX is missing', () => {
    const staleQuotes: LatestQuotesFile = {
      retrievedAt: '2026-09-01T18:00:00Z',
      mode: 'close',
      quotes: {
        GOOGL: {
          price: 200,
          currency: 'USD',
          quoteAt: '2026-09-01T14:30:00Z',
          quoteKind: 'close',
          marketDate: '2026-09-01',
          sourceUrl: '',
          sourceName: 'Yahoo',
          splits: []
        }
      },
      errors: {},
      fxUnitsPerEur: { EUR: 1.0, USD: 1.1 },
      fxDate: '2026-09-01', // 71 days stale relative to 2026-11-11!
      fxSource: 'ECB'
    }

    const val = valuePortfolio({
      holdings: [
        {
          account: 'Revolut',
          assetClass: 'Stocks',
          instrument: 'GOOGL',
          units: 1,
          unitsNano: '100000000',
          basis: 'confirmed',
          unitsAsOf: '2026-09-01',
          splitCheckAfter: '2026-09-01',
          costBasisBase: null,
          staleSnapshotWarning: null
        }
      ],
      cashBalances: [],
      cashSnapshots: [
        { asOf: '2026-11-05', account: 'CE', currency: 'EUR', balance: 1000, source: 'User' },
        { asOf: '2026-11-05', account: 'USD-Acct', currency: 'USD', balance: 500, source: 'User' }
      ],
      quotesFile: staleQuotes,
      baseCurrency: 'EUR',
      todayIso: '2026-11-11'
    })

    expect(val.holdings[0].valueBase).toBeNull()
    expect(val.holdings[0].status.toLowerCase()).toContain('fx')
    expect(val.cashHasMissingFx).toBe(true)
    // #5: must NOT silently sum missing-FX USD account as 0 -> recordedCashBase is null
    expect(val.recordedCashBase).toBeNull()

    const nw = computeNetWorth({
      state: {
        properties: [],
        additionalAccounts: [
          {
            id: 'usd-extra',
            name: 'US Account',
            type: 'asset',
            balance: 500,
            currency: 'USD',
            balanceDate: '2026-11-05',
            sourceNote: ''
          }
        ]
      },
      valuation: val,
      transactions: [],
      latestQuotes: staleQuotes,
      baseCurrency: 'EUR',
      todayIso: '2026-11-11'
    })
    expect(nw.status).toBe('fx_unavailable')
    expect(nw.trackedNetWorth).toBeNull()
    expect(nw.bankAndBrokerCash).toBeNull()
  })

  it('#6 rejects non-numeric garbage cells instead of silently returning 0', () => {
    expect(() => parseSignedMinor('N/A')).toThrow()
    expect(() => parseSignedMinor('abc')).toThrow()
    expect(() => parseSignedMinor('12abc34')).toThrow()
    expect(() => parseNumberFlexible('not-a-number')).toThrow()
    // Valid formatted currency strings still parse cleanly
    expect(parseSignedMinor('1\u202f531,64€')).toBe(153164)
    expect(parseSignedMinor('$1,531')).toBe(153100)
  })

  it('#10 & #11 preserves raw/ byte-immutability on filename collision, makes importLegacyFiles transactional, rejects NaN, and keeps note-only overrides unresolved', () => {
    const vault = makeTempDir()
    const store = new FinancialsStore(vault)
    const header =
      'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation'

    const csv1 = Buffer.from(
      `${header}\r\n01/11/2026;MYSTERY ONE;CB;R1;;Carte;Autre;Autre;-10,00;;01/11/2026;01/11/2026;0`,
      'latin1'
    ).toString('base64')
    const csv2 = Buffer.from(
      `${header}\r\n02/11/2026;MYSTERY TWO;CB;R2;;Carte;Autre;Autre;-20,00;;02/11/2026;02/11/2026;0`,
      'latin1'
    ).toString('base64')

    const r1 = store.importRawCsv({ filename: 'export.csv', batchDate: '2026-11-05', contentBase64: csv1 })
    const r2 = store.importRawCsv({ filename: 'export.csv', batchDate: '2026-11-05', contentBase64: csv2 })
    // Must archive second distinct file under suffixed name instead of overwriting first!
    expect(r1.archivedPath).toBe('2026-11-05/export.csv')
    expect(r2.archivedPath).toBe('2026-11-05/export-2.csv')
    expect(r2.snapshot.totalTransactionCount).toBe(2)

    // #11: note-only override on unresolved review item must NOT silently clear it from reviewQueue
    const tid = r2.snapshot.reviewQueue[0].transactionId
    const afterNoteOnly = store.setTransactionOverride({
      transactionId: tid,
      note: 'Need to ask receipt'
    })
    expect(afterNoteOnly.reviewQueue.some((item) => item.transactionId === tid)).toBe(true)

    // #11: NaN numeric inputs rejected
    expect(() =>
      store.upsertCashSnapshot({
        asOf: '2026-11-05',
        account: 'CE',
        currency: 'EUR',
        balance: Number.NaN,
        source: 'Bad'
      })
    ).toThrow(FinancialsValidationError)

    // #10: transactional importLegacyFiles leaves zero files written if a later file has corrupt JSON
    const vault2 = makeTempDir()
    const store2 = new FinancialsStore(vault2)
    expect(() =>
      store2.importLegacyFiles({
        files: [
          { relPath: 'raw/ce.csv', contentBase64: csv1 },
          { relPath: 'config/settings.json', contentBase64: Buffer.from('{bad json').toString('base64') }
        ]
      })
    ).toThrow()
    expect(fs.existsSync(path.join(vault2, FINANCIALS_REL_ROOT, 'raw', 'ce.csv'))).toBe(false)
  })
})
