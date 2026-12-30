import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import piframeFinancialsExtension, { createFinancialsTools, type PiToolDefinition } from '../index'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-fin-pi-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  delete globalThis.__PIFRAME_FINANCIALS__
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function getTool(tools: PiToolDefinition[], name: string): PiToolDefinition {
  const found = tools.find((t) => t.name === name)
  if (!found) throw new Error(`Tool "${name}" not registered`)
  return found
}

describe('piframe-financials Pi CLI & desktop extension tools', () => {
  it('registers all tools and works in standalone CLI mode and live desktop mode with notifyChanged', async () => {
    const registered: PiToolDefinition[] = []
    piframeFinancialsExtension({ registerTool: (t) => registered.push(t) })
    expect(registered.length).toBeGreaterThanOrEqual(19)

    const vault = makeTempDir()
    const notifyChanged = vi.fn()
    globalThis.__PIFRAME_FINANCIALS__ = {
      vaultPath: vault,
      getActiveContext: () => ({
        tab: 'overview',
        subview: null,
        selectedMonth: null,
        selectedTransactionId: null,
        openSheet: null
      }),
      notifyChanged
    }

    const tools = createFinancialsTools()
    const ctx = { cwd: vault }

    // Import raw CE CSV from disk
    const csvPath = path.join(makeTempDir(), 'ce.csv')
    fs.writeFileSync(
      csvPath,
      Buffer.from(
        [
          'Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation',
          '10/10/2026;MYSTERY SHOP;CB;R1;;Carte;Autre;Autre;-50,00;;10/10/2026;10/10/2026;0',
          '29/10/2026;SCHNEIDER ELECTRIC IND;VIR;R2;SALAIRE;Virement recu;Revenus;Salaires;;+2850,00;29/10/2026;29/10/2026;0'
        ].join('\r\n'),
        'latin1'
      )
    )

    const impRes = await getTool(tools, 'financials_import_csv').execute(
      'c1',
      { filePath: csvPath, batchDate: '2026-10-31' },
      undefined,
      undefined,
      ctx
    )
    expect(impRes.isError).toBeFalsy()
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    const listRes = await getTool(tools, 'financials_list_transactions').execute(
      'c2',
      { reviewOnly: true },
      undefined,
      undefined,
      ctx
    )
    const listData = listRes.details as { items: Array<{ transactionId: string }> }
    expect(listData.items).toHaveLength(1)

    // Batch classify via financials_classify_transaction
    const clsRes = await getTool(tools, 'financials_classify_transaction').execute(
      'c3',
      {
        updates: [
          {
            transactionId: listData.items[0].transactionId,
            flow: 'Expense',
            category: 'Groceries',
            note: 'Classified by Pi',
            resolved: true
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clsRes.isError).toBeFalsy()
    expect(notifyChanged).toHaveBeenCalledTimes(2)

    // Set spending score note & read spending scores
    await getTool(tools, 'financials_set_spending_score_note').execute(
      'c4',
      { month: '2026-10', recommendation: 'Keep groceries steady.' },
      undefined,
      undefined,
      ctx
    )
    const scoresRes = await getTool(tools, 'financials_get_spending_scores').execute(
      'c5',
      {},
      undefined,
      undefined,
      ctx
    )
    const scores = scoresRes.details as { scores: Array<{ month: string; recommendation: string }> }
    expect(scores.scores.find((s) => s.month === '2026-10')?.recommendation).toBe(
      'Keep groceries steady.'
    )

    // CLI mode active context (no desktop bridge)
    delete globalThis.__PIFRAME_FINANCIALS__
    const cliCtx = await getTool(tools, 'financials_get_active_context').execute(
      'c6',
      {},
      undefined,
      undefined,
      ctx
    )
    expect(cliCtx.details).toEqual({ mode: 'cli' })
  })
})
