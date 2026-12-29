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

    // 1 in_progress batch with both available and missing requirements
    const activeBatches = snapshot.batches.filter((b) => b.batch.status === 'in_progress')
    expect(activeBatches).toHaveLength(1)
    const active = activeBatches[0]
    expect(active.batch.id).toBe('bat-active01')
    expect(active.requirements).not.toBeNull()
    expect(active.requirements!.canComplete).toBe(false)
    expect(active.requirements!.requirements.some((req) => req.status === 'available')).toBe(true)
    expect(
      active.requirements!.requirements.some(
        (req) => req.status === 'missing' || req.status === 'partial'
      )
    ).toBe(true)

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
  })
})
