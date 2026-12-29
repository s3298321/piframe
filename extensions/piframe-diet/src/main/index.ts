/**
 * `piframe.main` backend entry for `piframe-diet`.
 *
 * Registers all `diet.*` RPC handlers backed by `DietStore` and exposes
 * `globalThis.__PIFRAME_DIET__` for the in-process Pi extension tools.
 */

import {
  EVENT_DIET_CHANGED,
  type AddInventoryItemInput,
  type AddRegimeEntryInput,
  type ConsumeRegimeEntryOptions,
  type CreateBatchInput,
  type CreateRecipeInput,
  type DietActiveContext,
  type DietGlobalBridge,
  type DietSnapshot,
  type DietTab,
  type PiframeMainContext,
  type RecipeIngredient,
  type RestockInventoryItemInput,
  type UpdateBatchInput,
  type UpdateInventoryItemInput,
  type UpdateRecipeInput,
  type UpdateRegimeEntryInput
} from '../shared/types'
import { isValidCalendarDate } from '../shared/regime-calc'
import { DietNotFoundError, DietStore, DietValidationError } from './store'

const VALID_DIET_TABS = new Set<DietTab>(['inventory', 'cookbook', 'batches', 'regime'])

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_DIET__: DietGlobalBridge | undefined
}

function emptySnapshot(): DietSnapshot {
  return {
    inventory: [],
    recipes: [],
    batches: [],
    batchPortionUsage: {},
    regimeDates: []
  }
}

function defaultActiveContext(): DietActiveContext {
  return {
    tab: 'inventory',
    recipeId: null,
    batchId: null,
    regimeDate: null
  }
}

function requireObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new DietValidationError(`Invalid parameters for "${methodName}": expected an object`)
  }
  return params as Record<string, unknown>
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DietValidationError(`Missing or invalid "${field}" parameter`)
  }
  return value
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new DietValidationError(`Invalid "${field}" parameter: expected string`)
  }
  return value
}

function optionalNullableId(obj: Record<string, unknown>, field: string): string | null {
  const value = obj[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new DietValidationError(`Invalid "${field}" parameter: expected string or null`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function optionalNullableCalendarDate(obj: Record<string, unknown>, field: string): string | null {
  const value = obj[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new DietValidationError(`Invalid "${field}" parameter: expected string or null`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!isValidCalendarDate(trimmed)) {
    throw new DietValidationError(
      `Invalid "${field}" parameter: expected a valid YYYY-MM-DD calendar date`
    )
  }
  return trimmed
}

function requireDietTab(obj: Record<string, unknown>, field: string): DietTab {
  const value = obj[field]
  if (typeof value !== 'string' || !VALID_DIET_TABS.has(value as DietTab)) {
    throw new DietValidationError(
      `Invalid "${field}" parameter: expected "inventory", "cookbook", "batches", or "regime"`
    )
  }
  return value as DietTab
}

/**
 * Activates the `piframe-diet` Electron main backend, registering all `diet.*` RPC
 * handlers and attaching the `globalThis.__PIFRAME_DIET__` bridge.
 */
export function activate(ctx: PiframeMainContext): () => void {
  const store = ctx.vaultPath ? new DietStore(ctx.vaultPath) : null
  let disposed = false
  let activeContext: DietActiveContext = defaultActiveContext()

  const emitChanged = (): void => {
    if (!disposed) {
      ctx.emit(EVENT_DIET_CHANGED)
    }
  }

  const requireStore = (): DietStore => {
    if (!store) {
      throw new Error('No vault is currently open.')
    }
    return store
  }

  const bridge: DietGlobalBridge = {
    vaultPath: ctx.vaultPath,
    getActiveContext: () => ({ ...activeContext }),
    notifyChanged: emitChanged
  }
  globalThis.__PIFRAME_DIET__ = bridge

  // ---------------------------------------------------------------------------
  // Snapshot & Read RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.getSnapshot', (): DietSnapshot => {
    if (!store) return emptySnapshot()
    return store.getSnapshot()
  })

  ctx.registerRpc('diet.getBatchDetail', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.getBatchDetail')
    const id = requireString(rec, 'id')
    const batch = activeStore.getBatch(id)
    if (!batch) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    return batch
  })

  ctx.registerRpc('diet.calculateRecipeMacros', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.calculateRecipeMacros')
    if (!Array.isArray(rec.ingredients)) {
      throw new DietValidationError('Field "ingredients" must be an array')
    }
    return activeStore.calculateRecipeMacros(rec.ingredients as RecipeIngredient[])
  })

  ctx.registerRpc('diet.readRecipeImage', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.readRecipeImage')
    const recipeId = requireString(rec, 'recipeId')
    const imagePath = requireString(rec, 'imagePath')
    return activeStore.readRecipeImage(recipeId, imagePath)
  })

  // ---------------------------------------------------------------------------
  // Inventory RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.addInventoryItem', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.addInventoryItem')
    const created = activeStore.addInventoryItem(rec as unknown as AddInventoryItemInput)
    emitChanged()
    return created
  })

  ctx.registerRpc('diet.updateInventoryItem', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.updateInventoryItem')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateInventoryItem(id, patch as UpdateInventoryItemInput)
    emitChanged()
    return updated
  })

  ctx.registerRpc('diet.restockInventoryItem', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.restockInventoryItem')
    const result = activeStore.restockInventoryItem(rec as unknown as RestockInventoryItemInput)
    emitChanged()
    return result
  })

  ctx.registerRpc('diet.deleteInventoryItem', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.deleteInventoryItem')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteInventoryItem(id)
    emitChanged()
    return result
  })

  // ---------------------------------------------------------------------------
  // Recipe & Recipe Image RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.createRecipe', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.createRecipe')
    const created = activeStore.createRecipe(rec as unknown as CreateRecipeInput)
    emitChanged()
    return created
  })

  ctx.registerRpc('diet.updateRecipe', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.updateRecipe')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateRecipe(id, patch as UpdateRecipeInput)
    emitChanged()
    return updated
  })

  ctx.registerRpc('diet.deleteRecipe', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.deleteRecipe')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteRecipe(id)
    if (activeContext.recipeId === id) {
      activeContext = { ...activeContext, recipeId: null }
    }
    emitChanged()
    return result
  })

  ctx.registerRpc('diet.addRecipeImage', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.addRecipeImage')
    const recipeId = requireString(rec, 'recipeId')
    const filename = requireString(rec, 'filename')
    const base64 = optionalString(rec, 'base64')
    const sourcePath = optionalString(rec, 'sourcePath')
    const result = activeStore.addRecipeImage(recipeId, { filename, base64, sourcePath })
    emitChanged()
    return result
  })

  ctx.registerRpc('diet.deleteRecipeImage', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.deleteRecipeImage')
    const recipeId = requireString(rec, 'recipeId')
    const imagePath = requireString(rec, 'imagePath')
    const result = activeStore.deleteRecipeImage(recipeId, imagePath)
    emitChanged()
    return result
  })

  // ---------------------------------------------------------------------------
  // Batch RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.createBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.createBatch')
    const created = activeStore.createBatch(rec as unknown as CreateBatchInput)
    emitChanged()
    return created
  })

  ctx.registerRpc('diet.updateBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.updateBatch')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateBatch(id, patch as UpdateBatchInput)
    emitChanged()
    return updated
  })

  ctx.registerRpc('diet.completeBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.completeBatch')
    const id = requireString(rec, 'id')
    const preparedAt = optionalString(rec, 'preparedAt')
    const completed = activeStore.completeBatch(
      id,
      preparedAt !== undefined ? { preparedAt } : undefined
    )
    emitChanged()
    return completed
  })

  ctx.registerRpc('diet.cancelBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.cancelBatch')
    const id = requireString(rec, 'id')
    const cancelled = activeStore.cancelBatch(id)
    emitChanged()
    return cancelled
  })

  ctx.registerRpc('diet.deleteBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.deleteBatch')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteBatch(id)
    if (activeContext.batchId === id) {
      activeContext = { ...activeContext, batchId: null }
    }
    emitChanged()
    return result
  })

  ctx.registerRpc('diet.duplicateBatch', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.duplicateBatch')
    const id = requireString(rec, 'id')
    const title = optionalString(rec, 'title')
    const duplicated = activeStore.duplicateBatch(id, title)
    emitChanged()
    return duplicated
  })

  // ---------------------------------------------------------------------------
  // Regime RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.getRegimeDay', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.getRegimeDay')
    const date = requireString(rec, 'date')
    return activeStore.getRegimeDay(date)
  })

  ctx.registerRpc('diet.addRegimeEntry', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.addRegimeEntry')
    const created = activeStore.addRegimeEntry(rec as unknown as AddRegimeEntryInput)
    emitChanged()
    return created
  })

  ctx.registerRpc('diet.updateRegimeEntry', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.updateRegimeEntry')
    const date = requireString(rec, 'date')
    const id = requireString(rec, 'id')
    const { date: _date, id: _id, ...patch } = rec
    const updated = activeStore.updateRegimeEntry(date, id, patch as UpdateRegimeEntryInput)
    emitChanged()
    return updated
  })

  ctx.registerRpc('diet.consumeRegimeEntry', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.consumeRegimeEntry')
    const date = requireString(rec, 'date')
    const id = requireString(rec, 'id')
    const consumedAt = optionalString(rec, 'consumedAt')
    const opts: ConsumeRegimeEntryOptions | undefined =
      consumedAt !== undefined ? { consumedAt } : undefined
    const consumed = activeStore.consumeRegimeEntry(date, id, opts)
    emitChanged()
    return consumed
  })

  ctx.registerRpc('diet.unconsumeRegimeEntry', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.unconsumeRegimeEntry')
    const date = requireString(rec, 'date')
    const id = requireString(rec, 'id')
    const planned = activeStore.unconsumeRegimeEntry(date, id)
    emitChanged()
    return planned
  })

  ctx.registerRpc('diet.deleteRegimeEntry', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'diet.deleteRegimeEntry')
    const date = requireString(rec, 'date')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteRegimeEntry(date, id)
    emitChanged()
    return result
  })

  // ---------------------------------------------------------------------------
  // Active Context RPC
  // ---------------------------------------------------------------------------

  ctx.registerRpc('diet.setActiveContext', (params): DietActiveContext => {
    const rec = requireObject(params, 'diet.setActiveContext')
    const tab = requireDietTab(rec, 'tab')
    const recipeId = optionalNullableId(rec, 'recipeId')
    const batchId = optionalNullableId(rec, 'batchId')
    const regimeDate = optionalNullableCalendarDate(rec, 'regimeDate')
    activeContext = { tab, recipeId, batchId, regimeDate }
    return { ...activeContext }
  })

  return () => {
    disposed = true
    activeContext = defaultActiveContext()
    if (globalThis.__PIFRAME_DIET__ === bridge) {
      delete globalThis.__PIFRAME_DIET__
    }
  }
}

export default activate
