import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DietActiveContext, DietGlobalBridge } from '../src/shared/types'
import { DietStore } from '../src/main/store'
import piframeDietExtension, {
  createDietTools,
  type PiExtensionAPI,
  type PiToolDefinition,
  type PiToolResult
} from '../index'

const EXPECTED_TOOL_NAMES = [
  'diet_get_active_context',
  'diet_list_inventory',
  'diet_add_inventory_item',
  'diet_update_inventory_item',
  'diet_restock_inventory_item',
  'diet_delete_inventory_item',
  'diet_list_recipes',
  'diet_get_recipe',
  'diet_create_recipe',
  'diet_update_recipe',
  'diet_delete_recipe',
  'diet_attach_recipe_image',
  'diet_list_batches',
  'diet_get_batch',
  'diet_create_batch',
  'diet_update_batch',
  'diet_complete_batch',
  'diet_cancel_batch',
  'diet_navigate'
] as const

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function registerTools(): Map<string, PiToolDefinition> {
  const registered = new Map<string, PiToolDefinition>()
  const pi: PiExtensionAPI = {
    registerTool(tool) {
      registered.set(tool.name, tool)
    }
  }
  piframeDietExtension(pi)
  return registered
}

async function callTool(
  tools: Map<string, PiToolDefinition>,
  name: string,
  params: Record<string, unknown>,
  cwd: string
): Promise<PiToolResult> {
  const tool = tools.get(name)
  if (!tool) throw new Error(`Tool not registered: ${name}`)
  return tool.execute(`call-${name}`, params, undefined, undefined, { cwd })
}

describe('piframe-diet Pi extension tools', () => {
  let tmpDir: string
  let savedDietBridge: DietGlobalBridge | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-diet-pi-'))
    savedDietBridge = (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
    delete (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
  })

  afterEach(() => {
    if (savedDietBridge !== undefined) {
      ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = savedDietBridge
    } else {
      delete (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('registers all 19 exact diet tools via default export and createDietTools', () => {
    const fromFactory = createDietTools().map((t) => t.name)
    expect(fromFactory).toHaveLength(19)
    expect(new Set(fromFactory)).toEqual(new Set(EXPECTED_TOOL_NAMES))

    const registered = registerTools()
    expect(registered.size).toBe(19)
    expect(Array.from(registered.keys()).sort()).toEqual([...EXPECTED_TOOL_NAMES].sort())
  })

  it('diet_get_active_context returns { mode: "cli" } without bridge and live context with bridge', async () => {
    const tools = registerTools()

    const cliRes = await callTool(tools, 'diet_get_active_context', {}, tmpDir)
    expect(cliRes.isError).toBeUndefined()
    expect(cliRes.details).toEqual({ mode: 'cli' })

    const activeContext: DietActiveContext = {
      tab: 'cookbook',
      recipeId: 'rcp-deadbeef',
      batchId: null,
      regimeDate: null
    }
    ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = {
      vaultPath: tmpDir,
      getActiveContext: () => activeContext,
      notifyChanged: vi.fn()
    }

    const hostedRes = await callTool(tools, 'diet_get_active_context', {}, tmpDir)
    expect(hostedRes.isError).toBeUndefined()
    expect(hostedRes.details).toEqual({
      mode: 'piframe',
      tab: 'cookbook',
      recipeId: 'rcp-deadbeef',
      batchId: null
    })
  })

  it('runs end-to-end CLI workflow with shortfall gating, restock, alternatives, and completion', async () => {
    const tools = registerTools()

    // 1. Add inventory items (chicken short for 2 portions, rice sufficient, turkey absent)
    const addChicken = await callTool(
      tools,
      'diet_add_inventory_item',
      {
        label: 'Chicken Breast',
        brand: 'Kirkland',
        quantity: 200,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 }
      },
      tmpDir
    )
    expect(addChicken.isError).toBeUndefined()
    const chickenItem = (addChicken.details as { item: { id: string; kcal: number } }).item
    expect(chickenItem.kcal).toBe(156)

    const addRice = await callTool(
      tools,
      'diet_add_inventory_item',
      {
        label: 'Jasmine Rice',
        quantity: 1,
        unit: 'kg',
        macros: { protein: 7, carbs: 79, fat: 0.6 },
        macroBasis: { amount: 100, unit: 'g' }
      },
      tmpDir
    )
    expect(addRice.isError).toBeUndefined()

    const listInv = await callTool(tools, 'diet_list_inventory', { inStockOnly: true }, tmpDir)
    expect(listInv.isError).toBeUndefined()
    expect((listInv.details as { count: number; items: unknown[] }).count).toBe(2)

    // 2. Create recipe with an alternative and auto-calculated macros
    const createRecipe = await callTool(
      tools,
      'diet_create_recipe',
      {
        title: 'Chicken Rice Bowl',
        tags: ['meal-prep', 'high-protein'],
        prepMinutes: 10,
        cookMinutes: 20,
        servingsNote: '1 bowl',
        autoCalculateMacros: true,
        instructions: 'Cook rice and sear chicken.',
        ingredients: [
          {
            primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
            alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
          },
          {
            primary: { label: 'Jasmine Rice', quantity: 100, unit: 'g' }
          }
        ]
      },
      tmpDir
    )
    expect(createRecipe.isError).toBeUndefined()
    const recipe = (
      createRecipe.details as {
        recipe: { id: string; macrosPerPortion: { protein: number; carbs: number; fat: number }; kcal: number }
        unmatchedIngredients: string[]
      }
    ).recipe
    expect(recipe.macrosPerPortion).toEqual({ protein: 69, carbs: 79, fat: 7.8 })
    expect(recipe.kcal).toBe(662)
    expect((createRecipe.details as { unmatchedIngredients: string[] }).unmatchedIngredients).toEqual([])

    const listRecipes = await callTool(tools, 'diet_list_recipes', { canMakeNow: true }, tmpDir)
    expect(listRecipes.isError).toBeUndefined()
    const listedRecipes = (listRecipes.details as { recipes: Array<{ id: string; canMakeNow: boolean; kcal: number }> }).recipes
    expect(listedRecipes).toHaveLength(1)
    expect(listedRecipes[0].id).toBe(recipe.id)
    expect(listedRecipes[0].canMakeNow).toBe(true)

    const getRecipe = await callTool(tools, 'diet_get_recipe', { id: recipe.id }, tmpDir)
    expect(getRecipe.isError).toBeUndefined()
    const recipeDetail = getRecipe.details as {
      recipe: { id: string }
      availability: Array<{
        primary: { status: string; availableQuantity: number; requiredQuantity: number }
        alternative?: { status: string }
      }>
    }
    expect(recipeDetail.availability[0].primary.status).toBe('available')
    expect(recipeDetail.availability[0].alternative?.status).toBe('missing')

    // 3. Create batch for 2 portions (needs 400g chicken, only 200g in stock)
    const createBatch = await callTool(
      tools,
      'diet_create_batch',
      {
        title: 'Sunday Prep',
        dishes: [{ recipeId: recipe.id, portions: 2 }]
      },
      tmpDir
    )
    expect(createBatch.isError).toBeUndefined()
    const batchId = (createBatch.details as { batch: { id: string } }).batch.id

    // 4. Verify shortfall in diet_get_batch
    const getBatch = await callTool(tools, 'diet_get_batch', { id: batchId }, tmpDir)
    expect(getBatch.isError).toBeUndefined()
    const batchDetail = getBatch.details as {
      canComplete: boolean
      shoppingList: Array<{ label: string; status: string; missingQuantity: number; missingUnit: string }>
    }
    expect(batchDetail.canComplete).toBe(false)
    expect(batchDetail.shoppingList).toHaveLength(1)
    expect(batchDetail.shoppingList[0]).toMatchObject({
      label: 'Chicken Breast',
      status: 'partial',
      missingQuantity: 200,
      missingUnit: 'g'
    })

    // 5. Verify diet_complete_batch returns isError: true with structured shortfalls
    const failedComplete = await callTool(tools, 'diet_complete_batch', { id: batchId }, tmpDir)
    expect(failedComplete.isError).toBe(true)
    const errDetails = failedComplete.details as {
      code: string
      shortfalls: Array<{ label: string; missingQuantity: number; missingUnit: string }>
    }
    expect(errDetails.code).toBe('EINSUFFICIENT_INVENTORY')
    expect(errDetails.shortfalls).toHaveLength(1)
    expect(errDetails.shortfalls[0].label).toBe('Chicken Breast')
    expect(errDetails.shortfalls[0].missingQuantity).toBe(200)

    // 6. Restock Chicken Breast (matches sole branded item)
    const restock = await callTool(
      tools,
      'diet_restock_inventory_item',
      { label: 'Chicken Breast', quantity: 0.5, unit: 'kg' },
      tmpDir
    )
    expect(restock.isError).toBeUndefined()
    expect((restock.details as { created: boolean; item: { quantity: number; unit: string } }).created).toBe(false)
    expect((restock.details as { item: { quantity: number; unit: string } }).item).toMatchObject({
      quantity: 700,
      unit: 'g'
    })

    // 7. Complete batch with fixed preparedAt
    const preparedAt = '2026-12-29T18:00:00.000Z'
    const completed = await callTool(
      tools,
      'diet_complete_batch',
      { id: batchId, preparedAt },
      tmpDir
    )
    expect(completed.isError).toBeUndefined()
    const completedBatch = (
      completed.details as {
        batch: { status: string; preparedAt: string }
        completedSnapshot: {
          totalPortions: number
          deductions: Array<{ label: string; deductedQuantity: number; remainingQuantity: number; unit: string }>
        }
      }
    )
    expect(completedBatch.batch.status).toBe('done')
    expect(completedBatch.batch.preparedAt).toBe(preparedAt)
    expect(completedBatch.completedSnapshot.totalPortions).toBe(2)

    // Verify inventory deducted cleanly on disk
    const invAfter = await callTool(tools, 'diet_list_inventory', {}, tmpDir)
    const itemsAfter = (invAfter.details as { items: Array<{ label: string; quantity: number; unit: string }> }).items
    const chickenAfter = itemsAfter.find((i) => i.label === 'Chicken Breast')
    const riceAfter = itemsAfter.find((i) => i.label === 'Jasmine Rice')
    expect(chickenAfter).toMatchObject({ quantity: 300, unit: 'g' })
    expect(riceAfter).toMatchObject({ quantity: 0.8, unit: 'kg' })

    // Verify completed batch returns immutable completedSnapshot from diet_get_batch
    const getDone = await callTool(tools, 'diet_get_batch', { id: batchId }, tmpDir)
    expect(getDone.isError).toBeUndefined()
    expect((getDone.details as { completedSnapshot?: { totalPortions: number } }).completedSnapshot?.totalPortions).toBe(2)
  })

  it('calls globalThis.__PIFRAME_DIET__.notifyChanged() on every mutating tool and not on read/failed tools', async () => {
    const tools = registerTools()
    const notifyChanged = vi.fn()
    ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = {
      vaultPath: tmpDir,
      getActiveContext: () => ({ tab: 'inventory', recipeId: null, batchId: null, regimeDate: null }),
      notifyChanged
    }

    // Read calls should not notify
    await callTool(tools, 'diet_get_active_context', {}, tmpDir)
    await callTool(tools, 'diet_list_inventory', {}, tmpDir)
    await callTool(tools, 'diet_list_recipes', {}, tmpDir)
    await callTool(tools, 'diet_list_batches', {}, tmpDir)
    expect(notifyChanged).toHaveBeenCalledTimes(0)

    // 1. diet_add_inventory_item
    const addRes = await callTool(
      tools,
      'diet_add_inventory_item',
      {
        label: 'Oats',
        quantity: 500,
        unit: 'g',
        macros: { protein: 13, carbs: 67, fat: 7 }
      },
      tmpDir
    )
    const invId = (addRes.details as { item: { id: string } }).item.id
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    // 2. diet_update_inventory_item
    await callTool(tools, 'diet_update_inventory_item', { id: invId, quantity: 600 }, tmpDir)
    expect(notifyChanged).toHaveBeenCalledTimes(2)

    // 3. diet_restock_inventory_item
    await callTool(tools, 'diet_restock_inventory_item', { id: invId, quantity: 200, unit: 'g' }, tmpDir)
    expect(notifyChanged).toHaveBeenCalledTimes(3)

    // 4. diet_create_recipe
    const recRes = await callTool(
      tools,
      'diet_create_recipe',
      {
        title: 'Porridge',
        ingredients: [{ primary: { label: 'Oats', quantity: 100, unit: 'g' } }],
        autoCalculateMacros: true
      },
      tmpDir
    )
    const recipeId = (recRes.details as { recipe: { id: string } }).recipe.id
    expect(notifyChanged).toHaveBeenCalledTimes(4)

    // 5. diet_update_recipe
    await callTool(tools, 'diet_update_recipe', { id: recipeId, title: 'Warm Porridge' }, tmpDir)
    expect(notifyChanged).toHaveBeenCalledTimes(5)

    // 6. diet_attach_recipe_image (via base64)
    const imgRes = await callTool(
      tools,
      'diet_attach_recipe_image',
      { recipeId, filename: 'bowl.png', base64: TINY_PNG_BASE64 },
      tmpDir
    )
    expect(imgRes.isError).toBeUndefined()
    expect((imgRes.details as { markdown: string }).markdown).toBe('![bowl](images/bowl.png)')
    expect(notifyChanged).toHaveBeenCalledTimes(6)

    // 7. diet_create_batch
    const batRes1 = await callTool(
      tools,
      'diet_create_batch',
      { title: 'Batch 1', dishes: [{ recipeId, portions: 1 }] },
      tmpDir
    )
    const batchId1 = (batRes1.details as { batch: { id: string } }).batch.id
    expect(notifyChanged).toHaveBeenCalledTimes(7)

    // 8. diet_update_batch
    await callTool(tools, 'diet_update_batch', { id: batchId1, title: 'Morning Batch' }, tmpDir)
    expect(notifyChanged).toHaveBeenCalledTimes(8)

    // Failed deleteRecipe (blocked by in_progress batch) must NOT notify
    const blockedDel = await callTool(tools, 'diet_delete_recipe', { id: recipeId }, tmpDir)
    expect(blockedDel.isError).toBe(true)
    expect(notifyChanged).toHaveBeenCalledTimes(8)

    // 9. diet_complete_batch
    const compRes = await callTool(tools, 'diet_complete_batch', { id: batchId1 }, tmpDir)
    expect(compRes.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(9)

    // 10. diet_create_batch + diet_cancel_batch
    const batRes2 = await callTool(
      tools,
      'diet_create_batch',
      { title: 'Cancelled Batch', dishes: [{ recipeId, portions: 1 }] },
      tmpDir
    )
    const batchId2 = (batRes2.details as { batch: { id: string } }).batch.id
    expect(notifyChanged).toHaveBeenCalledTimes(10)

    const cancelRes = await callTool(tools, 'diet_cancel_batch', { id: batchId2 }, tmpDir)
    expect(cancelRes.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(11)

    // 11. diet_delete_recipe (allowed now since no in_progress batch references it)
    const delRec = await callTool(tools, 'diet_delete_recipe', { id: recipeId }, tmpDir)
    expect(delRec.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(12)

    // 12. diet_delete_inventory_item
    const delInv = await callTool(tools, 'diet_delete_inventory_item', { id: invId }, tmpDir)
    expect(delInv.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(13)

    // Verify list_batches filter and summary fields
    const doneBatches = await callTool(tools, 'diet_list_batches', { status: 'done' }, tmpDir)
    expect((doneBatches.details as { batches: Array<{ id: string; preparedAt: string | null }> }).batches).toHaveLength(1)
    expect((doneBatches.details as { batches: Array<{ preparedAt: string | null }> }).batches[0].preparedAt).toBeTruthy()
  })

  it('uses bridge.vaultPath when hosted and returns structured errors for invalid/ambiguous/unit-mismatch calls', async () => {
    const tools = registerTools()
    const bridgeVault = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-diet-bridge-'))
    try {
      const store = new DietStore(bridgeVault)
      store.addInventoryItem({
        label: 'Milk',
        brand: 'BrandA',
        quantity: 1,
        unit: 'l',
        macros: { protein: 3.4, carbs: 5, fat: 3.5 }
      })
      store.addInventoryItem({
        label: 'Milk',
        brand: 'BrandB',
        quantity: 500,
        unit: 'ml',
        macros: { protein: 3.4, carbs: 5, fat: 3.5 }
      })

      ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = {
        vaultPath: bridgeVault,
        getActiveContext: () => ({ tab: 'inventory', recipeId: null, batchId: null, regimeDate: null }),
        notifyChanged: vi.fn()
      }

      // Pass tmpDir as cwd; bridge.vaultPath should take precedence
      const listRes = await callTool(tools, 'diet_list_inventory', {}, tmpDir)
      expect((listRes.details as { count: number }).count).toBe(2)

      // Ambiguous restock
      const ambigRes = await callTool(
        tools,
        'diet_restock_inventory_item',
        { label: 'Milk', quantity: 500, unit: 'ml' },
        tmpDir
      )
      expect(ambigRes.isError).toBe(true)
      expect((ambigRes.details as { code: string; candidates: unknown[] }).code).toBe('EAMBIGUOUS_INVENTORY')
      expect((ambigRes.details as { candidates: unknown[] }).candidates).toHaveLength(2)

      // Unit mismatch restock
      const mismatchRes = await callTool(
        tools,
        'diet_restock_inventory_item',
        { label: 'Milk', brand: 'BrandA', quantity: 500, unit: 'g' },
        tmpDir
      )
      expect(mismatchRes.isError).toBe(true)
      expect((mismatchRes.details as { code: string; conflictingItems: unknown[] }).code).toBe('EUNIT_MISMATCH')
      expect((mismatchRes.details as { conflictingItems: unknown[] }).conflictingItems).toHaveLength(1)

      // Not found errors
      const missingRecipe = await callTool(tools, 'diet_get_recipe', { id: 'rcp-missing' }, tmpDir)
      expect(missingRecipe.isError).toBe(true)
      expect((missingRecipe.details as { code: string }).code).toBe('ENOTFOUND')

      const missingBatch = await callTool(tools, 'diet_get_batch', { id: 'bat-missing' }, tmpDir)
      expect(missingBatch.isError).toBe(true)
      expect((missingBatch.details as { code: string }).code).toBe('ENOTFOUND')
    } finally {
      fs.rmSync(bridgeVault, { recursive: true, force: true })
    }
  })

  it('supports attaching a recipe image from a vault-relative sourcePath', async () => {
    const tools = registerTools()
    const sourceFile = path.join(tmpDir, 'dish-photo.png')
    fs.writeFileSync(sourceFile, Buffer.from(TINY_PNG_BASE64, 'base64'))

    const recRes = await callTool(
      tools,
      'diet_create_recipe',
      { title: 'Salad', ingredients: [] },
      tmpDir
    )
    const recipeId = (recRes.details as { recipe: { id: string } }).recipe.id

    const attachRes = await callTool(
      tools,
      'diet_attach_recipe_image',
      { recipeId, sourcePath: 'dish-photo.png' },
      tmpDir
    )
    expect(attachRes.isError).toBeUndefined()
    expect(attachRes.details).toEqual({
      recipeId,
      imagePath: 'images/dish-photo.png',
      markdown: '![dish photo](images/dish-photo.png)'
    })
  })

  it('swallows notifyChanged errors so persisted write tool calls still succeed', async () => {
    const tools = registerTools()
    const notifyChanged = vi.fn(() => {
      throw new Error('host notification failed')
    })
    ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = {
      vaultPath: tmpDir,
      getActiveContext: () => ({ tab: 'inventory', recipeId: null, batchId: null, regimeDate: null }),
      notifyChanged
    }

    const addRes = await callTool(
      tools,
      'diet_add_inventory_item',
      {
        label: 'Greek Yogurt',
        quantity: 400,
        unit: 'g',
        macros: { protein: 10, carbs: 4, fat: 0 }
      },
      tmpDir
    )
    expect(addRes.isError).toBeUndefined()
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    const listRes = await callTool(tools, 'diet_list_inventory', {}, tmpDir)
    expect(listRes.isError).toBeUndefined()
    expect((listRes.details as { count: number; items: Array<{ label: string }> }).items).toEqual([
      expect.objectContaining({ label: 'Greek Yogurt', quantity: 400, unit: 'g' })
    ])
  })
})
