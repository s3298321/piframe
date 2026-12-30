import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  computeTransactionFingerprint,
  detectCsvAdapter,
  parseRawBankFile,
  previewGenericCsv
} from '../src/shared/parsers'
import type { CsvImportProfile } from '../src/shared/types'

function utf8(str: string): Uint8Array {
  return new TextEncoder().encode(str)
}

describe('bank CSV parsers & legacy-compatible fingerprinting', () => {
  it('parses Caisse d’épargne CP1252 semicolon exports with same-day repeat multiplicity and legacy hash parity', () => {
    // Include CP1252 accented character é (0xe9) in "Café"
    const header =
      'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation\r\n'
    const row1 =
      '05/11/2026;FONCIA ALPES DAUPHINE;PRLV FONCIA;REF1;INFO1;Prelevement;Logement;Logement - autre;-703,13;;05/11/2026;05/11/2026;0\r\n'
    const row2 =
      '02/11/2026;Revolut 8271;CB Revolut 8271;REF2;;Carte bancaire;Banque;Banque et assurance - autre;-20,00;;01/11/2026;02/11/2026;0\r\n'
    const row3 =
      '02/11/2026;Revolut 8271;CB Revolut 8271;REF3;;Carte bancaire;Banque;Banque et assurance - autre;-20,00;;01/11/2026;02/11/2026;0\r\n'
    const row4 =
      '29/10/2026;SCHNEIDER ELECTRIC IND;VIR SEPA;REF4;SALAIRE;Virement recu;Revenus;Salaires;;+2893,10;29/10/2026;29/10/2026;0\r\n'
    const fullLatin1 = Buffer.from(`${header}${row1}${row2}${row3}${row4}`, 'latin1')

    expect(detectCsvAdapter(fullLatin1)).toBe('caisse-epargne-fr')

    const res = parseRawBankFile({
      sourceFile: '2026-11-05/ce.csv',
      bytes: fullLatin1,
      baseCurrency: 'EUR'
    })

    expect(res.adapter).toBe('caisse-epargne-fr')
    expect(res.encoding).toBe('windows-1252')
    expect(res.role).toBe('primary')
    expect(res.transactions).toHaveLength(4)

    const rent = res.transactions[0]
    expect(rent.account).toBe('CE-current-EUR')
    expect(rent.date).toBe('2026-11-05')
    expect(rent.amountMinor).toBe(-70313)
    expect(rent.baseAmountMinor).toBe(-70313)
    expect(rent.sourceCategory).toBe('Logement - autre')

    // Exact Python json.dumps(..., ensure_ascii=False) hash check
    const expectedFp = crypto
      .createHash('sha256')
      .update('["CE-current-EUR", "2026-11-05", "2026-11-05", "FONCIA ALPES DAUPHINE", -70313, "EUR"]')
      .digest('hex')
      .slice(0, 24)
    expect(computeTransactionFingerprint('CE-current-EUR', '2026-11-05', '2026-11-05', 'FONCIA ALPES DAUPHINE', -70313, 'EUR')).toBe(expectedFp)
    expect(rent.transactionId).toBe(`${expectedFp}-1`)

    // Legitimate identical same-day repeats get -1 and -2
    const rev1 = res.transactions[1]
    const rev2 = res.transactions[2]
    expect(rev1.transactionId.endsWith('-1')).toBe(true)
    expect(rev2.transactionId.endsWith('-2')).toBe(true)
    expect(rev1.transactionId.slice(0, 24)).toBe(rev2.transactionId.slice(0, 24))
    expect(res.transactions[3].amountMinor).toBe(289310)
    expect(res.firstDate).toBe('2026-10-29')
    expect(res.lastDate).toBe('2026-11-05')
  })

  it('parses Revolut French consolidated multi-section CSV with EUR/USD cash, running balance checks, and investments', () => {
    const csv = [
      '"Comptes courants Récapitulatifs",,,,',
      '"Investment Services Récapitulatifs",,,,',
      ',,"Rendement net","142,78€",',
      ',,"Rendement net","-39,04€",',
      '"Cryptos Récapitulatifs",,,,',
      ',,"Revenu net de gains en capital","-59,32€",',
      '"Revenus de staking","43,31€",,,',
      '"Comptes courants Relevés de transactions",,,,',
      '"Compte personnel (EUR)",,,,',
      '"Date","Description","Catégorie","Montant","Solde","Devise","État","Frais"',
      '"30 juil. 2024","Recharge sur Apple Pay","Rechargez","30,00€","30,00€","EUR","TERMINÉ","0,00€"',
      '"2 août 2024","Auchan","Alimentation","-20,98€","9,02€","EUR","TERMINÉ","0,50€"',
      '"Compte personnel (USD)",,,,',
      '"Date","Description","Catégorie","Montant","Montant (EUR)","Solde","Devise","État","x","y","z","Frais"',
      '"4 août 2024","Change en USD","Changes","21,54$","19,88€","21,54$","USD","TERMINÉ","","","","0,00$"',
      '"18 août 2024","OnlyFans","Paiement","-11,78$","-10,71€","9,76$","USD","TERMINÉ","","","","0,00$"',
      '"Investment Services Relevés de transactions",,,,',
      '"Autres transactions de compte de courtier",,,,',
      '"Date","Symbole","Type","Quantité","Prix","Devise","Valeur brute","x","Impôt","y","z","w","Frais"',
      '"10 janv. 2026","GOOGL","Achat","1","250,00€","EUR","250,00€","","0,00€","","","","1,00€"',
      '"Unités vendues",,,,',
      '"Date (de la vente)","Date (d\'acquisition)","Symbole","c3","c4","c5","Quantité","c7","c8","c9","c10","CloseUSD","OpenUSD","GrossEUR","CostEUR","PnlUSD","GainEUR","c17","TaxEUR","c19","c20","c21","FeeEUR"',
      '"12 févr. 2026","10 janv. 2026","AMD","x","x","x","1","x","x","x","x","$210.00","-$187.10","190,00€","-170,00€","$22.90","20,00€","x","0,00€","x","x","x","0,50€"',
      '"Unités vendues",,,,',
      '"Date (de la vente)","Date (d\'acquisition)","Symbole","c3","c4","c5","Quantité","c7","c8","c9","c10","CloseUSD","OpenUSD","GrossEUR","CostEUR","PnlUSD","GainEUR","c17","TaxEUR","c19","c20","c21","FeeEUR"',
      '"09/02/2026","09/02/2026","Gold XAU:CFD","x","x","x","1","x","x","x","x","$5,324.31","-$5,051.95","5\u202f324,31€","-5\u202f051,95€","-$272.36","-272,36€","x","0,00€","x","x","x","0,00€"',
      '"Cryptos Relevés de transactions",,,,',
      '"Relevé de transaction (acquisitions uniquement)",,,,',
      '"Date","Symbole","Quantité","Prix","Valeur","Frais"',
      '"31 janv. 2026","SOL","1,989117","50,00€","100,00€","1,49€"',
      '"Relevé de transaction (staking)",,,,',
      '"Date","Symbole","Quantité","Prix","Valeur","Frais"',
      '"4 févr. 2026","SOL","0,063188","50,00€","3,15€","0,00€"'
    ].join('\n')

    const bytes = utf8(csv)
    expect(detectCsvAdapter(bytes)).toBe('revolut-consolidated-fr')

    const res = parseRawBankFile({
      sourceFile: 'rev.csv',
      bytes,
      baseCurrency: 'EUR'
    })

    expect(res.adapter).toBe('revolut-consolidated-fr')
    expect(res.transactions).toHaveLength(4)
    expect(res.transactions[0].account).toBe('Revolut-EUR')
    expect(res.transactions[1].feeMinor).toBe(50)
    expect(res.transactions[3].account).toBe('Revolut-USD')
    expect(res.transactions[3].amountMinor).toBe(-1178)
    expect(res.transactions[3].baseAmountMinor).toBe(-1071)
    expect(res.transactions[3].currency).toBe('USD')

    // All 4 running balance checks succeed (2 opening inferred + 2 exact OK)
    expect(res.qualityChecks.every((c) => c.status !== 'Review')).toBe(true)
    expect(res.cashBalances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ account: 'Revolut-EUR', balance: 9.02, asOf: '2024-08-02' }),
        expect.objectContaining({ account: 'Revolut-USD', balance: 9.76, asOf: '2024-08-18' })
      ])
    )

    // Investment controls parsed from pre-section summary
    expect(res.investmentControls).toHaveLength(4)
    expect(res.investmentControls[0]).toMatchObject({ assetClass: 'Stocks', sourceValueBase: 142.78 })
    expect(res.investmentControls[1]).toMatchObject({ assetClass: 'CFD', sourceValueBase: -39.04 })

    // Investment events: 1 Stock Acq, 1 Stock Sale, 1 CFD Sale, 1 Crypto Acq, 1 Crypto Staking
    expect(res.investmentEvents).toHaveLength(5)
    const cfdSale = res.investmentEvents.find((e) => e.assetClass === 'CFD')
    expect(cfdSale).toMatchObject({
      event: 'Sale',
      grossBase: 5324.31,
      soldCostBase: 5051.95,
      gainBase: -272.36,
      rawCloseValueUsd: 5324.31,
      rawOpenValueUsd: 5051.95,
      rawGrossPnlUsd: -272.36
    })
  })

  it('parses Revolut CFD supplementary statement without adding cash or investment events', () => {
    const csv = [
      'Close trades',
      'Date opened,Date closed,Symbol,Security name,Direction,Quantity,Leverage,Open price,Close price,Open value,Close value,Gross PnL,Currency',
      '2026-02-09,2026-02-09,XAU:CFD,Gold,Sell (Short),1,1:20,5051.95,5324.31,5051.95,5324.31,-272.36,USD',
      '',
      'Other income & fees',
      'Date,Description,Symbol,Amount,Currency',
      '2026-02-09,Trading fee,XAU:CFD,-2.50,USD',
      '2026-02-10,Overnight fee,,-0.15,USD'
    ].join('\n')

    const bytes = utf8(csv)
    expect(detectCsvAdapter(bytes)).toBe('revolut-cfd-statement')
    const res = parseRawBankFile({ sourceFile: 'cfd.csv', bytes, baseCurrency: 'EUR' })
    expect(res.role).toBe('cfd-supplement')
    expect(res.transactions).toHaveLength(0)
    expect(res.investmentEvents).toHaveLength(0)
    expect(res.cfdTrades).toHaveLength(1)
    expect(res.cfdTrades[0].direction).toBe('Sell (Short)')
    expect(res.cfdFees).toHaveLength(2)
    expect(res.cfdFees[0].amountUsd).toBe(-2.5)
  })

  it('parses Generic CSV via saved profile, leaves foreign baseAmountMinor null if unmapped, and rejects unknown CSVs', () => {
    const profile: CsvImportProfile = {
      id: 'my-bank',
      name: 'My Bank USD',
      bank: 'Chase',
      account: 'Chase-USD',
      delimiter: ',',
      encoding: 'utf-8',
      skipRows: 0,
      dateFormat: 'MM/DD/YYYY',
      decimalSeparator: '.',
      defaultCurrency: 'USD',
      columns: {
        date: 'Posting Date',
        description: 'Merchant',
        amount: 'Amount'
      }
    }
    const csv = 'Posting Date,Merchant,Amount\n11/05/2026,Whole Foods,-45.20\n'
    const bytes = utf8(csv)

    expect(detectCsvAdapter(bytes)).toBe('unknown')
    expect(() => parseRawBankFile({ sourceFile: 'chase.csv', bytes, baseCurrency: 'EUR' })).toThrow(
      /Unknown CSV schema/i
    )
    expect(() => parseRawBankFile({ sourceFile: 'empty.csv', bytes: utf8(''), baseCurrency: 'EUR' })).toThrow()

    const preview = previewGenericCsv(bytes, { delimiter: ',', encoding: 'utf-8' })
    expect(preview.headers).toEqual(['Posting Date', 'Merchant', 'Amount'])
    expect(preview.sampleRows).toHaveLength(1)

    const parsed = parseRawBankFile({
      sourceFile: 'chase.csv',
      bytes,
      adapter: 'generic-csv',
      profile,
      baseCurrency: 'EUR'
    })
    expect(parsed.transactions).toHaveLength(1)
    expect(parsed.transactions[0]).toMatchObject({
      account: 'Chase-USD',
      date: '2026-11-05',
      description: 'Whole Foods',
      amountMinor: -4520,
      currency: 'USD',
      baseAmountMinor: null
    })
  })
})
