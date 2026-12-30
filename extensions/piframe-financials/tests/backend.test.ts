import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { activate } from '../src/main/index'
import {
  EVENT_FINANCIALS_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type PiframeMainContext
} from '../src/shared/types'

const tempDirs: string[] = []
function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-fin-rpc-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeMainCtx(vaultPath: string | null): {
  ctx: PiframeMainContext
  handlers: Map<string, BackendRpcHandler>
  events: Array<{ event: string; payload: unknown }>
} {
  const handlers = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload: unknown }> = []
  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: process.cwd(),
    vaultPath,
    registerRpc(method, handler) {
      handlers.set(method, handler)
    },
    emit(event, payload) {
      events.push({ event, payload })
    },
    settings: {
      getAll: () => ({}),
      get: () => undefined,
      set: () => {},
      delete: () => {},
      reset: () => {}
    },
    services: {
      register: () => () => {},
      has: () => false,
      list: () => [],
      call: async () => undefined as never,
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: false,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => () => {},
      lock: () => {}
    },
    registerFileTreeContextActions: () => () => {}
  }
  return { ctx, handlers, events }
}

describe('piframe-financials Main RPC backend', () => {
  it('registers all financials.* RPC handlers, emits financials.changed on mutations, blocks host path RPCs, and cleans up on dispose', async () => {
    const vault = makeVault()
    const { ctx, handlers, events } = makeMainCtx(vault)
    const dispose = activate(ctx)

    expect(globalThis.__PIFRAME_FINANCIALS__?.vaultPath).toBe(vault)
    expect(handlers.has('financials.getSnapshot')).toBe(true)
    expect(handlers.has('financials.listTransactions')).toBe(true)
    expect(handlers.has('financials.importRawCsv')).toBe(true)
    expect(handlers.has('financials.importLegacyFiles')).toBe(true)
    expect(handlers.has('financials.importLegacyFolder')).toBe(false) // Strictly forbidden over renderer RPC
    expect(handlers.has('financials.refreshPrices')).toBe(true)

    const initial = (await handlers.get('financials.getSnapshot')!({})) as { initialized: boolean }
    expect(initial.initialized).toBe(false)

    // Add manual transaction -> emits financials.changed
    const added = (await handlers.get('financials.addManualTransaction')!({
      date: '2026-11-05',
      account: 'Cash-EUR',
      description: 'Groceries market',
      amountMinor: -3500,
      currency: 'EUR',
      flow: 'Expense',
      category: 'Groceries'
    })) as { transactionId: string; snapshot: { totalTransactionCount: number } }
    expect(added.snapshot.totalTransactionCount).toBe(1)
    expect(events.some((e) => e.event === EVENT_FINANCIALS_CHANGED)).toBe(true)

    // Update active context & verify global bridge reflects it
    await handlers.get('financials.setActiveContext')!({
      tab: 'spending',
      subview: 'score',
      selectedMonth: '2026-10',
      selectedTransactionId: null,
      openSheet: null
    })
    expect(globalThis.__PIFRAME_FINANCIALS__?.getActiveContext()).toMatchObject({
      tab: 'spending',
      subview: 'score',
      selectedMonth: '2026-10'
    })

    // Preview generic CSV works cleanly
    const preview = (await handlers.get('financials.previewGenericCsv')!({
      contentBase64: Buffer.from('Date,Merchant,Amount\n2026-11-05,Coffee,-4.50\n').toString('base64'),
      delimiter: ',',
      encoding: 'utf-8'
    })) as { headers: string[]; sampleRows: string[][] }
    expect(preview.headers).toEqual(['Date', 'Merchant', 'Amount'])

    dispose()
    expect(globalThis.__PIFRAME_FINANCIALS__).toBeUndefined()
  })
})
