import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DIET_REL_ROOT, MAX_RECIPE_IMAGE_BYTES } from '../src/shared/types'
import {
  DietAmbiguousInventoryError,
  DietConflictError,
  DietInsufficientInventoryError,
  DietNotFoundError,
  DietStore,
  DietUnitMismatchError,
  DietValidationError
} from '../src/main/store'

// Minimal 1x1 PNG bytes
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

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

function addChicken(overrides?: {
  brand?: string
  quantity?: number
  unit?: string
  protein?: number
  carbs?: number
  fat?: number
}) {
  return store.addInventoryItem({
    label: 'Chicken Breast',
    brand: overrides?.brand,
    quantity: overrides?.quantity ?? 500,
    unit: overrides?.unit ?? 'g',
    macros: {
      protein: overrides?.protein ?? 31,
      carbs: overrides?.carbs ?? 0,
      fat: overrides?.fat ?? 3.6
    },
    macroBasis: { amount: 100, unit: 'g' }
  })
}

beforeEach(() => {
  tmpDirs = []
  vaultDir = makeTempDir('piframe-diet-vault-')
  store = new DietStore(vaultDir)
})

afterEach(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('DietStore — lazy storage', () => {
  it('does not create .pi/ on instantiation or read calls on an empty vault', () => {
    const snap = store.getSnapshot()
    expect(snap).toEqual({
      inventory: [],
      recipes: [],
      batches: [],
      batchPortionUsage: {},
      regimeDates: []
    })
    expect(store.listInventory()).toEqual([])
    expect(store.listRecipes()).toEqual([])
    expect(store.listBatches()).toEqual([])
    expect(store.getRecipe('rcp-00000001')).toBeNull()
    expect(store.getBatch('bat-00000001')).toBeNull()
    expect(fs.existsSync(path.join(vaultDir, '.pi'))).toBe(false)
  })
})

describe('DietStore — inventory CRUD & zero-stock retention', () => {
  it('supports add, filter, update, zero-stock retention, and delete', () => {
    const item = store.addInventoryItem({
      label: '  Chicken   Breast  ',
      brand: '  Kirkland  ',
      quantity: 1.5,
      unit: 'kilograms',
      macros: { protein: 31, carbs: 0, fat: 3.6 },
      notes: '  Fresh pack  '
    })

    expect(item.id).toMatch(/^inv-[0-9a-f]{8}$/)
    expect(item.label).toBe('Chicken Breast')
    expect(item.brand).toBe('Kirkland')
    expect(item.quantity).toBe(1.5)
    expect(item.unit).toBe('kg')
    expect(item.macroBasis).toEqual({ amount: 100, unit: 'g' })
    expect(item.notes).toBe('Fresh pack')
    expect(fs.existsSync(path.join(dietRoot(), 'inventory.json'))).toBe(true)

    const zeroed = store.updateInventoryItem(item.id, {
      quantity: 0,
      expectedUpdatedAt: item.updatedAt,
      notes: null
    })
    expect(zeroed.quantity).toBe(0)
    expect(zeroed.notes).toBeUndefined()

    // Zero-stock item persists on disk and stays visible unless inStockOnly is true.
    const reloaded = new DietStore(vaultDir)
    expect(reloaded.listInventory()).toHaveLength(1)
    expect(reloaded.listInventory()[0].quantity).toBe(0)
    expect(reloaded.listInventory({ inStockOnly: true })).toHaveLength(0)
    expect(reloaded.listInventory({ query: 'kirk' })).toHaveLength(1)
    expect(reloaded.listInventory({ label: 'chicken breast' })).toHaveLength(1)

    // Optimistic concurrency conflict check.
    expect(() =>
      store.updateInventoryItem(item.id, { quantity: 2, expectedUpdatedAt: item.updatedAt })
    ).toThrow(DietConflictError)

    expect(store.deleteInventoryItem(item.id)).toEqual({ deleted: true, id: item.id })
    expect(store.listInventory()).toEqual([])
    expect(() => store.deleteInventoryItem(item.id)).toThrow(DietNotFoundError)
  })
})

describe('DietStore — restockInventoryItem matching rules', () => {
  it('restocks by explicit id with unit conversion and rejects incompatible units', () => {
    const item = addChicken({ quantity: 500, unit: 'g' })
    const res = store.restockInventoryItem({ id: item.id, quantity: 1.25, unit: 'kg' })
    expect(res.created).toBe(false)
    expect(res.item.id).toBe(item.id)
    expect(res.item.quantity).toBe(1750)
    expect(res.item.unit).toBe('g')
    expect(res.addedQuantity).toBe(1.25)
    expect(res.addedUnit).toBe('kg')

    expect(() => store.restockInventoryItem({ id: item.id, quantity: 2, unit: 'pcs' })).toThrow(
      DietUnitMismatchError
    )
    expect(store.listInventory()[0].quantity).toBe(1750)
  })

  it('matches sole compatible branded item when id and brand are omitted', () => {
    const branded = addChicken({ brand: 'Kirkland', quantity: 300, unit: 'g' })
    const res = store.restockInventoryItem({
      label: 'chicken breast',
      quantity: 200,
      unit: 'g'
    })
    expect(res.created).toBe(false)
    expect(res.item.id).toBe(branded.id)
    expect(res.item.quantity).toBe(500)
  })

  it('prefers unbranded item when multiple brands exist, else throws DietAmbiguousInventoryError', () => {
    const brandA = addChicken({ brand: 'Kirkland', quantity: 300, unit: 'g' })
    const brandB = addChicken({ brand: 'Trader Joe', quantity: 400, unit: 'g' })

    let err: unknown
    try {
      store.restockInventoryItem({ label: 'Chicken Breast', quantity: 250, unit: 'g' })
    } catch (caught) {
      err = caught
    }
    expect(err).toBeInstanceOf(DietAmbiguousInventoryError)
    const ambErr = err as DietAmbiguousInventoryError
    expect(ambErr.candidates.map((c) => c.id).sort()).toEqual([brandA.id, brandB.id].sort())

    // Adding an unbranded item makes omitted-brand restock target it.
    const generic = addChicken({ brand: '', quantity: 100, unit: 'g' })
    const res = store.restockInventoryItem({ label: 'Chicken Breast', quantity: 250, unit: 'g' })
    expect(res.item.id).toBe(generic.id)
    expect(res.item.quantity).toBe(350)
  })

  it('tops up the most recently updated pack when multiple identical (label, brand) packs exist', () => {
    const pack1 = addChicken({ brand: 'Kirkland', quantity: 200, unit: 'g' })
    const pack2 = addChicken({ brand: 'Kirkland', quantity: 300, unit: 'g' })

    // Force distinct updatedAt timestamps directly on disk to avoid clock ties.
    const invPath = path.join(dietRoot(), 'inventory.json')
    const raw = JSON.parse(fs.readFileSync(invPath, 'utf8'))
    raw.items = raw.items.map((it: { id: string; updatedAt: string }) =>
      it.id === pack1.id
        ? { ...it, updatedAt: '2026-01-02T00:00:00.000Z' }
        : { ...it, updatedAt: '2026-01-01T00:00:00.000Z' }
    )
    fs.writeFileSync(invPath, JSON.stringify(raw, null, 2))

    const res = store.restockInventoryItem({
      label: 'Chicken Breast',
      brand: 'Kirkland',
      quantity: 500,
      unit: 'g'
    })
    expect(res.item.id).toBe(pack1.id)
    expect(res.item.quantity).toBe(700)
    expect(store.listInventory().find((i) => i.id === pack2.id)?.quantity).toBe(300)
  })

  it('throws DietUnitMismatchError on incompatible unit match instead of creating a duplicate', () => {
    addChicken({ brand: 'Kirkland', quantity: 4, unit: 'pcs' })
    expect(() =>
      store.restockInventoryItem({
        label: 'Chicken Breast',
        quantity: 500,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 }
      })
    ).toThrow(DietUnitMismatchError)
    expect(store.listInventory()).toHaveLength(1)
  })

  it('creates a new item when no match exists and macros are provided, else throws DietValidationError', () => {
    expect(() =>
      store.restockInventoryItem({
        label: 'Jasmine Rice',
        quantity: 1,
        unit: 'kg'
      })
    ).toThrow(DietValidationError)
    expect(store.listInventory()).toEqual([])

    const res = store.restockInventoryItem({
      label: 'Jasmine Rice',
      brand: 'Royal',
      quantity: 1,
      unit: 'kg',
      macros: { protein: 7, carbs: 80, fat: 0.7 }
    })
    expect(res.created).toBe(true)
    expect(res.item.label).toBe('Jasmine Rice')
    expect(res.item.brand).toBe('Royal')
    expect(res.item.quantity).toBe(1)
    expect(res.item.unit).toBe('kg')
    expect(res.item.macroBasis).toEqual({ amount: 100, unit: 'g' })
  })
})

describe('DietStore — recipes CRUD & Markdown persistence', () => {
  it('writes recipe.md, renames folder on title change keeping id, and does not rewrite on inventory edits', () => {
    const chicken = addChicken({ quantity: 1000, unit: 'g', protein: 30, carbs: 0, fat: 3 })
    const created = store.createRecipe({
      title: 'Garlic Chicken Bowl!',
      tags: ['high-protein', 'Dinner', 'dinner'],
      servingsNote: '1 bowl',
      prepMinutes: 10,
      cookMinutes: 20,
      ingredients: [
        {
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' }
        },
        {
          primary: { label: 'Olive Oil', quantity: 10, unit: 'ml' }
        }
      ],
      autoCalculateMacros: true,
      instructions: '1. Sear the chicken.\n2. Serve warm.'
    })

    expect(created.id).toMatch(/^rcp-[0-9a-f]{8}$/)
    expect(created.macrosAutoCalculated).toBe(true)
    expect(created.macrosPerPortion).toEqual({ protein: 60, carbs: 0, fat: 6 })
    expect(created.tags).toEqual(['high-protein', 'Dinner'])

    const oldDir = path.join(dietRoot(), 'recipes', `garlic-chicken-bowl--${created.id}`)
    const oldMdPath = path.join(oldDir, 'recipe.md')
    expect(fs.existsSync(oldMdPath)).toBe(true)

    // Verify calculateRecipeMacros surfaces unmatched ingredients.
    const calc = store.calculateRecipeMacros(created.ingredients)
    expect(calc.macrosPerPortion).toEqual({ protein: 60, carbs: 0, fat: 6 })
    expect(calc.unmatchedIngredients).toEqual(['Olive Oil'])

    // Editing inventory macros later must NOT silently rewrite recipe.md.
    const mdBefore = fs.readFileSync(oldMdPath, 'utf8')
    store.updateInventoryItem(chicken.id, { macros: { protein: 20, carbs: 0, fat: 10 } })
    expect(store.getRecipe(created.id)?.macrosPerPortion).toEqual({ protein: 60, carbs: 0, fat: 6 })
    expect(fs.readFileSync(oldMdPath, 'utf8')).toBe(mdBefore)

    // Preserving macrosAutoCalculated: true with macrosPerPortion does NOT recompute from changed inventory.
    const preserved = store.updateRecipe(created.id, {
      title: 'Garlic Chicken Bowl Updated',
      macrosPerPortion: { protein: 60, carbs: 0, fat: 6 },
      macrosAutoCalculated: true
    })
    expect(preserved.macrosAutoCalculated).toBe(true)
    expect(preserved.macrosPerPortion).toEqual({ protein: 60, carbs: 0, fat: 6 })

    // Invalid macrosAutoCalculated type is rejected.
    expect(() =>
      store.updateRecipe(created.id, {
        macrosAutoCalculated: 'yes' as unknown as boolean
      })
    ).toThrow(DietValidationError)

    // Providing macrosPerPortion without macrosAutoCalculated/autoCalculateMacros flips to manual.
    const manual = store.updateRecipe(created.id, {
      macrosPerPortion: { protein: 55, carbs: 1, fat: 7 }
    })
    expect(manual.macrosAutoCalculated).toBe(false)
    expect(manual.macrosPerPortion).toEqual({ protein: 55, carbs: 1, fat: 7 })

    // Renaming title renames the folder while preserving id.
    const renamed = store.updateRecipe(created.id, { title: 'Spicy Chicken Rice' })
    expect(renamed.id).toBe(created.id)
    const newDir = path.join(dietRoot(), 'recipes', `spicy-chicken-rice--${created.id}`)
    expect(fs.existsSync(oldDir)).toBe(false)
    expect(fs.existsSync(path.join(newDir, 'recipe.md'))).toBe(true)
    expect(renamed.macrosPerPortion).toEqual({ protein: 55, carbs: 1, fat: 7 })

    // Filters: query, tag, canMakeNow (Olive Oil is missing -> false).
    expect(store.listRecipes({ query: 'spicy' })).toHaveLength(1)
    expect(store.listRecipes({ tag: 'HIGH-PROTEIN' })).toHaveLength(1)
    expect(store.listRecipes({ canMakeNow: true })).toHaveLength(0)

    store.addInventoryItem({
      label: 'Olive Oil',
      quantity: 500,
      unit: 'ml',
      macros: { protein: 0, carbs: 0, fat: 100 }
    })
    expect(store.listRecipes({ canMakeNow: true })).toHaveLength(1)
  })
})

describe('DietStore — recipe image security & operations', () => {
  it('adds via base64 and in-vault sourcePath, reads dataUrl, and deletes cleanly', () => {
    const recipe = store.createRecipe({
      title: 'Photo Dish',
      ingredients: [{ primary: { label: 'Eggs', quantity: 2, unit: 'egg' } }],
      macrosPerPortion: { protein: 12, carbs: 1, fat: 10 }
    })

    const addedB64 = store.addRecipeImage(recipe.id, {
      filename: 'Plated Dish.png',
      base64: `data:image/png;base64,${ONE_PX_PNG.toString('base64')}`
    })
    expect(addedB64.imagePath).toBe('images/plated-dish.png')
    expect(addedB64.markdown).toBe('![plated dish](images/plated-dish.png)')

    // Collision suffix preserves existing image.
    const addedDup = store.addRecipeImage(recipe.id, {
      filename: 'Plated Dish.png',
      base64: ONE_PX_PNG.toString('base64')
    })
    expect(addedDup.imagePath).toBe('images/plated-dish-2.png')

    // In-vault sourcePath copy.
    const sourceRel = 'photos/source-shot.png'
    const sourceAbs = path.join(vaultDir, sourceRel)
    fs.mkdirSync(path.dirname(sourceAbs), { recursive: true })
    fs.writeFileSync(sourceAbs, ONE_PX_PNG)

    const addedCopy = store.addRecipeImage(recipe.id, {
      filename: 'from-vault.png',
      sourcePath: sourceRel
    })
    expect(addedCopy.imagePath).toBe('images/from-vault.png')

    const readRes = store.readRecipeImage(recipe.id, addedB64.imagePath)
    expect(readRes.mimeType).toBe('image/png')
    expect(readRes.dataUrl).toBe(`data:image/png;base64,${ONE_PX_PNG.toString('base64')}`)

    const loaded = store.getRecipe(recipe.id)!
    expect(loaded.images).toEqual([
      'images/from-vault.png',
      'images/plated-dish-2.png',
      'images/plated-dish.png'
    ])

    expect(store.deleteRecipeImage(recipe.id, addedDup.imagePath)).toEqual({
      deleted: true,
      imagePath: addedDup.imagePath
    })
    expect(store.getRecipe(recipe.id)?.images).toEqual([
      'images/from-vault.png',
      'images/plated-dish.png'
    ])
  })

  it('rejects invalid IDs, traversal imagePaths, disallowed extensions, oversized payloads, and escaping sourcePaths/symlinks', () => {
    const recipe = store.createRecipe({
      title: 'Guard Dish',
      ingredients: [{ primary: { label: 'Eggs', quantity: 2, unit: 'egg' } }],
      macrosPerPortion: { protein: 12, carbs: 1, fat: 10 }
    })

    // Invalid IDs.
    expect(() => store.getRecipe('../x')).toThrow(DietValidationError)
    expect(() => store.readRecipeImage('../x', 'images/a.png')).toThrow(DietValidationError)
    expect(() => store.deleteRecipeImage('a/b', 'images/a.png')).toThrow(DietValidationError)
    expect(() => store.getBatch('../x')).toThrow(DietValidationError)

    // Traversal imagePaths.
    expect(() => store.readRecipeImage(recipe.id, '../recipe.md')).toThrow(DietValidationError)
    expect(() => store.readRecipeImage(recipe.id, 'images/../../inventory.json')).toThrow(
      DietValidationError
    )
    expect(() => store.deleteRecipeImage(recipe.id, '../recipe.md')).toThrow(DietValidationError)
    expect(() => store.deleteRecipeImage(recipe.id, 'images/../../inventory.json')).toThrow(
      DietValidationError
    )

    // Disallowed extensions.
    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'evil.svg',
        base64: Buffer.from('<svg></svg>').toString('base64')
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'evil.exe',
        base64: ONE_PX_PNG.toString('base64')
      })
    ).toThrow(DietValidationError)

    // Oversized payload (> 10 MB).
    const oversized = Buffer.alloc(MAX_RECIPE_IMAGE_BYTES + 1, 0x41)
    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'huge.png',
        base64: oversized.toString('base64')
      })
    ).toThrow(DietValidationError)

    // sourcePath escaping the vault root directly and via symlink.
    const outsideDir = makeTempDir('piframe-diet-outside-')
    const outsideImg = path.join(outsideDir, 'outside.png')
    fs.writeFileSync(outsideImg, ONE_PX_PNG)

    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'escaped.png',
        sourcePath: outsideImg
      })
    ).toThrow(DietValidationError)

    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'escaped-rel.png',
        sourcePath: path.relative(vaultDir, outsideImg)
      })
    ).toThrow(DietValidationError)

    const symlinkPath = path.join(vaultDir, 'link-outside.png')
    fs.symlinkSync(outsideImg, symlinkPath)
    expect(() =>
      store.addRecipeImage(recipe.id, {
        filename: 'symlink-escape.png',
        sourcePath: 'link-outside.png'
      })
    ).toThrow(DietValidationError)

    // sourcePath pointing to dotfiles (.env, .hidden.png), extensionless files, or symlink to dotfile must be blocked.
    const envFile = path.join(vaultDir, '.env')
    fs.writeFileSync(envFile, 'SECRET=1')
    const extensionlessFile = path.join(vaultDir, 'secretfile')
    fs.writeFileSync(extensionlessFile, ONE_PX_PNG)
    const hiddenPng = path.join(vaultDir, '.hidden.png')
    fs.writeFileSync(hiddenPng, ONE_PX_PNG)
    const symlinkToEnv = path.join(vaultDir, 'looks-like.png')
    fs.symlinkSync(envFile, symlinkToEnv)
    for (const blockedSource of ['.env', 'secretfile', '.hidden.png', 'looks-like.png']) {
      expect(() =>
        store.addRecipeImage(recipe.id, {
          filename: 'attempt.png',
          sourcePath: blockedSource
        })
      ).toThrow(DietValidationError)
    }

    // sourcePath pointing into .pi/ or .piframe/ (including mixed-case on macOS APFS and nested segments) must be blocked.
    const piSecret = path.join(vaultDir, '.pi', 'secret.png')
    fs.mkdirSync(path.dirname(piSecret), { recursive: true })
    fs.writeFileSync(piSecret, ONE_PX_PNG)
    const piframeSecret = path.join(vaultDir, '.piframe', 'secret.png')
    fs.mkdirSync(path.dirname(piframeSecret), { recursive: true })
    fs.writeFileSync(piframeSecret, ONE_PX_PNG)
    for (const blockedSource of [
      '.pi/secret.png',
      '.PI/secret.png',
      '.piframe/secret.png',
      '.PiFrame/secret.png',
      'sub/.PI/secret.png'
    ]) {
      expect(() =>
        store.addRecipeImage(recipe.id, {
          filename: 'secret.png',
          sourcePath: blockedSource
        })
      ).toThrow(DietValidationError)
    }

    // Symlink placed directly inside recipe images/ pointing outside must be rejected on read/delete.
    const imagesDir = path.join(
      dietRoot(),
      'recipes',
      `guard-dish--${recipe.id}`,
      'images'
    )
    fs.mkdirSync(imagesDir, { recursive: true })
    fs.symlinkSync(outsideImg, path.join(imagesDir, 'evil-link.png'))
    expect(() => store.readRecipeImage(recipe.id, 'images/evil-link.png')).toThrow(
      DietValidationError
    )
    expect(() => store.deleteRecipeImage(recipe.id, 'images/evil-link.png')).toThrow(
      DietValidationError
    )
    // Dangling symlink in images/ must also be rejected.
    fs.symlinkSync(path.join(outsideDir, 'does-not-exist.png'), path.join(imagesDir, 'dangling.png'))
    expect(() => store.readRecipeImage(recipe.id, 'images/dangling.png')).toThrow(
      DietValidationError
    )
    expect(() => store.deleteRecipeImage(recipe.id, 'images/dangling.png')).toThrow(
      DietValidationError
    )
    expect(store.getRecipe(recipe.id)?.images).toEqual([])
  })
})

describe('DietStore — batch lifecycle, strict gate, immutability & recipe deletion guard', () => {
  it('applies smart defaults, enforces strict gate, deducts brand-first then FIFO, locks done/cancelled, duplicates, and guards recipe deletion', () => {
    // Stock: Turkey Breast covers alternative; Chicken Breast is short.
    // Rice: preferred brand "Royal" (2 packs for FIFO) + generic.
    const royalOld = store.addInventoryItem({
      label: 'Rice',
      brand: 'Royal',
      quantity: 100,
      unit: 'g',
      macros: { protein: 7, carbs: 80, fat: 0.7 }
    })
    const royalNew = store.addInventoryItem({
      label: 'Rice',
      brand: 'Royal',
      quantity: 200,
      unit: 'g',
      macros: { protein: 7, carbs: 80, fat: 0.7 }
    })
    const genericOld = store.addInventoryItem({
      label: 'Rice',
      brand: '',
      quantity: 500,
      unit: 'g',
      macros: { protein: 7, carbs: 80, fat: 0.7 }
    })

    // Set deterministic timestamps so Royal old < Royal new and genericOld is oldest overall.
    const invPath = path.join(dietRoot(), 'inventory.json')
    const rawInv = JSON.parse(fs.readFileSync(invPath, 'utf8'))
    rawInv.items = rawInv.items.map((it: { id: string; updatedAt: string }) => {
      if (it.id === genericOld.id) return { ...it, updatedAt: '2026-01-01T00:00:00.000Z' }
      if (it.id === royalOld.id) return { ...it, updatedAt: '2026-01-02T00:00:00.000Z' }
      if (it.id === royalNew.id) return { ...it, updatedAt: '2026-01-03T00:00:00.000Z' }
      return it
    })
    fs.writeFileSync(invPath, JSON.stringify(rawInv, null, 2))

    store.addInventoryItem({
      label: 'Turkey Breast',
      quantity: 300,
      unit: 'g',
      macros: { protein: 29, carbs: 0, fat: 2 }
    })
    // Chicken Breast intentionally absent -> smart choice picks Turkey Breast alternative.

    const recipe = store.createRecipe({
      title: 'Protein Rice Bowl',
      ingredients: [
        {
          id: 'ing-protein',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        },
        {
          id: 'ing-rice',
          primary: { label: 'Rice', brand: 'Royal', quantity: 120, unit: 'g' }
        }
      ],
      macrosPerPortion: { protein: 50, carbs: 60, fat: 8 }
    })

    // Create batch for 2 portions -> needs 400 g Turkey (only 300 g in stock) and 240 g Rice.
    const created = store.createBatch({
      title: 'Sunday Prep',
      dishes: [{ recipeId: recipe.id, portions: 2 }]
    })
    expect(created.batch.id).toMatch(/^bat-[0-9a-f]{8}$/)
    expect(created.batch.status).toBe('in_progress')
    // Primary Chicken has 0g, alternative Turkey has 300g (< 400g), so defaults to 'primary'.
    expect(created.batch.dishes[0].ingredientChoices['ing-protein']).toBe('primary')
    expect(created.requirements?.canComplete).toBe(false)

    // Switch to 1 portion on a new dish test or check smart default when alt IS covered.
    const altBatch = store.createBatch({
      title: 'Quick Lunch',
      dishes: [{ recipeId: recipe.id, portions: 1 }]
    })
    expect(altBatch.batch.dishes[0].ingredientChoices['ing-protein']).toBe('alternative')
    expect(altBatch.requirements?.canComplete).toBe(true)

    // Recipe deletion guard: blocked while referenced by in_progress batches.
    let delErr: unknown
    try {
      store.deleteRecipe(recipe.id)
    } catch (caught) {
      delErr = caught
    }
    expect(delErr).toBeInstanceOf(DietConflictError)
    expect((delErr as Error).message).toContain(created.batch.id)

    // Strict gate: Sunday Prep is short on Chicken Breast (400 g needed), leaves files untouched.
    const invBefore = fs.readFileSync(invPath, 'utf8')
    const batchFile = path.join(dietRoot(), 'batches', `sunday-prep--${created.batch.id}.json`)
    const batchBefore = fs.readFileSync(batchFile, 'utf8')
    expect(() => store.completeBatch(created.batch.id)).toThrow(DietInsufficientInventoryError)
    expect(fs.readFileSync(invPath, 'utf8')).toBe(invBefore)
    expect(fs.readFileSync(batchFile, 'utf8')).toBe(batchBefore)

    // Switch Sunday Prep to alternative Turkey Breast and restock 100 g Turkey.
    const switched = store.updateBatch(created.batch.id, {
      updateDishes: [
        {
          dishId: created.batch.dishes[0].dishId,
          ingredientChoices: { 'ing-protein': 'alternative' }
        }
      ]
    })
    expect(switched.requirements?.canComplete).toBe(false)

    // Renaming an in_progress batch renames the JSON file cleanly while keeping its id.
    const renamedBatch = store.updateBatch(created.batch.id, { title: 'Monday Prep' })
    expect(renamedBatch.batch.id).toBe(created.batch.id)
    expect(fs.existsSync(batchFile)).toBe(false)
    expect(
      fs.existsSync(path.join(dietRoot(), 'batches', `monday-prep--${created.batch.id}.json`))
    ).toBe(true)

    store.restockInventoryItem({ label: 'Turkey Breast', quantity: 100, unit: 'g' })

    const preparedAt = '2026-12-29T18:00:00.000Z'
    const done = store.completeBatch(created.batch.id, { preparedAt })
    expect(done.batch.status).toBe('done')
    expect(done.batch.preparedAt).toBe(preparedAt)
    expect(done.requirements).toBeNull()
    expect(done.batch.completedSnapshot?.totalPortions).toBe(2)

    // Rice needed 240 g with preferred brand "Royal": deducts royalOld (100 g -> 0 g), then royalNew (140 g -> 60 g).
    // genericOld (500 g) is untouched! Turkey (400 g -> 0 g) stays persisted at 0.
    const afterInv = store.listInventory()
    expect(afterInv.find((i) => i.id === royalOld.id)?.quantity).toBe(0)
    expect(afterInv.find((i) => i.id === royalNew.id)?.quantity).toBe(60)
    expect(afterInv.find((i) => i.id === genericOld.id)?.quantity).toBe(500)
    expect(afterInv.find((i) => i.label === 'Turkey Breast')?.quantity).toBe(0)

    // Immutability on done batch.
    expect(() => store.updateBatch(done.batch.id, { title: 'Tampered' })).toThrow(DietConflictError)
    expect(() => store.cancelBatch(done.batch.id)).toThrow(DietConflictError)
    expect(() => store.completeBatch(done.batch.id)).toThrow(DietConflictError)
    expect(() => store.deleteBatch(done.batch.id)).toThrow(DietConflictError)

    // Cancel Quick Lunch (in_progress -> cancelled): immutable for update, deletable.
    const cancelled = store.cancelBatch(altBatch.batch.id)
    expect(cancelled.batch.status).toBe('cancelled')
    expect(cancelled.batch.cancelledAt).not.toBeNull()
    expect(() => store.updateBatch(cancelled.batch.id, { title: 'Nope' })).toThrow(
      DietConflictError
    )
    expect(() => store.completeBatch(cancelled.batch.id)).toThrow(DietConflictError)
    expect(() => store.cancelBatch(cancelled.batch.id)).toThrow(DietConflictError)

    // Duplicate done & cancelled batches into fresh in_progress batches.
    const dupFromDone = store.duplicateBatch(done.batch.id, 'Next Week Prep')
    expect(dupFromDone.batch.id).not.toBe(done.batch.id)
    expect(dupFromDone.batch.status).toBe('in_progress')
    expect(dupFromDone.batch.title).toBe('Next Week Prep')
    expect(dupFromDone.batch.preparedAt).toBeNull()
    expect(dupFromDone.batch.completedSnapshot).toBeUndefined()

    const dupFromCancelled = store.duplicateBatch(cancelled.batch.id)
    expect(dupFromCancelled.batch.status).toBe('in_progress')
    expect(dupFromCancelled.batch.title).toBe('Quick Lunch (Copy)')

    // Removing an ingredient's alternative from a recipe does not break duplicateBatch on done batches.
    store.updateRecipe(recipe.id, {
      ingredients: [
        {
          id: 'ing-protein',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' }
        }
      ]
    })
    const dupAfterRecipeEdit = store.duplicateBatch(done.batch.id, 'After Edit Prep')
    expect(dupAfterRecipeEdit.batch.dishes[0].ingredientChoices['ing-protein']).toBe('primary')
    expect(store.deleteBatch(dupAfterRecipeEdit.batch.id)).toEqual({
      deleted: true,
      id: dupAfterRecipeEdit.batch.id
    })

    // Delete in_progress and cancelled batches cleanly.
    expect(store.deleteBatch(dupFromDone.batch.id)).toEqual({
      deleted: true,
      id: dupFromDone.batch.id
    })
    expect(store.deleteBatch(dupFromCancelled.batch.id)).toEqual({
      deleted: true,
      id: dupFromCancelled.batch.id
    })
    expect(store.deleteBatch(cancelled.batch.id)).toEqual({
      deleted: true,
      id: cancelled.batch.id
    })

    // Now recipe is referenced only by the done batch -> deleteRecipe succeeds and snapshot remains readable.
    expect(store.deleteRecipe(recipe.id)).toEqual({ deleted: true, id: recipe.id })
    expect(store.getRecipe(recipe.id)).toBeNull()
    const reloadedDone = store.getBatch(done.batch.id)
    expect(reloadedDone?.batch.completedSnapshot?.dishes[0].recipeTitle).toBe('Protein Rice Bowl')
    expect(reloadedDone?.batch.completedSnapshot?.deductions.length).toBeGreaterThan(0)
  })

  it('persists batch dish multiplier, scales smart alternative choices by portions * multiplier, carries multiplier on duplicateBatch, and backward-compatibly loads legacy batches without multiplier', () => {
    // Stock: 200 g Chicken (enough for 1 portion, NOT enough for 1 * 1.1 = 220 g), 300 g Turkey.
    store.addInventoryItem({
      label: 'Chicken Breast',
      quantity: 200,
      unit: 'g',
      macros: { protein: 31, carbs: 0, fat: 3.6 }
    })
    store.addInventoryItem({
      label: 'Turkey Breast',
      quantity: 300,
      unit: 'g',
      macros: { protein: 29, carbs: 0, fat: 2 }
    })
    const recipe = store.createRecipe({
      title: 'Protein Bowl',
      ingredients: [
        {
          id: 'ing-prot',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        }
      ],
      macrosPerPortion: { protein: 60, carbs: 0, fat: 7 }
    })

    // Invalid multipliers (including values > 0 that round to 0 at 3 decimals) are rejected on createBatch.
    expect(() =>
      store.createBatch({
        title: 'Bad Batch',
        dishes: [{ recipeId: recipe.id, portions: 1, multiplier: 0 }]
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.createBatch({
        title: 'Bad Batch',
        dishes: [{ recipeId: recipe.id, portions: 1, multiplier: -0.5 }]
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.createBatch({
        title: 'Bad Batch',
        dishes: [{ recipeId: recipe.id, portions: 1, multiplier: 0.0004 }]
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.createBatch({
        title: 'Bad Batch',
        dishes: [{ recipeId: recipe.id, portions: 0.0004 }]
      })
    ).toThrow(DietValidationError)

    // Create with multiplier 1.1 -> effectivePortions = 1.1 -> needs 220 g -> picks Turkey alternative!
    const created = store.createBatch({
      title: 'Scaled Prep',
      dishes: [{ recipeId: recipe.id, portions: 1, multiplier: 1.1 }]
    })
    const dishId = created.batch.dishes[0].dishId
    expect(created.batch.dishes[0].multiplier).toBe(1.1)
    expect(created.batch.dishes[0].ingredientChoices['ing-prot']).toBe('alternative')
    expect(created.requirements?.requirements[0].requiredQuantity).toBe(220)
    expect(created.requirements?.dishTotals[0].macrosPerPortion).toEqual({
      protein: 66,
      carbs: 0,
      fat: 7.7
    })

    // Update multiplier to 0.9 -> persists rounded value.
    const updated = store.updateBatch(created.batch.id, {
      updateDishes: [{ dishId, multiplier: 0.91234 }]
    })
    expect(updated.batch.dishes[0].multiplier).toBe(0.912)
    expect(() =>
      store.updateBatch(created.batch.id, {
        updateDishes: [{ dishId, multiplier: Number.NaN }]
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.updateBatch(created.batch.id, {
        updateDishes: [{ dishId, multiplier: 0.0004 }]
      })
    ).toThrow(DietValidationError)
    expect(() =>
      store.updateBatch(created.batch.id, {
        updateDishes: [{ dishId, portions: 0.0004 }]
      })
    ).toThrow(DietValidationError)

    // Restore to 1.1, duplicate carries multiplier forward.
    store.updateBatch(created.batch.id, {
      updateDishes: [{ dishId, multiplier: 1.1 }]
    })
    const dup = store.duplicateBatch(created.batch.id, 'Scaled Prep Copy')
    expect(dup.batch.dishes[0].multiplier).toBe(1.1)

    // Complete batch writes multiplier into completedSnapshot.
    const done = store.completeBatch(created.batch.id)
    expect(done.batch.completedSnapshot?.dishes[0].multiplier).toBe(1.1)
    expect(done.batch.completedSnapshot?.dishes[0].resolvedIngredients[0].quantityPerPortion).toBe(220)

    // Backward-compatible load of legacy batch JSON missing multiplier on both dishes and completedSnapshot.
    const legacyId = 'bat-legacy01'
    const legacyPath = path.join(dietRoot(), 'batches', `legacy-prep--${legacyId}.json`)
    fs.writeFileSync(
      legacyPath,
      JSON.stringify(
        {
          id: legacyId,
          title: 'Legacy Prep',
          status: 'done',
          dishes: [
            {
              dishId: 'dsh-leg1',
              recipeId: recipe.id,
              portions: 2,
              ingredientChoices: {}
            }
          ],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          preparedAt: '2026-01-01T01:00:00.000Z',
          cancelledAt: null,
          completedSnapshot: {
            dishes: [
              {
                dishId: 'dsh-leg1',
                recipeId: recipe.id,
                recipeTitle: 'Protein Bowl',
                portions: 2,
                macrosPerPortion: { protein: 60, carbs: 0, fat: 7 },
                totalMacros: { protein: 120, carbs: 0, fat: 14 },
                resolvedIngredients: []
              }
            ],
            totalPortions: 2,
            totalMacros: { protein: 120, carbs: 0, fat: 14 },
            deductions: []
          }
        },
        null,
        2
      )
    )
    const legacyLoaded = store.getBatch(legacyId)!
    expect(legacyLoaded.batch.dishes[0].multiplier).toBe(1)
    expect(legacyLoaded.batch.completedSnapshot?.dishes[0].multiplier).toBe(1)
    expect(store.getBatchPortionUsage()[`${legacyId}::dsh-leg1`].multiplier).toBe(1)
  })
})
