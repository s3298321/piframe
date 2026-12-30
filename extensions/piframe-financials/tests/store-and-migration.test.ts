import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FinancialsSecurityError, FinancialsStore } from '../src/main/store'
import { computeTransactionFingerprint } from '../src/shared/parsers'
import { FINANCIALS_REL_ROOT } from '../src/shared/types'

const tempDirs: string[] = []
function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-fin-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function ceCsvBytes(rows: string[]): string {
  const header =
    'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation'
  return Buffer.from([header, ...rows].join('\r\n'), 'latin1').toString('base64')
}

describe('FinancialsStore atomic file persistence, security guards & legacy migration', () => {
  it('opens an empty vault lazily without creating .pi directories or files', () => {
    const vault = makeTempVault()
    const store = new FinancialsStore(vault)
    const snap = store.getSnapshot({ todayIso: '2026-11-11' })

    expect(snap.initialized).toBe(false)
    expect(snap.totalTransactionCount).toBe(0)
    expect(fs.existsSync(path.join(vault, '.pi'))).toBe(false)
  })

  it('archives raw CSVs atomically, preserves overrides across re-imports, and materializes learned overrides', () => {
    const vault = makeTempVault()
    const store = new FinancialsStore(vault)

    const imp1 = store.importRawCsv({
      filename: 'ce-oct.csv',
      batchDate: '2026-10-31',
      contentBase64: ceCsvBytes([
        '15/10/2026;MYSTERY VENDOR;CB;R1;;Carte;Autre;Autre;-8,50;;15/10/2026;15/10/2026;0',
        '29/10/2026;SCHNEIDER ELECTRIC IND;VIR;R2;SALAIRE;Virement recu;Revenus;Salaires;;+2893,10;29/10/2026;29/10/2026;0'
      ])
    })

    expect(imp1.addedTransactions).toBe(2)
    const rootDir = path.join(vault, FINANCIALS_REL_ROOT)
    expect(fs.existsSync(path.join(rootDir, 'raw', '2026-10-31', 'ce-oct.csv'))).toBe(true)
    expect(fs.existsSync(path.join(rootDir, 'derived', 'transactions.csv'))).toBe(true)
    expect(fs.existsSync(path.join(rootDir, 'derived', 'import-manifest.json'))).toBe(true)

    const cafeId = imp1.snapshot.reviewQueue[0].transactionId
    const afterOverride = store.setTransactionOverride({
      transactionId: cafeId,
      flow: 'Expense',
      category: 'Restaurants and cafes',
      note: 'Local espresso',
      resolved: true
    })
    expect(afterOverride.reviewQueue).toHaveLength(0)

    // Import second batch containing a new MYSTERY VENDOR charge -> auto-learned override attached!
    const imp2 = store.importRawCsv({
      filename: 'ce-nov.csv',
      batchDate: '2026-11-05',
      contentBase64: ceCsvBytes([
        '15/10/2026;MYSTERY VENDOR;CB;R1;;Carte;Autre;Autre;-8,50;;15/10/2026;15/10/2026;0',
        '03/11/2026;MYSTERY VENDOR;CB;R3;;Carte;Autre;Autre;-9,00;;03/11/2026;03/11/2026;0'
      ])
    })
    expect(imp2.addedTransactions).toBe(1)
    expect(imp2.deduplicatedTransactions).toBe(1)
    expect(imp2.learnedOverridesCount).toBe(1)
    expect(imp2.snapshot.reviewQueue).toHaveLength(0)

    const list = store.listTransactions({ category: 'Restaurants and cafes' })
    expect(list.total).toBe(2)
  })

  it('blocks path traversal, NUL bytes, absolute relPaths, and escaping symlinks', () => {
    const vault = makeTempVault()
    const outside = makeTempVault()
    const store = new FinancialsStore(vault)

    expect(() =>
      store.importRawCsv({
        filename: '../escape.csv',
        contentBase64: ceCsvBytes(['01/11/2026;Shop;CB;R1;;Carte;Alim;Hyper/supermarche;-10,00;;01/11/2026;01/11/2026;0'])
      })
    ).toThrow(FinancialsSecurityError)

    expect(() =>
      store.importRawCsv({
        filename: 'bad\0name.csv',
        contentBase64: ceCsvBytes(['01/11/2026;Shop;CB;R1;;Carte;Alim;Hyper/supermarche;-10,00;;01/11/2026;01/11/2026;0'])
      })
    ).toThrow(FinancialsSecurityError)

    expect(() =>
      store.importLegacyFiles({
        files: [{ relPath: '/etc/passwd', contentBase64: Buffer.from('x').toString('base64') }]
      })
    ).toThrow(FinancialsSecurityError)

    // Escaping symlink planted inside raw/ must be rejected
    const rawDir = path.join(vault, FINANCIALS_REL_ROOT, 'raw')
    fs.mkdirSync(rawDir, { recursive: true })
    fs.symlinkSync(outside, path.join(rawDir, '2026-11-05'))
    expect(() =>
      store.importRawCsv({
        filename: 'ce.csv',
        batchDate: '2026-11-05',
        contentBase64: ceCsvBytes(['01/11/2026;Shop;CB;R1;;Carte;Alim;Hyper/supermarche;-10,00;;01/11/2026;01/11/2026;0'])
      })
    ).toThrow(FinancialsSecurityError)
  })

  it('migrates legacy finance-tracker folders translating snake_case configs and attaching overrides by exact transaction_id', () => {
    const vault = makeTempVault()
    const legacyDir = makeTempVault()
    fs.mkdirSync(path.join(legacyDir, 'raw'), { recursive: true })
    fs.mkdirSync(path.join(legacyDir, 'config'), { recursive: true })
    fs.mkdirSync(path.join(legacyDir, 'data'), { recursive: true })

    const ceRaw = Buffer.from(
      [
        'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation',
        '28/08/2026;AUDRAS ET DELAUNO;VIR;R1;;Virement;Autre;Virement emis;-6950,00;;28/08/2026;28/08/2026;0'
      ].join('\r\n'),
      'latin1'
    )
    fs.writeFileSync(path.join(legacyDir, 'raw', 'ce.csv'), ceRaw)

    const expectedTxId = `${computeTransactionFingerprint(
      'CE-current-EUR',
      '2026-08-28',
      '2026-08-28',
      'AUDRAS ET DELAUNO',
      -695000,
      'EUR'
    )}-1`

    fs.writeFileSync(
      path.join(legacyDir, 'config', 'settings.json'),
      JSON.stringify({
        report_start: '2024-11-05',
        report_end: '2026-11-05',
        base_currency: 'EUR',
        transfer_window_days: 7,
        merchant_rules: [['audras', 'Rent and housing']],
        ce_category_map: { 'Hyper/supermarche': 'Groceries' }
      })
    )
    fs.writeFileSync(
      path.join(legacyDir, 'config', 'overrides.csv'),
      `transaction_id,flow,category,note\n${expectedTxId},Capital payment,Apartment purchase deposit,"Confirmed deposit"\n`
    )
    fs.writeFileSync(
      path.join(legacyDir, 'config', 'cash-snapshots.csv'),
      'as_of,account,currency,balance,source\n2026-11-05,Caisse d\'épargne,EUR,16002,User confirmation\n'
    )
    fs.writeFileSync(
      path.join(legacyDir, 'config', 'holdings-snapshots.csv'),
      'as_of,account,instrument,units,market_price_eur,market_value_eur,cost_basis_eur,source\n2026-11-05,Boursorama,Airbus,1,,,,User confirmation\n'
    )
    fs.writeFileSync(
      path.join(legacyDir, 'config', 'recurring-merchants.json'),
      JSON.stringify([['Rent', ['FONCIA ALPES DAUPHINE'], 'Monthly', 'Latest rent €703.13']])
    )
    fs.writeFileSync(
      path.join(legacyDir, 'config', 'price-sources.json'),
      JSON.stringify({
        equities: { Airbus: { symbol: 'AIR.PA', currency: 'EUR', exchange: 'Paris' } },
        crypto: { SOL: 'solana' },
        equity_feed: 'https://query1.finance.yahoo.com/v8/finance/chart/',
        crypto_feed: 'https://api.coingecko.com/api/v3/simple/price',
        fx_feed: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
      })
    )

    const store = new FinancialsStore(vault)
    const mig = store.importLegacyFolderFromDisk(legacyDir)

    expect(mig.importedRawFiles).toBe(1)
    expect(mig.importedOverrides).toBe(1)
    expect(mig.importedCashSnapshots).toBe(1)
    expect(mig.importedHoldingSnapshots).toBe(1)
    expect(mig.snapshot.overview.capitalPaymentsMinor).toBe(695000)
    expect(mig.snapshot.valuation.recordedCashBase).toBe(16002)
    expect(mig.snapshot.recurringMerchants[0].name).toBe('Rent')
    expect(mig.snapshot.priceSources.equities.Airbus.symbol).toBe('AIR.PA')
  })

  it('archives timestamped valuation history on offline refreshPrices', async () => {
    const vault = makeTempVault()
    const now = new Date('2026-11-11T18:00:00Z')
    const store = new FinancialsStore(vault, async (url) => {
      if (url.includes('coingecko')) {
        return JSON.stringify({ solana: { eur: 76.6, last_updated_at: Math.floor(now.getTime() / 1000) - 30 } })
      }
      return `<?xml version="1.0"?><Cube><Cube time="2026-11-11"><Cube currency="USD" rate="1.1127"/></Cube></Cube>`
    })

    store.updatePriceSources({
      equities: {},
      crypto: { SOL: 'solana' },
      equityFeed: 'https://query1.finance.yahoo.com/v8/finance/chart/',
      cryptoFeed: 'https://api.coingecko.com/api/v3/simple/price',
      fxFeed: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
    })
    store.upsertHoldingSnapshot({
      asOf: '2026-11-05',
      account: 'Revolut',
      instrument: 'SOL',
      units: 2,
      source: 'Confirmed'
    })

    const res = await store.refreshPrices({ mode: 'close', now })
    expect(res.valuation.holdingsValuedBase).toBe(153.2)
    const histDir = path.join(vault, FINANCIALS_REL_ROOT, 'derived', 'valuation-history')
    const histFiles = fs.readdirSync(histDir)
    expect(histFiles).toHaveLength(1)
    expect(histFiles[0]).toContain('-close.json')
  })
})
