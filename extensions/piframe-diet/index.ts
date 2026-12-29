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
  RestockInventoryItemInput,
  UpdateBatchInput,
  UpdateInventoryItemInput,
  UpdateRecipeInput
} from './src/shared/types'
import {
  canMakeRecipeNow
} from './src/shared/batch-calc'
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

const VALID_DIET_TABS = new Set<DietTab>(['inventory', 'cookbook', 'batches'])
const VALID_BATCH_STATUSES = new Set<BatchStatus>(['in_progress', 'done', 'cancelled'])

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

function formatBatchResponse(wrapped: BatchWithRequirements): Record<string, unknown> {
  const { batch, requirements } = wrapped
  if (requirements) {
    const shoppingList: BatchRequirement[] = requirements.requirements.filter(
      (req) => req.status !== 'available'
    )
    return {
      batch,
      requirements,
      shoppingList,
      canComplete: requirements.canComplete,
      totalMacros: requirements.totalMacros,
      kcal: computeKcal(requirements.totalMacros)
    }
  }
  if (batch.status === 'done' && batch.completedSnapshot) {
    return {
      batch,
      completedSnapshot: batch.completedSnapshot,
      totalMacros: batch.completedSnapshot.totalMacros,
      kcal: computeKcal(batch.completedSnapshot.totalMacros)
    }
  }
  return {
    batch,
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
      'Open the Diet workspace in piframe and switch to a tab (inventory, cookbook, batches), optionally selecting a recipe or batch by ID.',
    promptSnippet: 'Open the Diet workspace to a specific tab, recipe, or batch',
    parameters: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['inventory', 'cookbook', 'batches'],
          description: 'Target tab in the Diet workspace.'
        },
        recipeId: {
          type: ['string', 'null'],
          description: 'Optional recipe ID ("rcp-...") to select in Cookbook, or null to clear.'
        },
        batchId: {
          type: ['string', 'null'],
          description: 'Optional batch ID ("bat-...") to select in Batches, or null to clear.'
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
            const error = 'Invalid "tab" parameter: expected "inventory", "cookbook", or "batches".'
            return { error, details: { error, code: 'EVALIDATION' } }
          }
          tab = rawTab as DietTab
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
          }
        }

        const payload: DietNavigationPayload = {}
        if (tab !== undefined) payload.tab = tab
        if (recipeId !== undefined) payload.recipeId = recipeId
        if (batchId !== undefined) payload.batchId = batchId

        return {
          action: 'navigate',
          payload,
          summary: `Navigated Diet workspace${tab ? ` to ${tab}` : ''}${typeof recipeId === 'string' ? ` (recipe ${recipeId})` : ''}${typeof batchId === 'string' ? ` (batch ${batchId})` : ''}.`,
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
    // Read Tools (6)
    // -------------------------------------------------------------------------
    wrapTool({
      name: 'diet_get_active_context',
      label: 'Get Active Diet Context',
      description:
        'Return the active tab (inventory, cookbook, batches), selected recipeId, and selected batchId in piframe, or { mode: "cli" } when running outside piframe.',
      promptSnippet: 'Inspect which Diet tab, recipe, or batch the user currently has open',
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
          batchId: active.batchId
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
        'List cooking batches with optional status filter (in_progress, done, cancelled), including dish counts, total portions, canComplete (for in_progress), and preparedAt (for done).',
      promptSnippet: 'List meal-prep batches and their completion status',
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
            return {
              id: batch.id,
              title: batch.title,
              status: batch.status,
              dishCount: batch.dishes.length,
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
        'Read full batch detail by ID. For in_progress batches, returns live requirements, shopping list, total macros, and canComplete. For done batches, returns the immutable completedSnapshot.',
      promptSnippet: 'Inspect a batch, its grocery shortfalls, or its frozen completion snapshot',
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
        return formatBatchResponse(wrapped)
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
        'Create an in_progress meal-prep batch with dishes and portions, applying smart defaults for ingredient alternatives, and return live requirements and shopping list.',
      promptSnippet: 'Plan a new meal-prep batch and compute grocery shortfalls',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Batch title (e.g. "Sunday Meal Prep").' },
          notes: { type: 'string', description: 'Optional batch notes.' },
          dishes: {
            type: 'array',
            items: BATCH_DISH_SCHEMA,
            description: 'Dishes (recipes + portions + optional ingredientChoices).'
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
        'Modify an in_progress batch (title, notes, replace dishes, addDishes, removeDishIds, updateDishes portions or ingredientChoices). Rejects done or cancelled batches.',
      promptSnippet: 'Adjust dishes, portions, or ingredient substitutions in an active batch',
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
