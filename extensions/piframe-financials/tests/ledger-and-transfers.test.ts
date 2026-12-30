import { describe, expect, it } from 'vitest'
import {
  classifyTransaction,
  computeImportTimeLearnedOverrides,
  computeOverviewAndMonthly,
  reconcileLedger
} from '../src/shared/ledger'
import { parseRawBankFile, type ParsedRawFileResult } from '../src/shared/parsers'
import { createDefaultSettings, type TransactionOverride } from '../src/shared/types'

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

function makeCeCsv(rows: string[]): Uint8Array {
  const header =
    'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation'
  return Buffer.from([header, ...rows].join('\r\n'), 'latin1')
}

function makeRevCsv(eurRows: string[]): Uint8Array {
  const lines = [
    '"Comptes courants Relevés de transactions",,,,',
    '"Compte personnel (EUR)",,,,',
    '"Date","Description","Catégorie","Montant","Solde","Devise","État","Frais"',
    ...eurRows
  ]
  return utf8(lines.join('\n'))
}

describe('ledger reconciliation, overlap anomalies, transfer matching & overview', () => {
  it('deduplicates overlapping exports by max multiplicity while preserving identical same-day repeats and provenance', () => {
    const fileA = parseRawBankFile({
      sourceFile: '2026-11-01/ce.csv',
      bytes: makeCeCsv([
        '01/11/2026;Carrefour;CB;R1;;Carte;Alim;Hyper/supermarche;-12,50;;01/11/2026;01/11/2026;0',
        '01/11/2026;Carrefour;CB;R2;;Carte;Alim;Hyper/supermarche;-12,50;;01/11/2026;01/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })
    const fileB = parseRawBankFile({
      sourceFile: '2026-11-05/ce.csv',
      bytes: makeCeCsv([
        '01/11/2026;Carrefour;CB;R1;;Carte;Alim;Hyper/supermarche;-12,50;;01/11/2026;01/11/2026;0',
        '01/11/2026;Carrefour;CB;R2;;Carte;Alim;Hyper/supermarche;-12,50;;01/11/2026;01/11/2026;0',
        '05/11/2026;FONCIA ALPES DAUPHINE;PRLV;R3;;Prelevement;Logement;Logement - autre;-703,13;;05/11/2026;05/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })

    const settings = createDefaultSettings()
    const res = reconcileLedger({
      parsedFiles: [fileA, fileB],
      manualTransactions: [],
      overrides: [],
      settings
    })

    expect(res.transactions).toHaveLength(3)
    const carrefours = res.transactions.filter((t) => t.description === 'Carrefour')
    expect(carrefours).toHaveLength(2)
    expect(carrefours.map((t) => t.transactionId.slice(-2)).sort()).toEqual(['-1', '-2'])
    // Both overlapping exports are linked in provenance
    const provForFirst = res.provenance.filter((p) => p.recordId === carrefours[0].transactionId)
    expect(provForFirst.map((p) => p.sourceFile).sort()).toEqual([
      '2026-11-01/ce.csv',
      '2026-11-05/ce.csv'
    ])
  })

  it('flags overlap anomalies when a row inside an account overlap window changed between exports', () => {
    const fileA = parseRawBankFile({
      sourceFile: '2026-11-03/ce.csv',
      bytes: makeCeCsv([
        '01/11/2026;Carrefour;CB;R1;;Carte;Alim;Hyper/supermarche;-10,00;;01/11/2026;01/11/2026;0',
        '02/11/2026;Bakery Old Name;CB;R2;;Carte;Alim;Alimentation - autre;-5,00;;02/11/2026;02/11/2026;0',
        '03/11/2026;Auchan;CB;R3;;Carte;Alim;Hyper/supermarche;-20,00;;03/11/2026;03/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })
    const fileB = parseRawBankFile({
      sourceFile: '2026-11-05/ce.csv',
      bytes: makeCeCsv([
        '01/11/2026;Carrefour;CB;R1;;Carte;Alim;Hyper/supermarche;-10,00;;01/11/2026;01/11/2026;0',
        '02/11/2026;Bakery Renamed;CB;R2;;Carte;Alim;Alimentation - autre;-5,00;;02/11/2026;02/11/2026;0',
        '03/11/2026;Auchan;CB;R3;;Carte;Alim;Hyper/supermarche;-20,00;;03/11/2026;03/11/2026;0',
        '05/11/2026;Lidl;CB;R4;;Carte;Alim;Hyper/supermarche;-15,00;;05/11/2026;05/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })

    const res = reconcileLedger({
      parsedFiles: [fileA, fileB],
      manualTransactions: [],
      overrides: [],
      settings: createDefaultSettings()
    })

    // Both mutated rows remain visible (never silently dropped) and flagged
    expect(res.transactions.filter((t) => t.date === '2026-11-02')).toHaveLength(2)
    expect(res.qualityChecks.some((q) => q.status === 'Review' && q.check.includes('Overlap anomaly'))).toBe(true)
    expect(res.reviewQueue.some((r) => r.reason.includes('Overlap anomaly'))).toBe(true)
  })

  it('safely skips invalid user regex in merchantRules without crashing and logs a config warning', () => {
    const settings = createDefaultSettings()
    settings.merchantRules.unshift(['[unclosed-regex', 'Broken'])

    const file = parseRawBankFile({
      sourceFile: 'ce.csv',
      bytes: makeCeCsv([
        '05/11/2026;Carrefour;CB;R1;;Carte;Alim;Hyper/supermarche;-25,00;;05/11/2026;05/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })

    const classified = classifyTransaction(file.transactions[0], settings)
    expect(classified.category).toBe('Groceries')
    expect(classified.configWarnings.length).toBeGreaterThan(0)

    const res = reconcileLedger({
      parsedFiles: [file],
      manualTransactions: [],
      overrides: [],
      settings
    })
    expect(res.qualityChecks.some((q) => q.check.includes('Config regex') && q.status === 'Review')).toBe(true)
  })

  it('matches cross-bank 1:1 transfers, flags equal-distance ties, and applies overrides including baseAmountMinorOverride', () => {
    const ce = parseRawBankFile({
      sourceFile: 'ce.csv',
      bytes: makeCeCsv([
        '06/11/2024;Revolut 8271;CB Revolut;R1;;Carte;Banque;Banque et assurance - autre;-20,00;;04/11/2024;06/11/2024;0',
        '06/11/2024;Revolut 8271;CB Revolut;R2;;Carte;Banque;Banque et assurance - autre;-20,00;;04/11/2024;06/11/2024;0',
        '06/11/2024;Starbucks;CB;R3;;Carte;Resto;Restaurant;-20,00;;04/11/2024;06/11/2024;0'
      ]),
      baseCurrency: 'EUR'
    })
    const rev = parseRawBankFile({
      sourceFile: 'rev.csv',
      bytes: makeRevCsv([
        '"4 nov. 2024","Recharge sur Apple Pay","Rechargez","20,00€","20,00€","EUR","TERMINÉ","0,00€"',
        '"4 nov. 2024","Recharge sur Apple Pay","Rechargez","20,00€","40,00€","EUR","TERMINÉ","0,00€"'
      ]),
      baseCurrency: 'EUR'
    })

    const starbucksId = ce.transactions[2].transactionId
    const overrides: TransactionOverride[] = [
      {
        transactionId: starbucksId,
        flow: 'Expense',
        category: 'Coffee override',
        note: 'Confirmed',
        resolved: true
      }
    ]

    const res = reconcileLedger({
      parsedFiles: [ce, rev],
      manualTransactions: [],
      overrides,
      settings: createDefaultSettings()
    })

    expect(res.transfers).toHaveLength(2)
    expect(res.transfers[0].note).toContain('provisional')
    const starbucks = res.transactions.find((t) => t.transactionId === starbucksId)!
    expect(starbucks.category).toBe('Coffee override')
    expect(starbucks.transferGroup).toBe('')
    expect(starbucks.overrideApplied).toBe(true)
  })

  it('materializes import-time learned overrides only when existing (account, description, sign) agree unambiguously', () => {
    const settings = createDefaultSettings()
    const file1 = parseRawBankFile({
      sourceFile: 'ce1.csv',
      bytes: makeCeCsv([
        '01/10/2026;MYSTERY SHOP;CB;R1;;Carte;Autre;Autre;-15,00;;01/10/2026;01/10/2026;0',
        '02/10/2026;AMBIGUOUS CO;CB;R2;;Carte;Autre;Autre;-10,00;;02/10/2026;02/10/2026;0',
        '03/10/2026;AMBIGUOUS CO;CB;R3;;Carte;Autre;Autre;-12,00;;03/10/2026;03/10/2026;0'
      ]),
      baseCurrency: 'EUR'
    })
    const overrides: TransactionOverride[] = [
      { transactionId: file1.transactions[0].transactionId, flow: 'Expense', category: 'Groceries', note: '' },
      { transactionId: file1.transactions[1].transactionId, flow: 'Expense', category: 'Education', note: '' },
      { transactionId: file1.transactions[2].transactionId, flow: 'Expense', category: 'Entertainment', note: '' }
    ]
    const before = reconcileLedger({
      parsedFiles: [file1],
      manualTransactions: [],
      overrides,
      settings
    })

    const file2 = parseRawBankFile({
      sourceFile: 'ce2.csv',
      bytes: makeCeCsv([
        '05/11/2026;MYSTERY SHOP;CB;R4;;Carte;Autre;Autre;-18,00;;05/11/2026;05/11/2026;0',
        '06/11/2026;AMBIGUOUS CO;CB;R5;;Carte;Autre;Autre;-14,00;;06/11/2026;06/11/2026;0'
      ]),
      baseCurrency: 'EUR'
    })
    const afterPreview = reconcileLedger({
      parsedFiles: [file1, file2],
      manualTransactions: [],
      overrides,
      settings
    })
    const newIds = new Set(file2.transactions.map((t) => t.transactionId))
    const learned = computeImportTimeLearnedOverrides(
      before.transactions,
      overrides,
      afterPreview.transactions.filter((t) => newIds.has(t.transactionId))
    )

    expect(learned).toHaveLength(1)
    expect(learned[0]).toMatchObject({
      transactionId: file2.transactions[0].transactionId,
      flow: 'Expense',
      category: 'Groceries'
    })
  })

  it('computes Overview & Monthly totals excluding transfers/capital/investments and computes full-month average', () => {
    const ce: ParsedRawFileResult = parseRawBankFile({
      sourceFile: 'ce.csv',
      bytes: makeCeCsv([
        '15/11/2025;ACME PAYROLL;VIR;R1;SALAIRE;Virement recu;Revenus;Salaires;;+3000,00;15/11/2025;15/11/2025;0',
        '15/11/2025;Carrefour;CB;R2;;Carte;Alim;Hyper/supermarche;-100,00;;15/11/2025;15/11/2025;0',
        '01/12/2025;ACME PAYROLL;VIR;R3;SALAIRE;Virement recu;Revenus;Salaires;;+3000,00;01/12/2025;01/12/2025;0',
        '10/12/2025;Carrefour;CB;R4;;Carte;Alim;Hyper/supermarche;-200,00;;10/12/2025;10/12/2025;0',
        '12/12/2025;NOTARY ESCROW OFFICE;VIR;R5;;Virement;Autre;Virement emis;-6950,00;;12/12/2025;12/12/2025;0',
        '05/01/2026;Carrefour;CB;R6;;Carte;Alim;Hyper/supermarche;-50,00;;05/01/2026;05/01/2026;0'
      ]),
      baseCurrency: 'EUR'
    })

    const settings = createDefaultSettings()
    settings.reportStart = '2025-11-15'
    settings.reportEnd = '2026-01-05'

    const rec = reconcileLedger({
      parsedFiles: [ce],
      manualTransactions: [],
      overrides: [
        {
          transactionId: ce.transactions[4].transactionId,
          flow: 'Capital payment',
          category: 'Property purchase deposit',
          note: 'Notary escrow'
        }
      ],
      settings
    })
    const { overview, monthly, categories } = computeOverviewAndMonthly(
      rec.transactions,
      settings,
      rec.accountCoverage,
      '2026-11-05'
    )

    expect(overview.incomeMinor).toBe(600000)
    expect(overview.netSpendingMinor).toBe(35000)
    expect(overview.capitalPaymentsMinor).toBe(695000)
    expect(overview.residualMinor).toBe(600000 - 35000)
    // Only Dec 2025 is a full month (Nov starts on 15th, Jan ends on 5th)
    expect(monthly.find((m) => m.month === '2025-11')?.coverage).toBe('Partial month')
    expect(monthly.find((m) => m.month === '2025-12')?.coverage).toBe('Full month')
    expect(monthly.find((m) => m.month === '2026-01')?.coverage).toBe('Partial month')
    expect(overview.fullMonthAvgSpendingMinor).toBe(20000)
    expect(categories[0]).toMatchObject({ category: 'Groceries', netMinor: 35000 })
  })
})
