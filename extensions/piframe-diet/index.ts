/**
 * Standard Pi extension entry for `piframe-diet`.
 *
 * Bundles `DietStore`, shared unit/macro/batch math, and `@piframe/navigation`
 * into a single zero-runtime-dependency ESM file (`dist/piframe/pi-extension.mjs`)
 * so it runs identically inside:
 * - `piframe` desktop app (live active context + UI refresh via `globalThis.__PIFRAME_DIET__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.pi/piframe-extension-data/piframe-diet/`)
 */

import path from 'node:path'
import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import {
  DietAmbiguousInventoryError,
  DietConflictError,
  DietInsufficientInventoryError,
  DietNotFoundError,
  DietStore,
  DietUnitMismatchError,
  DietValidationError
} from './src/main/store'
import type {
  AddInventoryItemInput,
  AddRegimeEntryInput,
  BatchDishPortionUsage,
  BatchRequirement,
  BatchRequirementStatus,
  BatchStatus,
  BatchWithRequirements,
  CreateBatchInput,
  CreateRecipeInput,
  DietGlobalBridge,
  DietNavigationPayload,
  DietTab,
  InventoryItem,
  RecipeIngredientSpec,
  RegimeEntryStatus,
  RestockInventoryItemInput,
  UpdateBatchInput,
  UpdateInventoryItemInput,
  UpdateRecipeInput,
  UpdateRegimeEntryInput
} from './src/shared/types'
import {
  canMakeRecipeNow
} from './src/shared/batch-calc'
import {
  batchDishUsageKey,
  formatLocalDate,
  isValidCalendarDate
} from './src/shared/regime-calc'
import {
  EPSILON,
  computeKcal,
  formatDisplayQuantity,
  getUnitFamily,
  normalizeLabel,
  roundQuantity
} from './src/shared/units'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

const VALID_DIET_TABS = new Set<DietTab>(['inventory', 'cookbook', 'batches', 'regime'])
const VALID_BATCH_STATUSES = new Set<BatchStatus>(['in_progress', 'done', 'cancelled'])
const VALID_REGIME_STATUSES = new Set<RegimeEntryStatus>(['planned', 'consumed'])

const MACROS_SCHEMA = {
  type: 'object',
  properties: {
    protein: { type: 'number', minimum: 0, description: 'Protein in grams (>= 0).' },
    carbs: { type: 'number', minimum: 0, description: 'Carbohydrates in grams (>= 0).' },
    fat: { type: 'number', minimum: 0, description: 'Fat in grams (>= 0).' }
  },
  required: ['protein', 'carbs', 'fat'],
  additionalProperties: false
}

const MACRO_BASIS_SCHEMA = {
  type: 'object',
  properties: {
    amount: { type: 'number', exclusiveMinimum: 0, description: 'Reference amount (> 0), e.g. 100 or 1.' },
    unit: { type: 'string', description: 'Reference unit, e.g. "g", "ml", "pcs".' }
  },
  required: ['amount', 'unit'],
  additionalProperties: false
}

const INGREDIENT_SPEC_SCHEMA = {
  type: 'object',
  properties: {
    label: { type: 'string', description: 'Ingredient label matching Inventory items (e.g. "Chicken Breast").' },
    brand: { type: 'string', description: 'Optional preferred brand.' },
    quantity: { type: 'number', exclusiveMinimum: 0, description: 'Quantity per 1 portion (> 0).' },
    unit: { type: 'string', description: 'Unit string (e.g. "g", "kg", "ml", "tbsp", "pcs").' },
    macros: MACROS_SCHEMA,
    macroBasis: MACRO_BASIS_SCHEMA
  },
  required: ['label', 'quantity', 'unit'],
  additionalProperties: false
}

const RECIPE_INGREDIENT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Optional stable ingredient ID ("ing-...").' },
    primary: INGREDIENT_SPEC_SCHEMA,
    alternative: INGREDIENT_SPEC_SCHEMA,
    notes: { type: 'string', description: 'Optional prep note (e.g. "finely diced").' }
  },
  required: ['primary'],
  additionalProperties: false
}

const INGREDIENT_CHOICES_SCHEMA = {
  type: 'object',
  description: 'Map of RecipeIngredient.id to "primary" or "alternative".',
  additionalProperties: { type: 'string', enum: ['primary', 'alternative'] }
}

const BATCH_DISH_SCHEMA = {
  type: 'object',
  properties: {
    dishId: { type: 'string', description: 'Optional stable dish ID ("dsh-...").' },
    recipeId: { type: 'string', description: 'Recipe ID ("rcp-...").' },
    portions: { type: 'number', exclusiveMinimum: 0, description: 'Number of portions (> 0; fractional allowed).' },
    multiplier: {
      type: 'number',
      exclusiveMinimum: 0,
      description: 'Optional recipe portion multiplier (> 0, default 1, e.g. 1.1).'
    },
    ingredientChoices: INGREDIENT_CHOICES_SCHEMA
  },
  required: ['recipeId', 'portions'],
  additionalProperties: false
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
} as const

function getDietBridge(): DietGlobalBridge | undefined {
  return (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
}

function resolveVaultPath(ctx?: PiToolContext): string {
  const bridge = getDietBridge()
  if (typeof bridge?.vaultPath === 'string' && bridge.vaultPath.trim().length > 0) {
    return bridge.vaultPath
  }
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd
  }
  return process.cwd()
}

function createStore(ctx?: PiToolContext): DietStore {
  return new DietStore(resolveVaultPath(ctx))
}

function notifyDietChanged(): void {
  const bridge = getDietBridge()
  if (typeof bridge?.notifyChanged === 'function') {
    try {
      bridge.notifyChanged()
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DietValidationError('Tool parameters must be an object')
  }
  return value as Record<string, unknown>
}

function jsonResult<TDetails>(details: TDetails): PiToolResult<TDetails> {
  return {
    content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
    details
  }
}

function errorResult(err: unknown): PiToolResult<Record<string, unknown>> {
  if (err instanceof DietInsufficientInventoryError) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code,
      emptyBatch: err.emptyBatch,
      missingRecipeIds: err.missingRecipeIds,
      shortfalls: err.shortfalls
    }
    return {
      content: [{ type: 'text', text: `${err.message}\n${JSON.stringify(details, null, 2)}` }],
      details,
      isError: true
    }
  }
  if (err instanceof DietAmbiguousInventoryError) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code,
      candidates: err.candidates
    }
    return {
      content: [{ type: 'text', text: `${err.message}\n${JSON.stringify(details, null, 2)}` }],
      details,
      isError: true
    }
  }
  if (err instanceof DietUnitMismatchError) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code,
      requestedUnit: err.requestedUnit,
      conflictingItems: err.conflictingItems
    }
    return {
      content: [{ type: 'text', text: `${err.message}\n${JSON.stringify(details, null, 2)}` }],
      details,
      isError: true
    }
  }
  if (
    err instanceof DietNotFoundError ||
    err instanceof DietValidationError ||
    err instanceof DietConflictError
  ) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code
    }
    return {
      content: [{ type: 'text', text: err.message }],
      details,
      isError: true
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

function wrapTool<TParams = Record<string, unknown>, TDetails = unknown>(config: {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, unknown>
  annotations: NonNullable<PiToolDefinition['annotations']>
  handler: (params: TParams, ctx: PiToolContext) => TDetails
}): PiToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    promptSnippet: config.promptSnippet,
    parameters: config.parameters,
    annotations: { ...config.annotations },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return jsonResult(config.handler(params, ctx))
      } catch (err) {
        return errorResult(err) as unknown as PiToolResult<TDetails>
      }
    }
  }
}

interface IngredientSpecAvailability {
  status: BatchRequirementStatus
  requiredQuantity: number
  requiredUnit: string
  availableQuantity: number
  availableUnit: string
  missingQuantity: number
  missingUnit: string
  incompatibleItems: Array<{
    id: string
    label: string
    brand: string
    quantity: number
    unit: string
  }>
}

function computeSpecAvailability(
  spec: RecipeIngredientSpec,
  inventory: readonly InventoryItem[]
): IngredientSpecAvailability {
  const targetInfo = getUnitFamily(spec.unit)
  const normLabel = normalizeLabel(spec.label)
  const requiredBase = spec.quantity * targetInfo.toBaseFactor
  let totalStockBase = 0
  const incompatibleItems: IngredientSpecAvailability['incompatibleItems'] = []

  for (const item of inventory) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue
    if (normalizeLabel(item.label) !== normLabel) continue
    const itemInfo = getUnitFamily(item.unit)
    if (itemInfo.family === targetInfo.family) {
      totalStockBase += item.quantity * itemInfo.toBaseFactor
    } else {
      incompatibleItems.push({
        id: item.id,
        label: item.label,
        brand: item.brand,
        quantity: item.quantity,
        unit: item.unit
      })
    }
  }

  const missingBase = Math.max(0, requiredBase - totalStockBase)
  const isCovered = missingBase <= EPSILON
  let status: BatchRequirementStatus
  if (isCovered) {
    status = 'available'
  } else if (incompatibleItems.length > 0) {
    status = 'unit_mismatch'
  } else if (totalStockBase > EPSILON) {
    status = 'partial'
  } else {
    status = 'missing'
  }

  const reqDisplay = formatDisplayQuantity(requiredBase, targetInfo.family, targetInfo.baseUnit)
  const availDisplay = formatDisplayQuantity(totalStockBase, targetInfo.family, targetInfo.baseUnit)
  const missDisplay = formatDisplayQuantity(isCovered ? 0 : missingBase, targetInfo.family, targetInfo.baseUnit)

  return {
    status,
    requiredQuantity: reqDisplay.quantity,
    requiredUnit: reqDisplay.unit,
    availableQuantity: availDisplay.quantity,
    availableUnit: availDisplay.unit,
    missingQuantity: missDisplay.quantity,
    missingUnit: missDisplay.unit,
    incompatibleItems
  }
}

function summarizePortionUsage(usage: BatchDishPortionUsage) {
  return {
    consumedPortions: usage.consumedPortions,
    plannedPortions: usage.plannedPortions,
    remainingForConsumption: usage.remainingForConsumption,
    remainingUnallocated: usage.remainingUnallocated
  }
}

function formatBatchResponse(
  wrapped: BatchWithRequirements,
  portionUsageMap?: Record<string, BatchDishPortionUsage>
): Record<string, unknown> {
  const { batch, requirements } = wrapped
  const enrichedDishes = batch.dishes.map((dish) => {
    const usage =
      portionUsageMap && (batch.status === 'done' || batch.status === 'in_progress')
        ? portionUsageMap[batchDishUsageKey(batch.id, dish.dishId)]
        : undefined
    return {
      ...dish,
      multiplier: usage?.multiplier ?? dish.multiplier ?? 1,
      ...(usage ? { portionUsage: summarizePortionUsage(usage) } : {})
    }
  })
  const formattedBatch = {
    ...batch,
    dishes: enrichedDishes,
    ...(batch.completedSnapshot
      ? {
          completedSnapshot: {
            ...batch.completedSnapshot,
            dishes: batch.completedSnapshot.dishes.map((dish) => ({
              ...dish,
              multiplier: dish.multiplier ?? 1
            }))
          }
        }
      : {})
  }
  if (requirements) {
    const shoppingList: BatchRequirement[] = requirements.requirements.filter(
      (req) => req.status !== 'available'
    )
    return {
      batch: formattedBatch,
      requirements,
      shoppingList,
      canComplete: requirements.canComplete,
      totalMacros: requirements.totalMacros,
      kcal: computeKcal(requirements.totalMacros)
    }
  }
  if (formattedBatch.status === 'done' && formattedBatch.completedSnapshot) {
    return {
      batch: formattedBatch,
      completedSnapshot: formattedBatch.completedSnapshot,
      totalMacros: formattedBatch.completedSnapshot.totalMacros,
      kcal: computeKcal(formattedBatch.completedSnapshot.totalMacros)
    }
  }
  return {
    batch: formattedBatch,
    requirements: null
  }
}

function withKcal(item: InventoryItem): InventoryItem & { kcal: number } {
  return {
    ...item,
    kcal: computeKcal(item.macros)
  }
}

function optionalStringParam(rec: Record<string, unknown>, field: string): string | undefined {
  const val = rec[field]
  if (val === undefined) return undefined
  if (typeof val !== 'string') {
    throw new DietValidationError(`Field "${field}" must be a string`)
  }
  return val
}

function requireStringParam(rec: Record<string, unknown>, field: string): string {
  const val = rec[field]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new DietValidationError(`Field "${field}" must be a non-empty string`)
  }
  return val
}

function createNavigateTool(): PiToolDefinition {
  return createWorkspaceNavigationTool<
    Record<string, unknown>,
    'navigate',
    DietNavigationPayload,
    DietNavigationPayload
  >({
    name: 'diet_navigate',
    label: 'Navigate Diet Workspace',
    description:
      'Open the Diet workspace in piframe and switch to a tab (inventory, cookbook, batches, regime), optionally selecting a recipe, batch, or Regime date.',
    promptSnippet: 'Open the Diet workspace to a specific tab, recipe, batch, or Regime date',
    parameters: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['inventory', 'cookbook', 'batches', 'regime'],
          description: 'Target tab in the Diet workspace.'
        },
        recipeId: {
          type: ['string', 'null'],
          description: 'Optional recipe ID ("rcp-...") to select in Cookbook, or null to clear.'
        },
        batchId: {
          type: ['string', 'null'],
          description: 'Optional batch ID ("bat-...") to select in Batches, or null to clear.'
        },
        date: {
          type: 'string',
          description: 'Optional calendar date ("YYYY-MM-DD") to display in the Regime tab.'
        }
      },
      additionalProperties: false
    },
    extensionId: 'piframe-diet',
    workspaceId: 'diet',
    extensionLabel: 'Diet',
    prepare(params, ctx) {
      try {
        const rec = asRecord(params ?? {})
        const rawTab = rec.tab
        let tab: DietTab | undefined
        if (rawTab !== undefined) {
          if (typeof rawTab !== 'string' || !VALID_DIET_TABS.has(rawTab as DietTab)) {
            const error =
              'Invalid "tab" parameter: expected "inventory", "cookbook", "batches", or "regime".'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          tab = rawTab as DietTab
        }

        let date: string | undefined
        if (rec.date !== undefined) {
          if (typeof rec.date !== 'string' || !isValidCalendarDate(rec.date)) {
            const error = 'Invalid "date" parameter: expected a valid YYYY-MM-DD calendar date.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          date = rec.date
        }

        const store = createStore(ctx)

        let recipeId: string | null | undefined
        if (rec.recipeId === null) {
          recipeId = null
        } else if (rec.recipeId !== undefined) {
          if (typeof rec.recipeId !== 'string' || rec.recipeId.trim().length === 0) {
            const error = 'Invalid "recipeId" parameter: expected a non-empty string or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const trimmed = rec.recipeId.trim()
          const found = store.getRecipe(trimmed)
          if (!found) {
            const error = `Recipe not found: "${trimmed}"`
            return { error, details: { error, code: 'ENOTFOUND' } }
          }
          recipeId = found.id
        }

        let batchId: string | null | undefined
        if (rec.batchId === null) {
          batchId = null
        } else if (rec.batchId !== undefined) {
          if (typeof rec.batchId !== 'string' || rec.batchId.trim().length === 0) {
            const error = 'Invalid "batchId" parameter: expected a non-empty string or null.'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          const trimmed = rec.batchId.trim()
          const found = store.getBatch(trimmed)
          if (!found) {
            const error = `Batch not found: "${trimmed}"`
            return { error, details: { error, code: 'ENOTFOUND' } }
          }
          batchId = found.batch.id
        }

        if (tab === undefined) {
          if (typeof recipeId === 'string' && typeof batchId !== 'string') {
            tab = 'cookbook'
          } else if (typeof batchId === 'string' && typeof recipeId !== 'string') {
            tab = 'batches'
          } else if (date !== undefined && typeof recipeId !== 'string' && typeof batchId !== 'string') {
            tab = 'regime'
          }
        }

        const payload: DietNavigationPayload = {}
        if (tab !== undefined) payload.tab = tab
        if (recipeId !== undefined) payload.recipeId = recipeId
        if (batchId !== undefined) payload.batchId = batchId
        if (date !== undefined) payload.date = date

        return {
          action: 'navigate',
          payload,
          summary: `Navigated Diet workspace${tab ? ` to ${tab}` : ''}${typeof recipeId === 'string' ? ` (recipe ${recipeId})` : ''}${typeof batchId === 'string' ? ` (batch ${batchId})` : ''}${date ? ` (date ${date})` : ''}.`,
          details: payload
        }
      } catch (err) {
        const res = errorResult(err)
        return {
          error: res.content[0].text,
          details: res.details
        }
      }
    }
  })
}

export function createDietTools(): PiToolDefinition[] {
  return [
    // -------------------------------------------------------------------------
    // Read Tools (9)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_get_active_context',
      label: 'Get Active Diet Context',
      description:
        'Return the active tab (inventory, cookbook, batches, regime), selected recipeId, selected batchId, and active regimeDate in piframe, or { mode: "cli" } when running outside piframe.',
      promptSnippet: 'Inspect which Diet tab, recipe, batch, or Regime date the user currently has open',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler() {
        const bridge = getDietBridge()
        if (!bridge || !bridge.vaultPath || typeof bridge.getActiveContext !== 'function') {
          return { mode: 'cli' as const }
        }
        const active = bridge.getActiveContext()
        return {
          mode: 'piframe' as const,
          tab: active.tab,
          recipeId: active.recipeId,
          batchId: active.batchId,
          regimeDate: active.regimeDate
        }
      }
    }),

    wrapTool({
      name: 'diet_list_inventory',
      label: 'List Diet Inventory',
      description:
        'List kitchen inventory items with optional search query, inStockOnly, and exact label filters. Includes derived kcal per macroBasis.',
      promptSnippet: 'Check current kitchen inventory items, quantities, brands, and macros',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Case-insensitive substring filter across label, brand, and notes.' },
          inStockOnly: { type: 'boolean', description: 'When true, exclude items with quantity 0.' },
          label: { type: 'string', description: 'Exact normalized ingredient label filter.' }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const query = optionalStringParam(rec, 'query')
        const label = optionalStringParam(rec, 'label')
        const inStockOnly = rec.inStockOnly === true
        const items = store
          .listInventory({
            ...(query !== undefined ? { query } : {}),
            ...(label !== undefined ? { label } : {}),
            ...(inStockOnly ? { inStockOnly: true } : {})
          })
          .map(withKcal)
        return { count: items.length, items }
      }
    }),

    wrapTool({
      name: 'diet_list_recipes',
      label: 'List Cookbook Recipes',
      description:
        'List cookbook recipe summaries (id, title, tags, macrosPerPortion, kcal, ingredientCount, imageCount, canMakeNow). Supports query, tag, and canMakeNow filters.',
      promptSnippet: 'Browse recipes or find what can be cooked now from current inventory',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search across title, tags, ingredients, and instructions.' },
          tag: { type: 'string', description: 'Filter by exact tag (case-insensitive).' },
          canMakeNow: { type: 'boolean', description: 'When true, return only recipes makeable for 1 portion right now.' }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const query = optionalStringParam(rec, 'query')
        const tag = optionalStringParam(rec, 'tag')
        const canMakeNowFilter = rec.canMakeNow === true
        const inventory = store.listInventory()
        const recipes = store
          .listRecipes({
            ...(query !== undefined ? { query } : {}),
            ...(tag !== undefined ? { tag } : {}),
            ...(canMakeNowFilter ? { canMakeNow: true } : {})
          })
          .map((recipe) => ({
            id: recipe.id,
            title: recipe.title,
            tags: recipe.tags,
            ...(recipe.servingsNote !== undefined ? { servingsNote: recipe.servingsNote } : {}),
            ...(recipe.prepMinutes !== undefined ? { prepMinutes: recipe.prepMinutes } : {}),
            ...(recipe.cookMinutes !== undefined ? { cookMinutes: recipe.cookMinutes } : {}),
            macrosPerPortion: recipe.macrosPerPortion,
            kcal: computeKcal(recipe.macrosPerPortion),
            macrosAutoCalculated: recipe.macrosAutoCalculated,
            ingredientCount: recipe.ingredients.length,
            imageCount: recipe.images.length,
            canMakeNow: canMakeRecipeNow(recipe, inventory, 1)
          }))
        return { count: recipes.length, recipes }
      }
    }),

    wrapTool({
      name: 'diet_get_recipe',
      label: 'Get Cookbook Recipe',
      description:
        'Read a full recipe by ID including metadata, ingredients and alternatives, live inventory availability per ingredient (1 portion), macrosPerPortion, Markdown instructions, and images.',
      promptSnippet: 'Read full recipe details, instructions, and live ingredient availability',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Recipe ID ("rcp-...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const recipe = store.getRecipe(id)
        if (!recipe) {
          throw new DietNotFoundError(`Recipe not found: "${id}"`)
        }
        const inventory = store.listInventory()
        const availability = recipe.ingredients.map((ingredient) => ({
          ingredientId: ingredient.id,
          label: ingredient.primary.label,
          primary: computeSpecAvailability(ingredient.primary, inventory),
          ...(ingredient.alternative
            ? { alternative: computeSpecAvailability(ingredient.alternative, inventory) }
            : {})
        }))
        return {
          recipe: {
            ...recipe,
            kcal: computeKcal(recipe.macrosPerPortion)
          },
          canMakeNow: canMakeRecipeNow(recipe, inventory, 1),
          availability
        }
      }
    }),

    wrapTool({
      name: 'diet_list_batches',
      label: 'List Cooking Batches',
      description:
        'List cooking batches with optional status filter (in_progress, done, cancelled), including per-dish multiplier and portionUsage (for done/in_progress batches), total portions, canComplete (for in_progress), and preparedAt (for done).',
      promptSnippet: 'List meal-prep batches, their multipliers, portion usage, and completion status',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['in_progress', 'done', 'cancelled'],
            description: 'Optional batch status filter.'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const rawStatus = rec.status
        let status: BatchStatus | undefined
        if (rawStatus !== undefined) {
          if (typeof rawStatus !== 'string' || !VALID_BATCH_STATUSES.has(rawStatus as BatchStatus)) {
            throw new DietValidationError(
              'Field "status" must be "in_progress", "done", or "cancelled"'
            )
          }
          status = rawStatus as BatchStatus
        }
        const store = createStore(ctx)
        const portionUsageMap = store.getBatchPortionUsage()
        const batches = store
          .listBatches(status !== undefined ? { status } : undefined)
          .map(({ batch, requirements }) => {
            const totalMacros = requirements
              ? requirements.totalMacros
              : batch.completedSnapshot?.totalMacros
            const totalPortions = requirements
              ? requirements.totalPortions
              : batch.completedSnapshot
                ? batch.completedSnapshot.totalPortions
                : roundQuantity(batch.dishes.reduce((sum, dish) => sum + dish.portions, 0))
            const dishes = batch.dishes.map((dish) => {
              const usage =
                batch.status === 'done' || batch.status === 'in_progress'
                  ? portionUsageMap[batchDishUsageKey(batch.id, dish.dishId)]
                  : undefined
              return {
                dishId: dish.dishId,
                recipeId: dish.recipeId,
                portions: dish.portions,
                multiplier: usage?.multiplier ?? dish.multiplier ?? 1,
                ...(usage ? { portionUsage: summarizePortionUsage(usage) } : {})
              }
            })
            return {
              id: batch.id,
              title: batch.title,
              status: batch.status,
              dishCount: batch.dishes.length,
              dishes,
              totalPortions,
              ...(totalMacros !== undefined
                ? { totalMacros, kcal: computeKcal(totalMacros) }
                : {}),
              ...(requirements ? { canComplete: requirements.canComplete } : {}),
              preparedAt: batch.preparedAt,
              cancelledAt: batch.cancelledAt,
              createdAt: batch.createdAt,
              updatedAt: batch.updatedAt
            }
          })
        return { count: batches.length, batches }
      }
    }),

    wrapTool({
      name: 'diet_get_batch',
      label: 'Get Cooking Batch',
      description:
        'Read full batch detail by ID, including per-dish multiplier and portionUsage (for done/in_progress batches). For in_progress batches, returns live requirements, shopping list, total macros, and canComplete. For done batches, returns the immutable completedSnapshot.',
      promptSnippet: 'Inspect a batch, its grocery shortfalls, multipliers, portion usage, or frozen snapshot',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Batch ID ("bat-...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const wrapped = store.getBatch(id)
        if (!wrapped) {
          throw new DietNotFoundError(`Batch not found: "${id}"`)
        }
        return formatBatchResponse(wrapped, store.getBatchPortionUsage())
      }
    }),

    wrapTool({
      name: 'diet_get_regime_day',
      label: 'Get Regime Day',
      description:
        'Return all planned and consumed Regime meal entries, blockers, shortfalls, and consumed/planned/full-day/slot macro totals for a calendar date (defaults to local today YYYY-MM-DD).',
      promptSnippet: 'Inspect planned and eaten meals and macro totals for a day',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Optional calendar date ("YYYY-MM-DD"). Defaults to local today.'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const date = optionalStringParam(rec, 'date') ?? formatLocalDate()
        const store = createStore(ctx)
        return store.getRegimeDay(date)
      }
    }),

    wrapTool({
      name: 'diet_list_regime_range',
      label: 'List Regime Range',
      description:
        'Return Regime day views for dates with entries between startDate and endDate inclusive (YYYY-MM-DD), optionally filtered by status (planned or consumed).',
      promptSnippet: 'Review meal plans or consumption logs across a date range',
      parameters: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'Start calendar date ("YYYY-MM-DD", inclusive).' },
          endDate: { type: 'string', description: 'End calendar date ("YYYY-MM-DD", inclusive).' },
          status: {
            type: 'string',
            enum: ['planned', 'consumed'],
            description: 'Optional entry status filter.'
          }
        },
        required: ['startDate', 'endDate'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const startDate = requireStringParam(rec, 'startDate')
        const endDate = requireStringParam(rec, 'endDate')
        const rawStatus = rec.status
        let status: RegimeEntryStatus | undefined
        if (rawStatus !== undefined) {
          if (
            typeof rawStatus !== 'string' ||
            !VALID_REGIME_STATUSES.has(rawStatus as RegimeEntryStatus)
          ) {
            throw new DietValidationError('Field "status" must be "planned" or "consumed"')
          }
          status = rawStatus as RegimeEntryStatus
        }
        const store = createStore(ctx)
        const days = store.listRegimeRange(startDate, endDate, status)
        return {
          startDate,
          endDate,
          ...(status !== undefined ? { status } : {}),
          dayCount: days.length,
          days
        }
      }
    }),

    wrapTool({
      name: 'diet_list_available_batch_portions',
      label: 'List Available Batch Portions',
      description:
        'List batch dishes that still have unallocated portions available to plan or log in Regime (including baked-in multiplier and macrosPerPortion). Set includeInProgress: false to show only ready (done) batches.',
      promptSnippet: 'Check leftover portions from cooked or in-progress batches before planning meals',
      parameters: {
        type: 'object',
        properties: {
          includeInProgress: {
            type: 'boolean',
            description: 'Include in_progress batch dishes for planning ahead (default true).'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const includeInProgress = rec.includeInProgress !== false
        const store = createStore(ctx)
        const usageMap = store.getBatchPortionUsage()
        const items = Object.values(usageMap)
          .filter((usage) => {
            if (usage.remainingUnallocated <= EPSILON) return false
            if (usage.batchStatus === 'done') return true
            return includeInProgress && usage.batchStatus === 'in_progress'
          })
          .sort((a, b) => {
            if (a.batchStatus !== b.batchStatus) {
              return a.batchStatus === 'done' ? -1 : 1
            }
            const titleCmp = a.batchTitle.localeCompare(b.batchTitle)
            if (titleCmp !== 0) return titleCmp
            return a.recipeTitle.localeCompare(b.recipeTitle)
          })
        return { count: items.length, items }
      }
    }),

    // -------------------------------------------------------------------------
    // Inventory Write Tools (4)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_add_inventory_item',
      label: 'Add Inventory Item',
      description:
        'Add a new ingredient item to kitchen inventory with label, optional brand, quantity, unit, macros per macroBasis (auto-defaulted by unit family), and optional notes.',
      promptSnippet: 'Add a new grocery item and its nutrition macros to kitchen inventory',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Ingredient display label (e.g. "Chicken Breast").' },
          brand: { type: 'string', description: 'Optional brand name.' },
          quantity: { type: 'number', minimum: 0, description: 'Current stock quantity (>= 0).' },
          unit: { type: 'string', description: 'Unit string (e.g. "g", "kg", "ml", "l", "pcs").' },
          macros: MACROS_SCHEMA,
          macroBasis: MACRO_BASIS_SCHEMA,
          notes: { type: 'string', description: 'Optional notes.' }
        },
        required: ['label', 'quantity', 'unit', 'macros'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const created = store.addInventoryItem(rec as unknown as AddInventoryItemInput)
        notifyDietChanged()
        return { item: withKcal(created) }
      }
    }),

    wrapTool({
      name: 'diet_update_inventory_item',
      label: 'Update Inventory Item',
      description:
        'Partially update an existing inventory item by ID (label, brand, quantity, unit, macros, macroBasis, notes, optional expectedUpdatedAt).',
      promptSnippet: 'Edit quantity, macros, brand, or notes of an inventory item',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Inventory item ID ("inv-...").' },
          label: { type: 'string' },
          brand: { type: 'string' },
          quantity: { type: 'number', minimum: 0 },
          unit: { type: 'string' },
          macros: MACROS_SCHEMA,
          macroBasis: MACRO_BASIS_SCHEMA,
          notes: { type: ['string', 'null'] },
          expectedUpdatedAt: { type: 'string' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const { id: _id, ...patch } = rec
        const store = createStore(ctx)
        const updated = store.updateInventoryItem(id, patch as UpdateInventoryItemInput)
        notifyDietChanged()
        return { item: withKcal(updated) }
      }
    }),

    wrapTool({
      name: 'diet_restock_inventory_item',
      label: 'Restock Inventory Item',
      description:
        'Add a positive quantity (with compatible unit conversion) to an existing inventory item matched by id or (label, optional brand), or create a new item when none matches and macros are provided.',
      promptSnippet: 'Top up inventory after grocery shopping or create a newly bought item',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Exact inventory item ID to top up.' },
          label: { type: 'string', description: 'Ingredient label (used when id is omitted).' },
          brand: { type: 'string', description: 'Optional brand to disambiguate or assign.' },
          quantity: { type: 'number', exclusiveMinimum: 0, description: 'Positive quantity to add (> 0).' },
          unit: { type: 'string', description: 'Unit of the added quantity.' },
          macros: MACROS_SCHEMA,
          macroBasis: MACRO_BASIS_SCHEMA,
          notes: { type: 'string' }
        },
        required: ['quantity', 'unit'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const result = store.restockInventoryItem(rec as unknown as RestockInventoryItemInput)
        notifyDietChanged()
        return {
          ...result,
          item: withKcal(result.item)
        }
      }
    }),

    wrapTool({
      name: 'diet_delete_inventory_item',
      label: 'Delete Inventory Item',
      description: 'Permanently delete an inventory item by ID.',
      promptSnippet: 'Remove an item from kitchen inventory',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Inventory item ID ("inv-...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const result = store.deleteInventoryItem(id)
        notifyDietChanged()
        return result
      }
    }),

    // -------------------------------------------------------------------------
    // Cookbook Write Tools (4)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_create_recipe',
      label: 'Create Cookbook Recipe',
      description:
        'Create a new Markdown cookbook recipe with frontmatter metadata, per-portion ingredients (each with optional alternative), macrosPerPortion (or autoCalculateMacros: true), and instructions.',
      promptSnippet: 'Add a new recipe to the cookbook',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Recipe title.' },
          ingredients: {
            type: 'array',
            items: RECIPE_INGREDIENT_SCHEMA,
            description: 'Per-portion ingredients (with optional alternatives).'
          },
          instructions: { type: 'string', description: 'Markdown instructions body.' },
          tags: { type: 'array', items: { type: 'string' } },
          servingsNote: { type: 'string', description: 'Human description of 1 portion.' },
          prepMinutes: { type: 'number', minimum: 0 },
          cookMinutes: { type: 'number', minimum: 0 },
          macrosPerPortion: MACROS_SCHEMA,
          autoCalculateMacros: {
            type: 'boolean',
            description: 'When true, compute macrosPerPortion from inline ingredient macros and current Inventory.'
          }
        },
        required: ['title', 'ingredients'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const created = store.createRecipe(rec as unknown as CreateRecipeInput)
        const unmatchedIngredients =
          rec.autoCalculateMacros === true
            ? store.calculateRecipeMacros(created.ingredients).unmatchedIngredients
            : undefined
        notifyDietChanged()
        return {
          recipe: {
            ...created,
            kcal: computeKcal(created.macrosPerPortion)
          },
          ...(unmatchedIngredients !== undefined ? { unmatchedIngredients } : {})
        }
      }
    }),

    wrapTool({
      name: 'diet_update_recipe',
      label: 'Update Cookbook Recipe',
      description:
        'Partially update an existing recipe by ID (title, tags, timings, servingsNote, ingredients, macrosPerPortion, autoCalculateMacros, instructions, expectedUpdatedAt).',
      promptSnippet: 'Edit an existing cookbook recipe',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Recipe ID ("rcp-...").' },
          title: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          servingsNote: { type: ['string', 'null'] },
          prepMinutes: { type: ['number', 'null'], minimum: 0 },
          cookMinutes: { type: ['number', 'null'], minimum: 0 },
          ingredients: { type: 'array', items: RECIPE_INGREDIENT_SCHEMA },
          macrosPerPortion: MACROS_SCHEMA,
          autoCalculateMacros: { type: 'boolean' },
          instructions: { type: 'string' },
          expectedUpdatedAt: { type: 'string' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const { id: _id, ...patch } = rec
        const store = createStore(ctx)
        const updated = store.updateRecipe(id, patch as UpdateRecipeInput)
        const unmatchedIngredients =
          rec.autoCalculateMacros === true
            ? store.calculateRecipeMacros(updated.ingredients).unmatchedIngredients
            : undefined
        notifyDietChanged()
        return {
          recipe: {
            ...updated,
            kcal: computeKcal(updated.macrosPerPortion)
          },
          ...(unmatchedIngredients !== undefined ? { unmatchedIngredients } : {})
        }
      }
    }),

    wrapTool({
      name: 'diet_delete_recipe',
      label: 'Delete Cookbook Recipe',
      description:
        'Delete a cookbook recipe folder by ID. Fails if the recipe is referenced by any in_progress batch.',
      promptSnippet: 'Delete a recipe from the cookbook',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Recipe ID ("rcp-...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const result = store.deleteRecipe(id)
        notifyDietChanged()
        return result
      }
    }),

    wrapTool({
      name: 'diet_attach_recipe_image',
      label: 'Attach Recipe Image',
      description:
        'Copy a local vault image (sourcePath) or decode base64 image data into the recipe images/ folder and return the Markdown snippet ![alt](images/<filename>).',
      promptSnippet: 'Attach a photo to a cookbook recipe',
      parameters: {
        type: 'object',
        properties: {
          recipeId: { type: 'string', description: 'Target recipe ID ("rcp-...").' },
          filename: {
            type: 'string',
            description: 'Target filename with extension (.png, .jpg, .jpeg, .webp, .gif). Optional when sourcePath is provided.'
          },
          sourcePath: {
            type: 'string',
            description: 'Vault-relative (or in-vault absolute) path to a source image file.'
          },
          base64: {
            type: 'string',
            description: 'Base64-encoded image bytes (or image data URL).'
          }
        },
        required: ['recipeId'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const recipeId = requireStringParam(rec, 'recipeId')
        const sourcePath = optionalStringParam(rec, 'sourcePath')
        const base64 = optionalStringParam(rec, 'base64')
        const rawFilename = optionalStringParam(rec, 'filename')
        const filename =
          rawFilename !== undefined && rawFilename.trim().length > 0
            ? rawFilename
            : sourcePath !== undefined && sourcePath.trim().length > 0
              ? path.basename(sourcePath.trim())
              : ''
        if (filename.length === 0) {
          throw new DietValidationError(
            'Field "filename" is required when attaching an image without sourcePath'
          )
        }
        const store = createStore(ctx)
        const result = store.addRecipeImage(recipeId, { filename, sourcePath, base64 })
        notifyDietChanged()
        return {
          recipeId,
          ...result
        }
      }
    }),

    // -------------------------------------------------------------------------
    // Batch Write Tools (4)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_create_batch',
      label: 'Create Cooking Batch',
      description:
        'Create an in_progress meal-prep batch with dishes, portions, and optional per-dish multiplier (default 1), applying smart defaults for ingredient alternatives, and return live requirements and shopping list.',
      promptSnippet: 'Plan a new meal-prep batch and compute grocery shortfalls',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Batch title (e.g. "Sunday Meal Prep").' },
          notes: { type: 'string', description: 'Optional batch notes.' },
          dishes: {
            type: 'array',
            items: BATCH_DISH_SCHEMA,
            description: 'Dishes (recipes + portions + optional multiplier + optional ingredientChoices).'
          }
        },
        required: ['title'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const created = store.createBatch(rec as unknown as CreateBatchInput)
        notifyDietChanged()
        return formatBatchResponse(created)
      }
    }),

    wrapTool({
      name: 'diet_update_batch',
      label: 'Update Cooking Batch',
      description:
        'Modify an in_progress batch (title, notes, replace dishes, addDishes, removeDishIds, updateDishes portions, multiplier, or ingredientChoices). Rejects done or cancelled batches.',
      promptSnippet: 'Adjust dishes, portions, multipliers, or ingredient substitutions in an active batch',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Batch ID ("bat-...").' },
          title: { type: 'string' },
          notes: { type: ['string', 'null'] },
          dishes: { type: 'array', items: BATCH_DISH_SCHEMA },
          addDishes: { type: 'array', items: BATCH_DISH_SCHEMA },
          removeDishIds: { type: 'array', items: { type: 'string' } },
          updateDishes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                dishId: { type: 'string' },
                portions: { type: 'number', exclusiveMinimum: 0 },
                multiplier: {
                  type: 'number',
                  exclusiveMinimum: 0,
                  description: 'Optional recipe portion multiplier (> 0, default 1, e.g. 1.1).'
                },
                ingredientChoices: INGREDIENT_CHOICES_SCHEMA
              },
              required: ['dishId'],
              additionalProperties: false
            }
          },
          expectedUpdatedAt: { type: 'string' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const { id: _id, ...patch } = rec
        const store = createStore(ctx)
        const updated = store.updateBatch(id, patch as UpdateBatchInput)
        notifyDietChanged()
        return formatBatchResponse(updated)
      }
    }),

    wrapTool({
      name: 'diet_complete_batch',
      label: 'Complete Cooking Batch',
      description:
        'Mark an in_progress batch as done (optional preparedAt ISO timestamp). Strictly fails with structured shortfalls if inventory cannot cover every requirement; otherwise deducts stock and freezes completedSnapshot.',
      promptSnippet: 'Finish a cooked batch, deduct inventory, and freeze its snapshot',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Batch ID ("bat-...").' },
          preparedAt: {
            type: 'string',
            description: 'Optional ISO-8601 preparation timestamp (defaults to now).'
          }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const preparedAt = optionalStringParam(rec, 'preparedAt')
        const store = createStore(ctx)
        const completed = store.completeBatch(
          id,
          preparedAt !== undefined ? { preparedAt } : undefined
        )
        notifyDietChanged()
        return formatBatchResponse(completed)
      }
    }),

    wrapTool({
      name: 'diet_cancel_batch',
      label: 'Cancel Cooking Batch',
      description: 'Mark an in_progress batch as cancelled without deducting inventory.',
      promptSnippet: 'Cancel an active cooking batch without consuming stock',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Batch ID ("bat-...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const cancelled = store.cancelBatch(id)
        notifyDietChanged()
        return formatBatchResponse(cancelled)
      }
    }),

    // -------------------------------------------------------------------------
    // Regime Write Tools (5)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_add_regime_entry',
      label: 'Add Regime Entry',
      description:
        'Plan or immediately log a Regime meal entry on a calendar date (source: "batch", "cookbook", or "inventory"). Set consumeNow: true to validate and mark consumed atomically (cookbook/inventory deduct stock; batch tracks portions with no inventory deduction).',
      promptSnippet: 'Plan or log a meal from a batch, cookbook recipe, or inventory item',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Calendar date ("YYYY-MM-DD").' },
          mealSlot: {
            type: 'string',
            enum: ['breakfast', 'lunch', 'dinner', 'other'],
            description: 'Meal slot on the day timeline.'
          },
          source: {
            type: 'string',
            enum: ['batch', 'cookbook', 'inventory'],
            description: 'Entry source type.'
          },
          batchId: { type: 'string', description: 'Batch ID ("bat-...") when source is "batch".' },
          dishId: { type: 'string', description: 'Dish ID ("dsh-...") when source is "batch".' },
          recipeId: { type: 'string', description: 'Recipe ID ("rcp-...") when source is "cookbook".' },
          portions: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Number of portions (> 0) for "batch" or "cookbook" entries.'
          },
          multiplier: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Optional recipe portion multiplier (> 0, default 1, e.g. 1.2) for "cookbook" entries.'
          },
          ingredientChoices: INGREDIENT_CHOICES_SCHEMA,
          inventoryItemId: {
            type: 'string',
            description: 'Inventory item ID ("inv-...") when source is "inventory".'
          },
          quantity: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Quantity (> 0) when source is "inventory".'
          },
          unit: { type: 'string', description: 'Unit string when source is "inventory".' },
          notes: { type: 'string', description: 'Optional meal note.' },
          consumeNow: {
            type: 'boolean',
            description: 'When true, validate availability and mark consumed immediately.'
          }
        },
        required: ['date', 'mealSlot', 'source'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        const created = store.addRegimeEntry(rec as unknown as AddRegimeEntryInput)
        notifyDietChanged()
        return created
      }
    }),

    wrapTool({
      name: 'diet_update_regime_entry',
      label: 'Update Regime Entry',
      description:
        'Update a planned Regime entry (including moving date via newDate, changing mealSlot, notes, or source-specific fields such as portions, multiplier, ingredientChoices, quantity, unit). Rejects consumed entries — undo first.',
      promptSnippet: 'Edit or reschedule a planned Regime meal entry',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Current calendar date ("YYYY-MM-DD").' },
          id: { type: 'string', description: 'Regime entry ID ("reg-...").' },
          newDate: { type: 'string', description: 'Optional destination date ("YYYY-MM-DD").' },
          mealSlot: {
            type: 'string',
            enum: ['breakfast', 'lunch', 'dinner', 'other']
          },
          notes: { type: ['string', 'null'] },
          batchId: { type: 'string' },
          dishId: { type: 'string' },
          recipeId: { type: 'string' },
          portions: { type: 'number', exclusiveMinimum: 0 },
          multiplier: { type: 'number', exclusiveMinimum: 0 },
          ingredientChoices: INGREDIENT_CHOICES_SCHEMA,
          inventoryItemId: { type: 'string' },
          quantity: { type: 'number', exclusiveMinimum: 0 },
          unit: { type: 'string' },
          expectedUpdatedAt: { type: 'string' }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const date = requireStringParam(rec, 'date')
        const id = requireStringParam(rec, 'id')
        const { date: _date, id: _id, ...patch } = rec
        const store = createStore(ctx)
        const updated = store.updateRegimeEntry(date, id, patch as UpdateRegimeEntryInput)
        notifyDietChanged()
        return updated
      }
    }),

    wrapTool({
      name: 'diet_consume_regime_entry',
      label: 'Consume Regime Entry',
      description:
        'Mark a planned Regime entry as consumed (optional consumedAt ISO timestamp). Strictly gated: rejects in_progress/cancelled batches and insufficient/mismatched inventory with zero disk changes.',
      promptSnippet: 'Mark a planned meal as eaten and deduct inventory when applicable',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Calendar date ("YYYY-MM-DD").' },
          id: { type: 'string', description: 'Regime entry ID ("reg-...").' },
          consumedAt: {
            type: 'string',
            description: 'Optional ISO-8601 timestamp for when the meal was eaten.'
          }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const date = requireStringParam(rec, 'date')
        const id = requireStringParam(rec, 'id')
        const consumedAt = optionalStringParam(rec, 'consumedAt')
        const store = createStore(ctx)
        const consumed = store.consumeRegimeEntry(
          date,
          id,
          consumedAt !== undefined ? { consumedAt } : undefined
        )
        notifyDietChanged()
        return consumed
      }
    }),

    wrapTool({
      name: 'diet_unconsume_regime_entry',
      label: 'Undo Regime Consumption',
      description:
        'Revert a consumed Regime entry back to planned and losslessly restore any deducted Inventory quantities (or free batch portions). Use this instead of manual inventory math to undo mistakes.',
      promptSnippet: 'Undo a logged meal and restore deducted inventory or batch portions',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Calendar date ("YYYY-MM-DD").' },
          id: { type: 'string', description: 'Regime entry ID ("reg-...").' }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const date = requireStringParam(rec, 'date')
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const planned = store.unconsumeRegimeEntry(date, id)
        notifyDietChanged()
        return planned
      }
    }),

    wrapTool({
      name: 'diet_delete_regime_entry',
      label: 'Delete Regime Entry',
      description:
        'Delete a planned Regime entry from a calendar date (unlinking the day file when empty). Rejects consumed entries — undo first.',
      promptSnippet: 'Remove a planned meal entry from the Regime timeline',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Calendar date ("YYYY-MM-DD").' },
          id: { type: 'string', description: 'Regime entry ID ("reg-...").' }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const date = requireStringParam(rec, 'date')
        const id = requireStringParam(rec, 'id')
        const store = createStore(ctx)
        const result = store.deleteRegimeEntry(date, id)
        notifyDietChanged()
        return result
      }
    }),

    // -------------------------------------------------------------------------
    // Navigation Tool (1)
    // -------------------------------------------------------------------------
    createNavigateTool()
  ]
}

export default function piframeDietExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createDietTools()) {
      pi.registerTool(tool)
    }
  }
}
