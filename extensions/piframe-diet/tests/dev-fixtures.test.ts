import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DietStore } from '../src/main/store'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE_VAULT = path.resolve(__dirname, '../dev-fixtures/vault')

describe('dev-fixtures vault', () => {
  it('loads cleanly through DietStore with realistic inventory, recipes, image, active batch, and done batch', () => {
    const store = new DietStore(FIXTURE_VAULT)
    const snapshot = store.getSnapshot()

    // Inventory includes both in-stock and 0-stock items
    expect(snapshot.inventory.length).toBeGreaterThanOrEqual(6)
    expect(snapshot.inventory.some((item) => item.quantity > 0)).toBe(true)
    expect(snapshot.inventory.some((item) => item.quantity === 0)).toBe(true)

    // Exactly 2 recipes, one with alternative + genuine PNG image
    expect(snapshot.recipes).toHaveLength(2)
    const chicken = snapshot.recipes.find((r) => r.id === 'rcp-chicken01')
    const oats = snapshot.recipes.find((r) => r.id === 'rcp-oats01')
    expect(chicken).toBeDefined()
    expect(oats).toBeDefined()
    expect(chicken!.ingredients.some((ing) => ing.alternative !== undefined)).toBe(true)
    expect(chicken!.images).toContain('images/plated.png')

    const img = store.readRecipeImage('rcp-chicken01', 'images/plated.png')
    expect(img.mimeType).toBe('image/png')
    expect(img.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    const pngBytes = Buffer.from(img.dataUrl.slice('data:image/png;base64,'.length), 'base64')
    expect(pngBytes.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    )

    // 1 in_progress batch with both available and missing requirements and a dish multiplier
    const activeBatches = snapshot.batches.filter((b) => b.batch.status === 'in_progress')
    expect(activeBatches).toHaveLength(1)
    const active = activeBatches[0]
    expect(active.batch.id).toBe('bat-active01')
    const scaledDish = active.batch.dishes.find((d) => d.dishId === 'dsh-active-1')
    expect(scaledDish?.multiplier).toBe(1.1)
    expect(active.requirements).not.toBeNull()
    expect(active.requirements!.canComplete).toBe(false)
    expect(active.requirements!.requirements.some((req) => req.status === 'available')).toBe(true)
    expect(
      active.requirements!.requirements.some(
        (req) => req.status === 'missing' || req.status === 'partial'
      )
    ).toBe(true)

    const chickenReq = active.requirements!.requirements.find((r) => r.label === 'Chicken Breast')
    const riceReq = active.requirements!.requirements.find((r) => r.label === 'Jasmine Rice')
    const lemonReq = active.requirements!.requirements.find((r) => r.label === 'Lemon')
    const oilReq = active.requirements!.requirements.find((r) => r.label === 'Olive Oil')
    expect(chickenReq?.requiredQuantity).toBe(440)
    expect(riceReq?.requiredQuantity).toBe(220)
    expect(lemonReq?.requiredQuantity).toBe(1.1)
    expect(oilReq?.requiredQuantity).toBe(22)

    // 1 done batch with valid frozen completedSnapshot
    const doneBatches = snapshot.batches.filter((b) => b.batch.status === 'done')
    expect(doneBatches).toHaveLength(1)
    const done = doneBatches[0]
    expect(done.batch.id).toBe('bat-done01')
    expect(done.batch.preparedAt).toBeTruthy()
    expect(done.requirements).toBeNull()
    expect(done.batch.completedSnapshot).toBeDefined()
    expect(done.batch.completedSnapshot!.dishes.length).toBeGreaterThan(0)
    expect(done.batch.completedSnapshot!.deductions.length).toBeGreaterThan(0)
    expect(done.batch.completedSnapshot!.totalPortions).toBeGreaterThan(0)

    // Regime day fixture (2026-12-29): 1 consumed batch, 1 planned cookbook (1.1x), 1 consumed snack
    expect(snapshot.regimeDates).toContain('2026-12-29')
    expect(snapshot.batchPortionUsage['bat-done01::dsh-done-1']).toBeDefined()
    expect(snapshot.batchPortionUsage['bat-done01::dsh-done-1'].consumedPortions).toBe(1)
    expect(snapshot.batchPortionUsage['bat-done01::dsh-done-1'].remainingForConsumption).toBe(1)

    const regimeDay = store.getRegimeDay('2026-12-29')
    expect(regimeDay.date).toBe('2026-12-29')
    expect(regimeDay.entries).toHaveLength(3)

    const batchEntry = regimeDay.entries.find((e) => e.entry.source === 'batch')
    const cookbookEntry = regimeDay.entries.find((e) => e.entry.source === 'cookbook')
    const inventoryEntry = regimeDay.entries.find((e) => e.entry.source === 'inventory')

    expect(batchEntry?.entry.status).toBe('consumed')
    expect(batchEntry?.entry.source === 'batch' && batchEntry.entry.batchId).toBe('bat-done01')
    expect(batchEntry?.macros).toEqual({ protein: 25.3, carbs: 54.7, fat: 5.1 })
    expect(batchEntry?.kcal).toBe(366)

    expect(cookbookEntry?.entry.status).toBe('planned')
    expect(cookbookEntry?.entry.source === 'cookbook' && cookbookEntry.entry.multiplier).toBe(1.1)
    expect(cookbookEntry?.macros).toEqual({ protein: 76.2, carbs: 89.7, fat: 18.8 })
    expect(cookbookEntry?.kcal).toBe(833)
    expect(cookbookEntry?.canConsume).toBe(false)

    expect(inventoryEntry?.entry.status).toBe('consumed')
    expect(inventoryEntry?.macros).toEqual({ protein: 15, carbs: 5.4, fat: 0.6 })
    expect(inventoryEntry?.kcal).toBe(87)

    // Consumed, planned, and full-day totals are mathematically consistent
    expect(regimeDay.consumedTotals).toEqual({
      macros: { protein: 40.3, carbs: 60.1, fat: 5.7 },
      kcal: 453,
      entryCount: 2
    })
    expect(regimeDay.plannedTotals).toEqual({
      macros: { protein: 76.2, carbs: 89.7, fat: 18.8 },
      kcal: 833,
      entryCount: 1
    })
    expect(regimeDay.fullDayTotals).toEqual({
      macros: { protein: 116.5, carbs: 149.8, fat: 24.5 },
      kcal: 1286,
      entryCount: 3
    })
  })
})
