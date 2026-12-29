import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_DIET_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type BatchWithRequirements,
  type CalculateRecipeMacrosResult,
  type DietActiveContext,
  type DietSnapshot,
  type InventoryItem,
  type PiframeMainContext,
  type Recipe,
  type RegimeDayView,
  type RegimeEntryView,
  type RestockResult
} from '../src/shared/types'
import { DietNotFoundError, DietValidationError } from '../src/main/store'
import activate from '../src/main/index'

const ONE_PX_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

const EXPECTED_RPC_METHODS = [
  'diet.getSnapshot',
  'diet.getBatchDetail',
  'diet.addInventoryItem',
  'diet.updateInventoryItem',
  'diet.restockInventoryItem',
  'diet.deleteInventoryItem',
  'diet.createRecipe',
  'diet.updateRecipe',
  'diet.deleteRecipe',
  'diet.calculateRecipeMacros',
  'diet.addRecipeImage',
  'diet.readRecipeImage',
  'diet.deleteRecipeImage',
  'diet.createBatch',
  'diet.updateBatch',
  'diet.completeBatch',
  'diet.cancelBatch',
  'diet.deleteBatch',
  'diet.duplicateBatch',
  'diet.getRegimeDay',
  'diet.addRegimeEntry',
  'diet.updateRegimeEntry',
  'diet.consumeRegimeEntry',
  'diet.unconsumeRegimeEntry',
  'diet.deleteRegimeEntry',
  'diet.setActiveContext'
] as const

interface MockMainHarness {
  ctx: PiframeMainContext
  handlers: Map<string, BackendRpcHandler>
  emitted: Array<{ event: string; payload?: unknown }>
  callRpc: <T = unknown>(method: string, params?: unknown) => Promise<T>
  clearEmitted: () => void
}

function createMockContext(vaultPath: string | null): MockMainHarness {
  const handlers = new Map<string, BackendRpcHandler>()
  const emitted: Array<{ event: string; payload?: unknown }> = []

  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: path.resolve(import.meta.dirname, '..'),
    vaultPath,
    registerRpc: (method, handler) => {
      handlers.set(method, handler)
    },
    emit: (event, payload) => {
      emitted.push({ event, payload })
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
      call: async <T = unknown>() => undefined as T,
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

  return {
    ctx,
    handlers,
    emitted,
    callRpc: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const handler = handlers.get(method)
      if (!handler) {
        throw new Error(`RPC method not registered: ${method}`)
      }
      return (await handler(params)) as T
    },
    clearEmitted: () => {
      emitted.length = 0
    }
  }
}

let tmpDirs: string[] = []
let cleanups: Array<() => void> = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-diet-backend-'))
  tmpDirs.push(dir)
  return dir
}

beforeEach(() => {
  tmpDirs = []
  cleanups = []
  delete globalThis.__PIFRAME_DIET__
})

afterEach(() => {
  for (const cleanup of cleanups.reverse()) {
    cleanup()
  }
  delete globalThis.__PIFRAME_DIET__
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('piframe-diet main RPC backend — registration & null vault', () => {
  it('registers all 26 RPC methods and exposes globalThis.__PIFRAME_DIET__', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    const deactivate = activate(harness.ctx)
    cleanups.push(deactivate)

    expect([...harness.handlers.keys()].sort()).toEqual([...EXPECTED_RPC_METHODS].sort())
    expect(globalThis.__PIFRAME_DIET__).toBeDefined()
    expect(globalThis.__PIFRAME_DIET__?.vaultPath).toBe(vaultPath)
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext()).toEqual({
      tab: 'inventory',
      recipeId: null,
      batchId: null,
      regimeDate: null
    })

    const snapshot = await harness.callRpc<DietSnapshot>('diet.getSnapshot')
    expect(snapshot).toEqual({
      inventory: [],
      recipes: [],
      batches: [],
      batchPortionUsage: {},
      regimeDates: []
    })
    expect(harness.emitted).toEqual([])
  })

  it('returns empty snapshot and throws "No vault is currently open." for store RPCs when vaultPath is null', async () => {
    const harness = createMockContext(null)
    const deactivate = activate(harness.ctx)
    cleanups.push(deactivate)

    expect(globalThis.__PIFRAME_DIET__?.vaultPath).toBeNull()
    expect(await harness.callRpc<DietSnapshot>('diet.getSnapshot')).toEqual({
      inventory: [],
      recipes: [],
      batches: [],
      batchPortionUsage: {},
      regimeDates: []
    })

    const callsRequiringVault: Array<[string, unknown]> = [
      ['diet.getBatchDetail', { id: 'bat-00000001' }],
      [
        'diet.addInventoryItem',
        { label: 'Chicken', quantity: 500, unit: 'g', macros: { protein: 31, carbs: 0, fat: 3.6 } }
      ],
      ['diet.updateInventoryItem', { id: 'inv-00000001', quantity: 100 }],
      ['diet.restockInventoryItem', { id: 'inv-00000001', quantity: 100, unit: 'g' }],
      ['diet.deleteInventoryItem', { id: 'inv-00000001' }],
      ['diet.createRecipe', { title: 'Bowl', ingredients: [] }],
      ['diet.updateRecipe', { id: 'rcp-00000001', title: 'Bowl 2' }],
      ['diet.deleteRecipe', { id: 'rcp-00000001' }],
      ['diet.calculateRecipeMacros', { ingredients: [] }],
      [
        'diet.addRecipeImage',
        { recipeId: 'rcp-00000001', filename: 'photo.png', base64: ONE_PX_PNG_BASE64 }
      ],
      ['diet.readRecipeImage', { recipeId: 'rcp-00000001', imagePath: 'images/photo.png' }],
      ['diet.deleteRecipeImage', { recipeId: 'rcp-00000001', imagePath: 'images/photo.png' }],
      ['diet.createBatch', { title: 'Week 1' }],
      ['diet.updateBatch', { id: 'bat-00000001', title: 'Week 2' }],
      ['diet.completeBatch', { id: 'bat-00000001' }],
      ['diet.cancelBatch', { id: 'bat-00000001' }],
      ['diet.deleteBatch', { id: 'bat-00000001' }],
      ['diet.duplicateBatch', { id: 'bat-00000001' }],
      ['diet.getRegimeDay', { date: '2026-12-29' }],
      [
        'diet.addRegimeEntry',
        {
          date: '2026-12-29',
          mealSlot: 'lunch',
          source: 'inventory',
          inventoryItemId: 'inv-00000001',
          quantity: 100,
          unit: 'g'
        }
      ],
      ['diet.updateRegimeEntry', { date: '2026-12-29', id: 'reg-00000001', notes: 'Updated' }],
      ['diet.consumeRegimeEntry', { date: '2026-12-29', id: 'reg-00000001' }],
      ['diet.unconsumeRegimeEntry', { date: '2026-12-29', id: 'reg-00000001' }],
      ['diet.deleteRegimeEntry', { date: '2026-12-29', id: 'reg-00000001' }]
    ]

    for (const [method, params] of callsRequiringVault) {
      await expect(harness.callRpc(method, params)).rejects.toThrow('No vault is currently open.')
    }
    expect(harness.emitted).toEqual([])
  })
})

describe('piframe-diet main RPC backend — inventory, recipes, images & batches', () => {
  it('delegates inventory CRUD and emits EVENT_DIET_CHANGED only on mutations', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    cleanups.push(activate(harness.ctx))

    const added = await harness.callRpc<InventoryItem>('diet.addInventoryItem', {
      label: 'Chicken Breast',
      brand: 'Kirkland',
      quantity: 1000,
      unit: 'g',
      macros: { protein: 31, carbs: 0, fat: 3.6 }
    })
    expect(added.label).toBe('Chicken Breast')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const updated = await harness.callRpc<InventoryItem>('diet.updateInventoryItem', {
      id: added.id,
      quantity: 800,
      notes: 'Fridge'
    })
    expect(updated.quantity).toBe(800)
    expect(updated.notes).toBe('Fridge')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const restocked = await harness.callRpc<RestockResult>('diet.restockInventoryItem', {
      id: added.id,
      quantity: 0.5,
      unit: 'kg'
    })
    expect(restocked.item.quantity).toBe(1300)
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const snap = await harness.callRpc<DietSnapshot>('diet.getSnapshot')
    expect(snap.inventory).toHaveLength(1)
    expect(snap.inventory[0].quantity).toBe(1300)
    expect(harness.emitted).toEqual([])

    const deleted = await harness.callRpc<{ deleted: true; id: string }>('diet.deleteInventoryItem', {
      id: added.id
    })
    expect(deleted).toEqual({ deleted: true, id: added.id })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])
  })

  it('delegates recipe CRUD, macro calculation, and image RPCs with correct event emission', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    cleanups.push(activate(harness.ctx))

    await harness.callRpc('diet.addInventoryItem', {
      label: 'Oats',
      quantity: 1000,
      unit: 'g',
      macros: { protein: 17, carbs: 66, fat: 7 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    harness.clearEmitted()

    const created = await harness.callRpc<Recipe>('diet.createRecipe', {
      title: 'Overnight Oats',
      tags: ['breakfast'],
      ingredients: [
        {
          primary: { label: 'Oats', quantity: 100, unit: 'g' }
        }
      ],
      autoCalculateMacros: true,
      instructions: 'Soak overnight.'
    })
    expect(created.macrosPerPortion).toEqual({ protein: 17, carbs: 66, fat: 7 })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const macroCalc = await harness.callRpc<CalculateRecipeMacrosResult>(
      'diet.calculateRecipeMacros',
      {
        ingredients: [
          {
            id: 'ing-1',
            primary: { label: 'Oats', quantity: 50, unit: 'g' }
          }
        ]
      }
    )
    expect(macroCalc.macrosPerPortion).toEqual({ protein: 8.5, carbs: 33, fat: 3.5 })
    expect(macroCalc.unmatchedIngredients).toEqual([])
    expect(harness.emitted).toEqual([])

    const updated = await harness.callRpc<Recipe>('diet.updateRecipe', {
      id: created.id,
      title: 'Protein Overnight Oats'
    })
    expect(updated.title).toBe('Protein Overnight Oats')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const addedImage = await harness.callRpc<{ imagePath: string; markdown: string }>(
      'diet.addRecipeImage',
      {
        recipeId: created.id,
        filename: 'oats.png',
        base64: ONE_PX_PNG_BASE64
      }
    )
    expect(addedImage.imagePath).toBe('images/oats.png')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const readImage = await harness.callRpc<{ dataUrl: string; mimeType: string }>(
      'diet.readRecipeImage',
      {
        recipeId: created.id,
        imagePath: addedImage.imagePath
      }
    )
    expect(readImage.mimeType).toBe('image/png')
    expect(readImage.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(harness.emitted).toEqual([])

    const deletedImage = await harness.callRpc<{ deleted: true; imagePath: string }>(
      'diet.deleteRecipeImage',
      {
        recipeId: created.id,
        imagePath: addedImage.imagePath
      }
    )
    expect(deletedImage).toEqual({ deleted: true, imagePath: 'images/oats.png' })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    await harness.callRpc('diet.setActiveContext', {
      tab: 'cookbook',
      recipeId: created.id
    })

    harness.clearEmitted()
    const deletedRecipe = await harness.callRpc<{ deleted: true; id: string }>(
      'diet.deleteRecipe',
      { id: created.id }
    )
    expect(deletedRecipe).toEqual({ deleted: true, id: created.id })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext().recipeId).toBeNull()
  })

  it('delegates batch lifecycle RPCs, getBatchDetail, and throws DietNotFoundError for missing batch', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    cleanups.push(activate(harness.ctx))

    await harness.callRpc('diet.addInventoryItem', {
      label: 'Rice',
      quantity: 1000,
      unit: 'g',
      macros: { protein: 7, carbs: 78, fat: 0.6 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    const recipe = await harness.callRpc<Recipe>('diet.createRecipe', {
      title: 'Steamed Rice',
      ingredients: [{ primary: { label: 'Rice', quantity: 100, unit: 'g' } }],
      autoCalculateMacros: true
    })
    harness.clearEmitted()

    const created = await harness.callRpc<BatchWithRequirements>('diet.createBatch', {
      title: 'Monday Prep',
      dishes: [{ recipeId: recipe.id, portions: 2 }]
    })
    expect(created.batch.status).toBe('in_progress')
    expect(created.requirements?.canComplete).toBe(true)
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const detail = await harness.callRpc<BatchWithRequirements>('diet.getBatchDetail', {
      id: created.batch.id
    })
    expect(detail.batch.id).toBe(created.batch.id)
    expect(detail.requirements?.totalPortions).toBe(2)
    expect(harness.emitted).toEqual([])

    await expect(
      harness.callRpc('diet.getBatchDetail', { id: 'bat-00000000' })
    ).rejects.toBeInstanceOf(DietNotFoundError)
    expect(harness.emitted).toEqual([])

    const dishId = created.batch.dishes[0].dishId
    const updated = await harness.callRpc<BatchWithRequirements>('diet.updateBatch', {
      id: created.batch.id,
      title: 'Monday Prep Updated',
      updateDishes: [{ dishId, portions: 3 }]
    })
    expect(updated.batch.title).toBe('Monday Prep Updated')
    expect(updated.requirements?.totalPortions).toBe(3)
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const duplicated = await harness.callRpc<BatchWithRequirements>('diet.duplicateBatch', {
      id: created.batch.id,
      title: 'Tuesday Prep'
    })
    expect(duplicated.batch.title).toBe('Tuesday Prep')
    expect(duplicated.batch.id).not.toBe(created.batch.id)
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const completed = await harness.callRpc<BatchWithRequirements>('diet.completeBatch', {
      id: created.batch.id,
      preparedAt: '2026-12-29T10:00:00.000Z'
    })
    expect(completed.batch.status).toBe('done')
    expect(completed.batch.preparedAt).toBe('2026-12-29T10:00:00.000Z')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const cancelled = await harness.callRpc<BatchWithRequirements>('diet.cancelBatch', {
      id: duplicated.batch.id
    })
    expect(cancelled.batch.status).toBe('cancelled')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    await harness.callRpc('diet.setActiveContext', {
      tab: 'batches',
      batchId: duplicated.batch.id
    })

    harness.clearEmitted()
    const deleted = await harness.callRpc<{ deleted: true; id: string }>('diet.deleteBatch', {
      id: duplicated.batch.id
    })
    expect(deleted).toEqual({ deleted: true, id: duplicated.batch.id })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext().batchId).toBeNull()
  })

  it('delegates Regime RPCs and emits EVENT_DIET_CHANGED only on mutations', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    cleanups.push(activate(harness.ctx))

    const yogurt = await harness.callRpc<InventoryItem>('diet.addInventoryItem', {
      label: 'Greek Yogurt',
      quantity: 500,
      unit: 'g',
      macros: { protein: 10, carbs: 4, fat: 0 }
    })
    harness.clearEmitted()

    const emptyDay = await harness.callRpc<RegimeDayView>('diet.getRegimeDay', {
      date: '2026-12-29'
    })
    expect(emptyDay.date).toBe('2026-12-29')
    expect(emptyDay.entries).toEqual([])
    expect(harness.emitted).toEqual([])

    const added = await harness.callRpc<RegimeEntryView>('diet.addRegimeEntry', {
      date: '2026-12-29',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: yogurt.id,
      quantity: 200,
      unit: 'g',
      notes: 'Morning snack'
    })
    expect(added.entry.status).toBe('planned')
    expect(added.entry.date).toBe('2026-12-29')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const loadedDay = await harness.callRpc<RegimeDayView>('diet.getRegimeDay', {
      date: '2026-12-29'
    })
    expect(loadedDay.entries).toHaveLength(1)
    expect(harness.emitted).toEqual([])

    const updated = await harness.callRpc<RegimeEntryView>('diet.updateRegimeEntry', {
      date: '2026-12-29',
      id: added.entry.id,
      newDate: '2026-12-30',
      mealSlot: 'other',
      notes: 'Moved snack'
    })
    expect(updated.entry.date).toBe('2026-12-30')
    expect(updated.entry.mealSlot).toBe('other')
    expect(updated.entry.notes).toBe('Moved snack')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const consumed = await harness.callRpc<RegimeEntryView>('diet.consumeRegimeEntry', {
      date: '2026-12-30',
      id: added.entry.id,
      consumedAt: '2026-12-30T10:30:00.000Z'
    })
    expect(consumed.entry.status).toBe('consumed')
    expect(consumed.entry.consumedAt).toBe('2026-12-30T10:30:00.000Z')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const undone = await harness.callRpc<RegimeEntryView>('diet.unconsumeRegimeEntry', {
      date: '2026-12-30',
      id: added.entry.id
    })
    expect(undone.entry.status).toBe('planned')
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const deleted = await harness.callRpc<{ deleted: true; id: string; date: string }>(
      'diet.deleteRegimeEntry',
      {
        date: '2026-12-30',
        id: added.entry.id
      }
    )
    expect(deleted).toEqual({ deleted: true, id: added.entry.id, date: '2026-12-30' })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    harness.clearEmitted()
    const afterDelete = await harness.callRpc<DietSnapshot>('diet.getSnapshot')
    expect(afterDelete.inventory[0].quantity).toBe(500)
    expect(afterDelete.regimeDates).toEqual([])
    expect(harness.emitted).toEqual([])
  })
})

describe('piframe-diet main RPC backend — global bridge & validation', () => {
  it('tracks setActiveContext, triggers notifyChanged, and cleans up on deactivate()', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    const deactivate = activate(harness.ctx)

    const ctx1 = await harness.callRpc<DietActiveContext>('diet.setActiveContext', {
      tab: 'cookbook',
      recipeId: 'rcp-1234abcd'
    })
    expect(ctx1).toEqual({ tab: 'cookbook', recipeId: 'rcp-1234abcd', batchId: null, regimeDate: null })
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext()).toEqual(ctx1)
    // setActiveContext must NOT emit EVENT_DIET_CHANGED
    expect(harness.emitted).toEqual([])

    const ctx2 = await harness.callRpc<DietActiveContext>('diet.setActiveContext', {
      tab: 'batches',
      recipeId: null,
      batchId: 'bat-deadbeef'
    })
    expect(ctx2).toEqual({ tab: 'batches', recipeId: null, batchId: 'bat-deadbeef', regimeDate: null })
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext()).toEqual(ctx2)
    expect(harness.emitted).toEqual([])

    const bridge = globalThis.__PIFRAME_DIET__!
    bridge.notifyChanged()
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    // Whitespace recipeId/batchId normalize to null
    const ctx3 = await harness.callRpc<DietActiveContext>('diet.setActiveContext', {
      tab: 'inventory',
      recipeId: '   ',
      batchId: '   '
    })
    expect(ctx3).toEqual({ tab: 'inventory', recipeId: null, batchId: null, regimeDate: null })

    // Regime tab and validated regimeDate
    const ctx4 = await harness.callRpc<DietActiveContext>('diet.setActiveContext', {
      tab: 'regime',
      regimeDate: '2026-12-30'
    })
    expect(ctx4).toEqual({
      tab: 'regime',
      recipeId: null,
      batchId: null,
      regimeDate: '2026-12-30'
    })
    expect(globalThis.__PIFRAME_DIET__?.getActiveContext()).toEqual(ctx4)

    const ctx5 = await harness.callRpc<DietActiveContext>('diet.setActiveContext', {
      tab: 'regime',
      regimeDate: '   '
    })
    expect(ctx5).toEqual({ tab: 'regime', recipeId: null, batchId: null, regimeDate: null })
    expect(harness.emitted).toEqual([{ event: EVENT_DIET_CHANGED, payload: undefined }])

    // Old deactivate() does not clobber a newer bridge instance
    const harness2 = createMockContext(vaultPath)
    const deactivate2 = activate(harness2.ctx)
    const bridge2 = globalThis.__PIFRAME_DIET__
    expect(bridge2).not.toBe(bridge)

    harness.clearEmitted()
    deactivate()
    expect(globalThis.__PIFRAME_DIET__).toBe(bridge2)
    expect(bridge.getActiveContext()).toEqual({ tab: 'inventory', recipeId: null, batchId: null, regimeDate: null })
    // notifyChanged after deactivate is a no-op
    bridge.notifyChanged()
    expect(harness.emitted).toEqual([])

    deactivate2()
    expect(globalThis.__PIFRAME_DIET__).toBeUndefined()
  })

  it('rejects invalid RPC parameters with clear DietValidationError without emitting events', async () => {
    const vaultPath = makeTempVault()
    const harness = createMockContext(vaultPath)
    cleanups.push(activate(harness.ctx))

    const spyEmit = vi.spyOn(harness.ctx, 'emit')

    await expect(harness.callRpc('diet.getBatchDetail', null)).rejects.toBeInstanceOf(
      DietValidationError
    )
    await expect(harness.callRpc('diet.getBatchDetail', { id: '   ' })).rejects.toBeInstanceOf(
      DietValidationError
    )
    await expect(harness.callRpc('diet.addInventoryItem', 'bad')).rejects.toBeInstanceOf(
      DietValidationError
    )
    await expect(harness.callRpc('diet.updateInventoryItem', { quantity: 10 })).rejects.toBeInstanceOf(
      DietValidationError
    )
    await expect(harness.callRpc('diet.deleteRecipe', { id: 123 })).rejects.toBeInstanceOf(
      DietValidationError
    )
    await expect(
      harness.callRpc('diet.calculateRecipeMacros', { ingredients: 'not-an-array' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.addRecipeImage', { recipeId: 'rcp-1', filename: '' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.readRecipeImage', { recipeId: 'rcp-1', imagePath: 42 })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.completeBatch', { id: 'bat-1', preparedAt: 123 })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.setActiveContext', { tab: 'invalid-tab' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.setActiveContext', { tab: 'cookbook', recipeId: 99 })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.setActiveContext', { tab: 'regime', regimeDate: '2026-02-31' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.setActiveContext', { tab: 'regime', regimeDate: 20261230 })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.getRegimeDay', { date: '2026-02-31' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.updateRegimeEntry', { date: '2026-12-29' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.consumeRegimeEntry', { date: '2026-12-29', id: 'reg-1', consumedAt: 42 })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.unconsumeRegimeEntry', { date: ' ', id: 'reg-1' })
    ).rejects.toBeInstanceOf(DietValidationError)
    await expect(
      harness.callRpc('diet.deleteRegimeEntry', { id: 'reg-1' })
    ).rejects.toBeInstanceOf(DietValidationError)

    expect(spyEmit).not.toHaveBeenCalled()
  })
})
