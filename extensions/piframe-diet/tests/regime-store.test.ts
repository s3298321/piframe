import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIET_REL_ROOT } from '../src/shared/types'
import {
  DietConflictError,
  DietInsufficientInventoryError,
  DietNotFoundError,
  DietStore,
  DietUnitMismatchError,
  DietValidationError
} from '../src/main/store'

let tmpDirs: string[] = []
let vaultDir: string
let store: DietStore

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function dietRoot(): string {
  return path.join(vaultDir, ...DIET_REL_ROOT.split('/'))
}

function regimeDir(): string {
  return path.join(dietRoot(), 'regime')
}

function regimeDayFile(date: string): string {
  return path.join(regimeDir(), `${date}.json`)
}

function inventoryFile(): string {
  return path.join(dietRoot(), 'inventory.json')
}

function addChickenAndRice() {
  const chicken = store.addInventoryItem({
    label: 'Chicken Breast',
    brand: 'Kirkland',
    quantity: 1000,
    unit: 'g',
    macros: { protein: 31, carbs: 0, fat: 3.6 },
    macroBasis: { amount: 100, unit: 'g' }
  })
  const turkey = store.addInventoryItem({
    label: 'Turkey Breast',
    quantity: 1000,
    unit: 'g',
    macros: { protein: 29, carbs: 0, fat: 2 },
    macroBasis: { amount: 100, unit: 'g' }
  })
  const rice = store.addInventoryItem({
    label: 'Rice',
    brand: 'Royal',
    quantity: 1000,
    unit: 'g',
    macros: { protein: 7, carbs: 80, fat: 0.7 },
    macroBasis: { amount: 100, unit: 'g' }
  })
  return { chicken, turkey, rice }
}

function createChickenBowlRecipe() {
  return store.createRecipe({
    title: 'Chicken Rice Bowl',
    ingredients: [
      {
        id: 'ing-protein',
        primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
        alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
      },
      {
        id: 'ing-rice',
        primary: { label: 'Rice', brand: 'Royal', quantity: 100, unit: 'g' }
      }
    ],
    macrosPerPortion: { protein: 69, carbs: 80, fat: 7.9 }
  })
}

beforeEach(() => {
  tmpDirs = []
  vaultDir = makeTempDir('piframe-diet-regime-vault-')
  store = new DietStore(vaultDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('DietStore — Regime lazy creation, date validation & cleanup', () => {
  it('does not create regime/ on read calls on an empty vault', () => {
    const snap = store.getSnapshot()
    expect(snap).toEqual({
      inventory: [],
      recipes: [],
      batches: [],
      batchPortionUsage: {},
      regimeDates: []
    })
    expect(store.listRegimeDates()).toEqual([])
    expect(store.getBatchPortionUsage()).toEqual({})
    expect(store.getRegimeDay('2026-12-29')).toEqual({
      date: '2026-12-29',
      entries: [],
      consumedTotals: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
      plannedTotals: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
      fullDayTotals: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
      slotTotals: {
        breakfast: {
          consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
          fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
        },
        lunch: {
          consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
          fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
        },
        dinner: {
          consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
          fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
        },
        other: {
          consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
          fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
        }
      }
    })
    expect(store.listRegimeRange('2026-12-01', '2026-12-31')).toEqual([])
    expect(fs.existsSync(regimeDir())).toBe(false)
    expect(fs.existsSync(path.join(vaultDir, '.pi'))).toBe(false)
  })

  it('rejects invalid calendar dates and path traversal attempts', () => {
    for (const badDate of ['2026-02-31', '2026-02-29', '2026-13-01', '2026-1-5', '../inventory', 'foo']) {
      expect(() => store.getRegimeDay(badDate)).toThrow(DietValidationError)
      expect(() => store.listRegimeRange(badDate, '2026-12-31')).toThrow(DietValidationError)
      expect(() => store.listRegimeRange('2026-01-01', badDate)).toThrow(DietValidationError)
    }
    expect(() => store.listRegimeRange('2026-12-31', '2026-12-01')).toThrow(DietValidationError)

    const { chicken } = addChickenAndRice()
    expect(() =>
      store.addRegimeEntry({
        date: '2026-02-31',
        mealSlot: 'lunch',
        source: 'inventory',
        inventoryItemId: chicken.id,
        quantity: 100,
        unit: 'g'
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.addRegimeEntry({
        date: '../inventory',
        mealSlot: 'lunch',
        source: 'inventory',
        inventoryItemId: chicken.id,
        quantity: 100,
        unit: 'g'
      })
    ).toThrow(DietValidationError)
    expect(fs.existsSync(regimeDir())).toBe(false)
  })

  it('rejects symlinked regime/day files escaping the vault', () => {
    const { chicken } = addChickenAndRice()
    const outsideDir = makeTempDir('piframe-diet-regime-outside-')
    const outsideFile = path.join(outsideDir, '2026-12-29.json')
    fs.writeFileSync(outsideFile, JSON.stringify({ version: 1, date: '2026-12-29', entries: [] }))
    fs.mkdirSync(regimeDir(), { recursive: true })
    fs.symlinkSync(outsideFile, regimeDayFile('2026-12-29'))

    expect(() => store.getRegimeDay('2026-12-29')).toThrow(DietValidationError)
    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: chicken.id,
        quantity: 50,
        unit: 'g'
      })
    ).toThrow(DietValidationError)
  })

  it('unlinks empty day files on cross-date move and last-entry delete', () => {
    const { chicken } = addChickenAndRice()
    const created = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'lunch',
      source: 'inventory',
      inventoryItemId: chicken.id,
      quantity: 150,
      unit: 'g'
    })
    expect(created.entry.id).toMatch(/^reg-[0-9a-f]{8}$/)
    expect(fs.existsSync(regimeDayFile('2026-12-29'))).toBe(true)
    expect(store.listRegimeDates()).toEqual(['2026-12-29'])

    const moved = store.updateRegimeEntry('2026-12-29', created.entry.id, {
      newDate: '2026-12-30',
      mealSlot: 'dinner',
      notes: 'Moved to tomorrow'
    })
    expect(moved.entry.date).toBe('2026-12-30')
    expect(moved.entry.mealSlot).toBe('dinner')
    expect(moved.entry.notes).toBe('Moved to tomorrow')
    expect(fs.existsSync(regimeDayFile('2026-12-29'))).toBe(false)
    expect(fs.existsSync(regimeDayFile('2026-12-30'))).toBe(true)
    expect(store.listRegimeDates()).toEqual(['2026-12-30'])

    const deleted = store.deleteRegimeEntry('2026-12-30', created.entry.id)
    expect(deleted).toEqual({ deleted: true, id: created.entry.id, date: '2026-12-30' })
    expect(fs.existsSync(regimeDayFile('2026-12-30'))).toBe(false)
    expect(store.listRegimeDates()).toEqual([])
  })
})

describe('DietStore — Regime From Batch lifecycle & over-allocated update rules', () => {
  it('plans ahead on in_progress batch, gates consume until done, tracks derived usage without mutating done batch, and handles shrinking/cancelling', () => {
    addChickenAndRice()
    const recipe = createChickenBowlRecipe()
    const batch = store.createBatch({
      title: 'Sunday Prep',
      dishes: [{ recipeId: recipe.id, portions: 3, multiplier: 1.1 }]
    })
    const dishId = batch.batch.dishes[0].dishId

    // Planning against in_progress batch succeeds up to remainingUnallocated (3).
    const planned1 = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'lunch',
      source: 'batch',
      batchId: batch.batch.id,
      dishId,
      portions: 2
    })
    expect(planned1.entry.status).toBe('planned')
    expect(planned1.canConsume).toBe(false)
    expect(planned1.blockers.some((b) => b.includes('in progress'))).toBe(true)
    expect(planned1.macros).toEqual({ protein: 151.8, carbs: 176, fat: 17.4 })

    // Cannot consume while batch is in_progress.
    expect(() => store.consumeRegimeEntry('2026-12-29', planned1.entry.id)).toThrow(
      DietValidationError
    )
    // consumeNow on in_progress batch throws without writing any day file.
    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-30',
        mealSlot: 'dinner',
        source: 'batch',
        batchId: batch.batch.id,
        dishId,
        portions: 1,
        consumeNow: true
      })
    ).toThrow(DietValidationError)
    expect(fs.existsSync(regimeDayFile('2026-12-30'))).toBe(false)

    // Cannot plan more than remainingUnallocated (1 left).
    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-30',
        mealSlot: 'dinner',
        source: 'batch',
        batchId: batch.batch.id,
        dishId,
        portions: 1.5
      })
    ).toThrow(DietValidationError)

    // Shrinking the in_progress batch below planned portions flags entry with canConsume: false,
    // allows moving date/slot/notes or REDUCING portions, and blocks INCREASING portions.
    store.updateBatch(batch.batch.id, {
      updateDishes: [{ dishId, portions: 1.5 }]
    })

    // Moving date/slot & editing notes works even while over-allocated.
    const movedOver = store.updateRegimeEntry('2026-12-29', planned1.entry.id, {
      newDate: '2026-12-30',
      mealSlot: 'dinner',
      notes: 'Rescheduled'
    })
    expect(movedOver.entry.date).toBe('2026-12-30')
    expect(movedOver.entry.notes).toBe('Rescheduled')

    // Increasing portions while over-allocated is blocked.
    expect(() =>
      store.updateRegimeEntry('2026-12-30', planned1.entry.id, { portions: 2.5 })
    ).toThrow(DietValidationError)

    // Reducing portions (still over 1.5 -> 1.6? No, let's reduce from 2 -> 1.8 then -> 1.5) is allowed.
    const reducedStillOver = store.updateRegimeEntry('2026-12-30', planned1.entry.id, {
      portions: 1.8
    })
    expect(reducedStillOver.entry.source).toBe('batch')
    if (reducedStillOver.entry.source === 'batch') {
      expect(reducedStillOver.entry.portions).toBe(1.8)
    }

    // Complete batch at 1.5 portions -> still exceeds remainingForConsumption (1.5) so blocked!
    const doneBatch = store.completeBatch(batch.batch.id)
    const batchFilePath = path.join(dietRoot(), 'batches', `sunday-prep--${batch.batch.id}.json`)
    const doneJsonBefore = fs.readFileSync(batchFilePath, 'utf8')
    const invJsonBefore = fs.readFileSync(inventoryFile(), 'utf8')

    const dayAfterDone = store.getRegimeDay('2026-12-30')
    expect(dayAfterDone.entries[0].canConsume).toBe(false)
    expect(dayAfterDone.entries[0].blockers[0]).toContain('1.5 left')
    expect(() => store.consumeRegimeEntry('2026-12-30', planned1.entry.id)).toThrow(
      DietValidationError
    )

    // Reduce to 1 portion -> unlocks consume with ZERO inventory deduction and immutable done batch file!
    const reducedOk = store.updateRegimeEntry('2026-12-30', planned1.entry.id, {
      portions: 1
    })
    expect(reducedOk.canConsume).toBe(true)

    const consumed = store.consumeRegimeEntry('2026-12-30', planned1.entry.id, {
      consumedAt: '2026-12-30T19:00:00.000Z'
    })
    expect(consumed.entry.status).toBe('consumed')
    expect(consumed.entry.consumedAt).toBe('2026-12-30T19:00:00.000Z')
    expect(consumed.entry.consumedSnapshot?.batchTitle).toBe('Sunday Prep')
    expect(consumed.entry.consumedSnapshot?.multiplier).toBe(1.1)
    expect(consumed.entry.consumedSnapshot?.deductions).toEqual([])
    expect(fs.readFileSync(inventoryFile(), 'utf8')).toBe(invJsonBefore)
    expect(fs.readFileSync(batchFilePath, 'utf8')).toBe(doneJsonBefore)

    // Derived usage reflects 1 consumed / 0.5 remaining.
    const snapAfterConsume = store.getSnapshot()
    const usageKey = `${doneBatch.batch.id}::${dishId}`
    expect(snapAfterConsume.batchPortionUsage[usageKey].consumedPortions).toBe(1)
    expect(snapAfterConsume.batchPortionUsage[usageKey].remainingForConsumption).toBe(0.5)
    expect(snapAfterConsume.batchPortionUsage[usageKey].remainingUnallocated).toBe(0.5)

    // Planning more than 0.5 remaining is blocked.
    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-31',
        mealSlot: 'lunch',
        source: 'batch',
        batchId: doneBatch.batch.id,
        dishId,
        portions: 1
      })
    ).toThrow(DietValidationError)

    // Undo frees batch portion back to remainingForConsumption (1.5).
    const undone = store.unconsumeRegimeEntry('2026-12-30', planned1.entry.id)
    expect(undone.entry.status).toBe('planned')
    expect(undone.entry.consumedAt).toBeNull()
    expect(undone.entry.consumedSnapshot).toBeUndefined()
    expect(undone.canConsume).toBe(true)

    const usageAfterUndo = store.getBatchPortionUsage()[usageKey]
    expect(usageAfterUndo.consumedPortions).toBe(0)
    expect(usageAfterUndo.plannedPortions).toBe(1)
    expect(usageAfterUndo.remainingForConsumption).toBe(1.5)
    expect(usageAfterUndo.remainingUnallocated).toBe(0.5)
    expect(fs.readFileSync(batchFilePath, 'utf8')).toBe(doneJsonBefore)

    // Cancelling another in_progress batch flags its planned entry as unconsumable,
    // blocks creating new entries from it, and allows moving/editing notes/deleting.
    const batch2 = store.createBatch({
      title: 'Backup Prep',
      dishes: [{ recipeId: recipe.id, portions: 1 }]
    })
    const dish2 = batch2.batch.dishes[0].dishId
    const plannedFromCancelled = store.addRegimeEntry({
      date: '2026-12-31',
      mealSlot: 'lunch',
      source: 'batch',
      batchId: batch2.batch.id,
      dishId: dish2,
      portions: 1
    })
    store.cancelBatch(batch2.batch.id)

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-31',
        mealSlot: 'dinner',
        source: 'batch',
        batchId: batch2.batch.id,
        dishId: dish2,
        portions: 1
      })
    ).toThrow(DietValidationError)

    const cancelledDay = store.getRegimeDay('2026-12-31')
    expect(cancelledDay.entries[0].canConsume).toBe(false)
    expect(cancelledDay.entries[0].blockers[0]).toContain('cancelled')
    expect(() => store.consumeRegimeEntry('2026-12-31', plannedFromCancelled.entry.id)).toThrow(
      DietValidationError
    )
    const editedNotes = store.updateRegimeEntry('2026-12-31', plannedFromCancelled.entry.id, {
      notes: 'Cancelled plan'
    })
    expect(editedNotes.entry.notes).toBe('Cancelled plan')
    expect(editedNotes.canConsume).toBe(false)
  })
})

describe('DietStore — Regime From Cookbook & From Inventory strict gate & lossless Undo', () => {
  it('enforces strict inventory gate for cookbook (with multiplier & alternatives), writes inventory.json first, and freezes snapshot', () => {
    const { chicken, turkey, rice } = addChickenAndRice()
    // Make chicken short for 1 x 1.1 (needs 220g) while turkey covers 220g -> smart choice picks alternative.
    store.updateInventoryItem(chicken.id, { quantity: 100 })
    const recipe = createChickenBowlRecipe()

    const logged = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'lunch',
      source: 'cookbook',
      recipeId: recipe.id,
      portions: 1,
      multiplier: 1.1
    })
    expect(logged.entry.source).toBe('cookbook')
    if (logged.entry.source === 'cookbook') {
      expect(logged.entry.multiplier).toBe(1.1)
      expect(logged.entry.ingredientChoices['ing-protein']).toBe('alternative')
    }
    expect(logged.canConsume).toBe(true)
    expect(logged.macros).toEqual({ protein: 75.9, carbs: 88, fat: 8.7 })

    // Verify renameSync writes inventory.json BEFORE regime/2026-12-29.json on consume.
    const renameOrder: string[] = []
    const realRename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
      renameOrder.push(path.basename(String(newPath)))
      return realRename(oldPath, newPath)
    })

    const consumed = store.consumeRegimeEntry('2026-12-29', logged.entry.id, {
      consumedAt: '2026-12-29T12:30:00.000Z'
    })
    expect(renameOrder).toEqual(['inventory.json', '2026-12-29.json'])
    expect(consumed.entry.status).toBe('consumed')
    expect(consumed.entry.consumedSnapshot?.multiplier).toBe(1.1)
    expect(consumed.entry.consumedSnapshot?.deductions).toHaveLength(2)

    const invAfter = store.listInventory()
    expect(invAfter.find((i) => i.id === turkey.id)?.quantity).toBe(780)
    expect(invAfter.find((i) => i.id === rice.id)?.quantity).toBe(890)
    expect(invAfter.find((i) => i.id === chicken.id)?.quantity).toBe(100)

    // Consumed entry is read-only for edit and delete.
    expect(() =>
      store.updateRegimeEntry('2026-12-29', logged.entry.id, { notes: 'tamper' })
    ).toThrow(DietValidationError)
    expect(() => store.deleteRegimeEntry('2026-12-29', logged.entry.id)).toThrow(
      DietValidationError
    )

    // consumeNow fails with DietInsufficientInventoryError and zero disk writes when short.
    store.updateInventoryItem(rice.id, { quantity: 50 })
    const invBeforeFail = fs.readFileSync(inventoryFile(), 'utf8')
    const dayBeforeFail = fs.readFileSync(regimeDayFile('2026-12-29'), 'utf8')
    let cookbookErr: unknown
    try {
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'dinner',
        source: 'cookbook',
        recipeId: recipe.id,
        portions: 1,
        multiplier: 1.1,
        consumeNow: true
      })
    } catch (err) {
      cookbookErr = err
    }
    expect(cookbookErr).toBeInstanceOf(DietInsufficientInventoryError)
    expect((cookbookErr as Error).message).toMatch(
      /^Cannot consume regime entry due to insufficient inventory/
    )
    expect((cookbookErr as Error).message).not.toContain('Cannot complete batch')
    expect(fs.readFileSync(inventoryFile(), 'utf8')).toBe(invBeforeFail)
    expect(fs.readFileSync(regimeDayFile('2026-12-29'), 'utf8')).toBe(dayBeforeFail)

    // Undo restores deducted stock and writes inventory.json BEFORE regime/2026-12-29.json.
    renameOrder.length = 0
    const undone = store.unconsumeRegimeEntry('2026-12-29', logged.entry.id)
    expect(renameOrder).toEqual(['inventory.json', '2026-12-29.json'])
    expect(undone.entry.status).toBe('planned')
    expect(store.listInventory().find((i) => i.id === turkey.id)?.quantity).toBe(1000)
    expect(store.listInventory().find((i) => i.id === rice.id)?.quantity).toBe(160)

    // Deleting the recipe does not break frozen consumed entries, and blocks planned ones cleanly.
    const frozenAgain = store.consumeRegimeEntry('2026-12-29', logged.entry.id)
    expect(frozenAgain.entry.status).toBe('consumed')
    const plannedDel = store.addRegimeEntry({
      date: '2026-12-30',
      mealSlot: 'lunch',
      source: 'cookbook',
      recipeId: recipe.id,
      portions: 1
    })
    expect(store.deleteRecipe(recipe.id)).toEqual({ deleted: true, id: recipe.id })
    expect(store.getRegimeDay('2026-12-29').entries[0].title).toBe('Chicken Rice Bowl')
    const dayWithDeletedRecipe = store.getRegimeDay('2026-12-30')
    expect(dayWithDeletedRecipe.entries[0].canConsume).toBe(false)
    expect(dayWithDeletedRecipe.entries[0].blockers[0]).toContain('deleted')
    expect(() => store.consumeRegimeEntry('2026-12-30', plannedDel.entry.id)).toThrow(
      DietValidationError
    )
  })

  it('losslessly restores inventory on Undo: existing compatible item, deleted item reusing original ID (healing planned entry), and incompatible ID minting fresh inv- ID', () => {
    const yogurt = store.addInventoryItem({
      label: 'Greek Yogurt',
      brand: 'Fage',
      quantity: 500,
      unit: 'g',
      macros: { protein: 10, carbs: 4, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    })

    // Case 1: Consume with consumeNow + unit conversion (0.2 kg -> 200 g).
    const e1 = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: yogurt.id,
      quantity: 0.2,
      unit: 'kg',
      consumeNow: true
    })
    expect(e1.entry.status).toBe('consumed')
    expect(store.listInventory().find((i) => i.id === yogurt.id)?.quantity).toBe(300)

    // Another planned entry points at yogurt.id.
    const plannedOther = store.addRegimeEntry({
      date: '2026-12-30',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: yogurt.id,
      quantity: 150,
      unit: 'g'
    })
    expect(plannedOther.canConsume).toBe(true)

    // Case 2: Delete yogurt -> plannedOther becomes unconsumable. Undo e1 recreates yogurt REUSING yogurt.id and heals plannedOther!
    store.deleteInventoryItem(yogurt.id)
    expect(store.getRegimeDay('2026-12-30').entries[0].canConsume).toBe(false)

    const undone1 = store.unconsumeRegimeEntry('2026-12-29', e1.entry.id)
    expect(undone1.entry.status).toBe('planned')
    const restored = store.listInventory().find((i) => i.id === yogurt.id)
    expect(restored).toBeDefined()
    expect(restored?.label).toBe('Greek Yogurt')
    expect(restored?.brand).toBe('Fage')
    expect(restored?.quantity).toBe(200)
    expect(restored?.unit).toBe('g')
    expect(restored?.macros).toEqual({ protein: 10, carbs: 4, fat: 0 })
    expect(restored?.macroBasis).toEqual({ amount: 100, unit: 'g' })
    expect(store.getRegimeDay('2026-12-30').entries[0].canConsume).toBe(true)

    // Case 3: Re-consume e1, then mutate yogurt.id's unit family incompatibly (g -> pcs).
    // Undo e1 must NOT corrupt the pcs item and must mint a fresh inv-... ID.
    store.consumeRegimeEntry('2026-12-29', e1.entry.id)
    store.updateInventoryItem(yogurt.id, { unit: 'pcs', quantity: 2 })
    store.unconsumeRegimeEntry('2026-12-29', e1.entry.id)

    const itemsAfterMismatchUndo = store.listInventory()
    expect(itemsAfterMismatchUndo).toHaveLength(2)
    const pcsItem = itemsAfterMismatchUndo.find((i) => i.id === yogurt.id)
    const mintedItem = itemsAfterMismatchUndo.find((i) => i.id !== yogurt.id)
    expect(pcsItem?.unit).toBe('pcs')
    expect(pcsItem?.quantity).toBe(2)
    expect(mintedItem?.id).toMatch(/^inv-[0-9a-f]{8}$/)
    expect(mintedItem?.unit).toBe('g')
    expect(mintedItem?.quantity).toBe(200)
    expect(mintedItem?.macros).toEqual({ protein: 10, carbs: 4, fat: 0 })

    // Case 4: Delete original ID and add a replacement pack with matching (label, brand) and compatible unit (kg).
    // Undo restores into the replacement pack with unit conversion rather than recreating a duplicate.
    const e2 = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'other',
      source: 'inventory',
      inventoryItemId: mintedItem!.id,
      quantity: 200,
      unit: 'g',
      consumeNow: true
    })
    store.deleteInventoryItem(mintedItem!.id)
    const replacement = store.addInventoryItem({
      label: 'greek yogurt',
      brand: 'fage',
      quantity: 0.5,
      unit: 'kg',
      macros: { protein: 10, carbs: 4, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    store.unconsumeRegimeEntry('2026-12-29', e2.entry.id)
    const afterBrandMatchUndo = store.listInventory()
    expect(afterBrandMatchUndo).toHaveLength(2)
    expect(afterBrandMatchUndo.find((i) => i.id === replacement.id)?.quantity).toBe(0.7)
    expect(afterBrandMatchUndo.find((i) => i.id === mintedItem!.id)).toBeUndefined()
  })

  it('rejects incompatible unit on addRegimeEntry(inventory) and supports listRegimeRange filtering', () => {
    const eggs = store.addInventoryItem({
      label: 'Eggs',
      quantity: 6,
      unit: 'pcs',
      macros: { protein: 6, carbs: 0.5, fat: 5 },
      macroBasis: { amount: 1, unit: 'pcs' }
    })

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: eggs.id,
        quantity: 100,
        unit: 'g'
      })
    ).toThrow(DietUnitMismatchError)

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: 'inv-missing',
        quantity: 1,
        unit: 'pcs'
      })
    ).toThrow(DietNotFoundError)

    store.addRegimeEntry({
      date: '2026-12-28',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: eggs.id,
      quantity: 2,
      unit: 'pcs',
      consumeNow: true
    })
    store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: eggs.id,
      quantity: 2,
      unit: 'pcs'
    })

    expect(store.listRegimeRange('2026-12-28', '2026-12-30').map((d) => d.date)).toEqual([
      '2026-12-28',
      '2026-12-29'
    ])
    expect(store.listRegimeRange('2026-12-28', '2026-12-30', 'consumed').map((d) => d.date)).toEqual([
      '2026-12-28'
    ])
    expect(store.listRegimeRange('2026-12-28', '2026-12-30', 'planned').map((d) => d.date)).toEqual([
      '2026-12-29'
    ])

    // Over-sized inventory entry throws DietInsufficientInventoryError with zero writes on consumeNow.
    const dayBefore = fs.readFileSync(regimeDayFile('2026-12-29'), 'utf8')
    let invErr: unknown
    try {
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'dinner',
        source: 'inventory',
        inventoryItemId: eggs.id,
        quantity: 10,
        unit: 'pcs',
        consumeNow: true
      })
    } catch (err) {
      invErr = err
    }
    expect(invErr).toBeInstanceOf(DietInsufficientInventoryError)
    expect((invErr as Error).message).toMatch(
      /^Cannot consume regime entry due to insufficient inventory/
    )
    expect((invErr as Error).message).not.toContain('Cannot complete batch')
    expect(fs.readFileSync(regimeDayFile('2026-12-29'), 'utf8')).toBe(dayBefore)

    // Consuming a batch entry after deleting its recipe leaves frozen batch snapshot untouched.
    expect(store.deleteInventoryItem(eggs.id)).toEqual({ deleted: true, id: eggs.id })
    expect(store.getRegimeDay('2026-12-28').entries[0].entry.status).toBe('consumed')
    expect(store.getRegimeDay('2026-12-29').entries[0].canConsume).toBe(false)
    expect(() =>
      store.updateRegimeEntry('2026-12-28', store.getRegimeDay('2026-12-28').entries[0].entry.id, {
        mealSlot: 'lunch'
      })
    ).toThrow(DietValidationError)

    // Confirm DietConflictError still protects done batches (sanity import check)
    expect(DietConflictError).toBeDefined()
  })

  it('rejects tiny positive portions, multipliers, and quantities that round to 0 so files are never bricked', () => {
    const { chicken } = addChickenAndRice()
    const recipe = createChickenBowlRecipe()
    const batch = store.createBatch({
      title: 'Tiny Guard Prep',
      dishes: [{ recipeId: recipe.id, portions: 2 }]
    })
    const dishId = batch.batch.dishes[0].dishId

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'lunch',
        source: 'batch',
        batchId: batch.batch.id,
        dishId,
        portions: 0.0004
      })
    ).toThrow(DietValidationError)

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'lunch',
        source: 'cookbook',
        recipeId: recipe.id,
        portions: 0.0004
      })
    ).toThrow(DietValidationError)

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'lunch',
        source: 'cookbook',
        recipeId: recipe.id,
        portions: 1,
        multiplier: 0.0004
      })
    ).toThrow(DietValidationError)

    expect(() =>
      store.addRegimeEntry({
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: chicken.id,
        quantity: 0.0004,
        unit: 'g'
      })
    ).toThrow(DietValidationError)

    // Verify updateRegimeEntry rejects 0.0004 for all three sources as well.
    const batchEntry = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'lunch',
      source: 'batch',
      batchId: batch.batch.id,
      dishId,
      portions: 1
    })
    const cookbookEntry = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'dinner',
      source: 'cookbook',
      recipeId: recipe.id,
      portions: 1,
      multiplier: 1
    })
    const invEntry = store.addRegimeEntry({
      date: '2026-12-29',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: chicken.id,
      quantity: 100,
      unit: 'g'
    })

    expect(() =>
      store.updateRegimeEntry('2026-12-29', batchEntry.entry.id, { portions: 0.0004 })
    ).toThrow(DietValidationError)
    expect(() =>
      store.updateRegimeEntry('2026-12-29', cookbookEntry.entry.id, { portions: 0.0004 })
    ).toThrow(DietValidationError)
    expect(() =>
      store.updateRegimeEntry('2026-12-29', cookbookEntry.entry.id, { multiplier: 0.0004 })
    ).toThrow(DietValidationError)
    expect(() =>
      store.updateRegimeEntry('2026-12-29', invEntry.entry.id, { quantity: 0.0004 })
    ).toThrow(DietValidationError)

    // Day file remains readable and valid.
    expect(store.getRegimeDay('2026-12-29').entries).toHaveLength(3)
  })

  it('rejects malformed regime entry disk schemas (mismatched date, invalid consumedSnapshot.deductions, invalid ingredientChoices)', () => {
    const validDeduction = {
      inventoryItemId: 'inv-1234abcd',
      label: 'Greek Yogurt',
      brand: 'Fage',
      deductedQuantity: 100,
      unit: 'g',
      remainingQuantity: 200,
      macros: { protein: 10, carbs: 4, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    }

    const writeDay = (entry: Record<string, unknown>) => {
      fs.mkdirSync(regimeDir(), { recursive: true })
      fs.writeFileSync(
        regimeDayFile('2026-12-29'),
        JSON.stringify({ version: 1, date: '2026-12-29', entries: [entry] })
      )
    }

    const baseConsumedEntry = (deductions: unknown) => ({
      id: 'reg-1234abcd',
      date: '2026-12-29',
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: 'inv-1234abcd',
      quantity: 100,
      unit: 'g',
      status: 'consumed',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      consumedAt: '2026-12-29T08:00:00.000Z',
      consumedSnapshot: {
        title: 'Greek Yogurt',
        macros: { protein: 10, carbs: 4, fat: 0 },
        kcal: 56,
        deductions
      }
    })

    // Mismatched entry.date relative to day filename
    writeDay({
      ...baseConsumedEntry([validDeduction]),
      date: '2026-12-30'
    })
    expect(() => store.getRegimeDay('2026-12-29')).toThrow(DietValidationError)

    // Non-array deductions and malformed deduction entries
    const badDeductionsList: unknown[] = [
      'not-an-array',
      ['not-an-object'],
      [{ ...validDeduction, inventoryItemId: '../escape' }],
      [{ ...validDeduction, label: '   ' }],
      [{ ...validDeduction, brand: 42 }],
      [{ ...validDeduction, deductedQuantity: 0 }],
      [{ ...validDeduction, deductedQuantity: -1 }],
      [{ ...validDeduction, remainingQuantity: -5 }],
      [{ ...validDeduction, unit: '' }],
      [{ ...validDeduction, macros: null }],
      [{ ...validDeduction, macroBasis: { amount: 0, unit: 'g' } }]
    ]
    for (const badDeductions of badDeductionsList) {
      writeDay(baseConsumedEntry(badDeductions))
      expect(() => store.getRegimeDay('2026-12-29')).toThrow(DietValidationError)
    }

    // Invalid ingredientChoices shape and value on cookbook entry
    for (const badChoices of ['bad', ['primary'], { 'ing-1': 'substitute' }]) {
      writeDay({
        id: 'reg-5678ef01',
        date: '2026-12-29',
        mealSlot: 'lunch',
        source: 'cookbook',
        recipeId: 'rcp-1234abcd',
        portions: 1,
        multiplier: 1,
        ingredientChoices: badChoices,
        status: 'planned',
        createdAt: '2026-12-29T08:00:00.000Z',
        updatedAt: '2026-12-29T08:00:00.000Z',
        consumedAt: null
      })
      expect(() => store.getRegimeDay('2026-12-29')).toThrow(DietValidationError)
    }
  })
})
