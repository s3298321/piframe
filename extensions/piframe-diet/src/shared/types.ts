/**
 * Authoritative shared types for `piframe-diet` (main backend,
 * Pi extension tools, and workspace renderer).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-diet'
export const DIET_REL_ROOT = '.pi/piframe-extension-data/piframe-diet'
export const EVENT_DIET_CHANGED = 'diet.changed'
export const MAX_RECIPE_IMAGE_BYTES = 10 * 1024 * 1024
export const ALLOWED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const

// =============================================================================
// piframe Host Context Contracts (mirrors src/main/extensions/manager.ts,
// src/main/vault/manager.ts, src/shared/types.ts, and ExtensionHost.tsx)
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface VaultFileLayerStatus {
  registered: boolean
  extensionId: string | null
  label: string | null
  initialized: boolean
  locked: boolean
  promptEntryUrl: string | null
  protectedFileCount: number
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: VaultTreeNode[]
}

export interface VaultWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  path?: string
  mtimeMs?: number
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface FileTreeContextActionProvider {
  getContextActions: (
    vaultPath: string,
    node: VaultTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionBackendFileLayerApi {
  getStatus: () => VaultFileLayerStatus
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  lock: () => void
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  services: ExtensionBackendServicesApi
  fileLayer: ExtensionBackendFileLayerApi
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface ExtensionServicesApi {
  has: (name: string) => Promise<boolean>
  list: () => Promise<string[]>
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionFileLayerApi {
  getStatus: () => Promise<VaultFileLayerStatus>
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  requestAuth: (opts?: { mode?: 'unlock' | 'setup'; reason?: string }) => Promise<boolean>
  lock: () => Promise<void>
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly vault: {
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly fileLayer: ExtensionFileLayerApi
  readonly navigation?: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: (relPath: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

// =============================================================================
// Unit & Macro Types
// =============================================================================

export type UnitFamilyKind = 'mass' | 'volume' | 'piece' | `custom:${string}`

export interface UnitFamilyInfo {
  family: UnitFamilyKind
  baseUnit: string
  toBaseFactor: number
}

export interface Macros {
  protein: number
  carbs: number
  fat: number
}

export interface MacroBasis {
  amount: number
  unit: string
}

// =============================================================================
// Inventory Types
// =============================================================================

export interface InventoryItem {
  id: string
  label: string
  brand: string
  quantity: number
  unit: string
  macros: Macros
  macroBasis: MacroBasis
  notes?: string
  createdAt: string
  updatedAt: string
}

export interface InventoryFile {
  version: 1
  items: InventoryItem[]
}

export interface AddInventoryItemInput {
  label: string
  brand?: string
  quantity: number
  unit: string
  macros: Macros
  macroBasis?: MacroBasis
  notes?: string
}

export interface UpdateInventoryItemInput {
  label?: string
  brand?: string
  quantity?: number
  unit?: string
  macros?: Macros
  macroBasis?: MacroBasis
  notes?: string | null
  expectedUpdatedAt?: string
}

export interface RestockInventoryItemInput {
  id?: string
  label?: string
  brand?: string
  quantity: number
  unit: string
  macros?: Macros
  macroBasis?: MacroBasis
  notes?: string
}

export interface RestockResult {
  item: InventoryItem
  created: boolean
  addedQuantity: number
  addedUnit: string
}

// =============================================================================
// Cookbook Recipe Types
// =============================================================================

export interface RecipeIngredientSpec {
  label: string
  brand?: string
  quantity: number
  unit: string
  macros?: Macros
  macroBasis?: MacroBasis
}

export interface RecipeIngredient {
  id: string
  primary: RecipeIngredientSpec
  alternative?: RecipeIngredientSpec
  notes?: string
}

export interface Recipe {
  id: string
  title: string
  tags: string[]
  servingsNote?: string
  prepMinutes?: number
  cookMinutes?: number
  ingredients: RecipeIngredient[]
  macrosPerPortion: Macros
  macrosAutoCalculated: boolean
  instructions: string
  images: string[]
  createdAt: string
  updatedAt: string
}

export interface RecipeIngredientInput {
  id?: string
  primary: RecipeIngredientSpec
  alternative?: RecipeIngredientSpec
  notes?: string
}

export interface CreateRecipeInput {
  title: string
  tags?: string[]
  servingsNote?: string
  prepMinutes?: number
  cookMinutes?: number
  ingredients: RecipeIngredientInput[]
  macrosPerPortion?: Macros
  autoCalculateMacros?: boolean
  instructions?: string
}

export interface UpdateRecipeInput {
  title?: string
  tags?: string[]
  servingsNote?: string | null
  prepMinutes?: number | null
  cookMinutes?: number | null
  ingredients?: RecipeIngredientInput[]
  macrosPerPortion?: Macros
  macrosAutoCalculated?: boolean
  autoCalculateMacros?: boolean
  instructions?: string
  expectedUpdatedAt?: string
}

export interface CalculateRecipeMacrosResult {
  macrosPerPortion: Macros
  unmatchedIngredients: string[]
}

// =============================================================================
// Batch & Requirement Types
// =============================================================================

export type BatchStatus = 'in_progress' | 'done' | 'cancelled'

export interface BatchDish {
  dishId: string
  recipeId: string
  portions: number
  multiplier?: number
  ingredientChoices: Record<string, 'primary' | 'alternative'>
}

export interface BatchDeductionRecord {
  inventoryItemId: string
  label: string
  brand: string
  deductedQuantity: number
  unit: string
  remainingQuantity: number
}

export interface BatchDishSnapshot {
  dishId: string
  recipeId: string
  recipeTitle: string
  portions: number
  multiplier?: number
  macrosPerPortion: Macros
  totalMacros: Macros
  resolvedIngredients: Array<{
    ingredientId: string
    choice: 'primary' | 'alternative'
    label: string
    brand?: string
    quantityPerPortion: number
    totalQuantity: number
    unit: string
  }>
}

export interface BatchCompletedSnapshot {
  dishes: BatchDishSnapshot[]
  totalPortions: number
  totalMacros: Macros
  deductions: BatchDeductionRecord[]
}

export interface Batch {
  id: string
  title: string
  status: BatchStatus
  notes?: string
  dishes: BatchDish[]
  createdAt: string
  updatedAt: string
  preparedAt: string | null
  cancelledAt: string | null
  completedSnapshot?: BatchCompletedSnapshot
}

export type BatchRequirementStatus = 'available' | 'partial' | 'missing' | 'unit_mismatch'

export interface BatchRequirementSource {
  dishId: string
  recipeId: string
  recipeTitle: string
  ingredientId: string
  choice: 'primary' | 'alternative'
  portions: number
  quantity: number
  unit: string
  brand?: string
}

export interface BatchPlannedDeduction {
  inventoryItemId: string
  label: string
  brand: string
  deductedBase: number
  deductedQuantity: number
  unit: string
  remainingQuantity: number
}

export interface BatchRequirement {
  key: string
  label: string
  normalizedLabel: string
  family: UnitFamilyKind
  baseUnit: string
  preferredBrands: string[]
  totalRequiredBase: number
  requiredQuantity: number
  requiredUnit: string
  totalStockBase: number
  availableQuantity: number
  availableUnit: string
  missingBase: number
  missingQuantity: number
  missingUnit: string
  status: BatchRequirementStatus
  sources: BatchRequirementSource[]
  plannedDeductions: BatchPlannedDeduction[]
  incompatibleItems: Array<{
    id: string
    label: string
    brand: string
    quantity: number
    unit: string
  }>
}

export interface BatchRequirementsResult {
  batchId: string
  status: BatchStatus
  canComplete: boolean
  missingRecipeIds: string[]
  totalPortions: number
  totalMacros: Macros
  dishTotals: Array<{
    dishId: string
    recipeId: string
    recipeTitle: string | null
    portions: number
    macrosPerPortion: Macros
    totalMacros: Macros
  }>
  requirements: BatchRequirement[]
}

export interface BatchWithRequirements {
  batch: Batch
  requirements: BatchRequirementsResult | null
}

export interface BatchDishInput {
  dishId?: string
  recipeId: string
  portions: number
  multiplier?: number
  ingredientChoices?: Record<string, 'primary' | 'alternative'>
}

export interface CreateBatchInput {
  title: string
  notes?: string
  dishes?: BatchDishInput[]
}

export interface UpdateBatchInput {
  title?: string
  notes?: string | null
  dishes?: BatchDishInput[]
  addDishes?: BatchDishInput[]
  removeDishIds?: string[]
  updateDishes?: Array<{
    dishId: string
    portions?: number
    multiplier?: number
    ingredientChoices?: Record<string, 'primary' | 'alternative'>
  }>
  expectedUpdatedAt?: string
}

export interface CompleteBatchOptions {
  preparedAt?: string
}

// =============================================================================
// Regime Types
// =============================================================================

export type RegimeMealSlot = 'breakfast' | 'lunch' | 'dinner' | 'other'
export type RegimeEntryStatus = 'planned' | 'consumed'
export type RegimeEntrySource = 'batch' | 'cookbook' | 'inventory'

export interface RegimeDeductionRecord extends BatchDeductionRecord {
  macros: Macros
  macroBasis: MacroBasis
}

export interface RegimeConsumedSnapshot {
  title: string
  macros: Macros
  kcal: number
  macrosUnavailable?: boolean
  batchTitle?: string
  multiplier?: number
  deductions: RegimeDeductionRecord[]
}

export interface RegimeEntryBase {
  id: string
  date: string
  mealSlot: RegimeMealSlot
  status: RegimeEntryStatus
  notes?: string
  createdAt: string
  updatedAt: string
  consumedAt: string | null
  consumedSnapshot?: RegimeConsumedSnapshot
}

export interface RegimeBatchEntry extends RegimeEntryBase {
  source: 'batch'
  batchId: string
  dishId: string
  portions: number
}

export interface RegimeCookbookEntry extends RegimeEntryBase {
  source: 'cookbook'
  recipeId: string
  portions: number
  multiplier: number
  ingredientChoices: Record<string, 'primary' | 'alternative'>
}

export interface RegimeInventoryEntry extends RegimeEntryBase {
  source: 'inventory'
  inventoryItemId: string
  quantity: number
  unit: string
}

export type RegimeEntry = RegimeBatchEntry | RegimeCookbookEntry | RegimeInventoryEntry

export interface RegimeDayFile {
  version: 1
  date: string
  entries: RegimeEntry[]
}

export interface BatchDishPortionUsage {
  batchId: string
  dishId: string
  batchTitle: string
  batchStatus: BatchStatus
  recipeId: string
  recipeTitle: string
  multiplier: number
  macrosPerPortion: Macros
  kcalPerPortion: number
  totalPortions: number
  consumedPortions: number
  plannedPortions: number
  remainingForConsumption: number
  remainingUnallocated: number
}

export interface RegimeMacroTotals {
  macros: Macros
  kcal: number
  entryCount: number
}

export interface RegimeEntryView {
  entry: RegimeEntry
  title: string
  subtitle?: string
  macros: Macros
  kcal: number
  macrosUnavailable: boolean
  canConsume: boolean
  blockers: string[]
  shortfalls: BatchRequirement[]
  plannedDeductions: BatchPlannedDeduction[]
}

export interface RegimeDayView {
  date: string
  entries: RegimeEntryView[]
  consumedTotals: RegimeMacroTotals
  plannedTotals: RegimeMacroTotals
  fullDayTotals: RegimeMacroTotals
  slotTotals: Record<RegimeMealSlot, { consumed: RegimeMacroTotals; fullDay: RegimeMacroTotals }>
}

export interface AddRegimeEntryBaseInput {
  date: string
  mealSlot: RegimeMealSlot
  notes?: string
  consumeNow?: boolean
}

export type AddRegimeEntryInput =
  | (AddRegimeEntryBaseInput & {
      source: 'batch'
      batchId: string
      dishId: string
      portions: number
    })
  | (AddRegimeEntryBaseInput & {
      source: 'cookbook'
      recipeId: string
      portions: number
      multiplier?: number
      ingredientChoices?: Record<string, 'primary' | 'alternative'>
    })
  | (AddRegimeEntryBaseInput & {
      source: 'inventory'
      inventoryItemId: string
      quantity: number
      unit: string
    })

export interface UpdateRegimeEntryInput {
  newDate?: string
  mealSlot?: RegimeMealSlot
  notes?: string | null
  batchId?: string
  dishId?: string
  recipeId?: string
  portions?: number
  multiplier?: number
  ingredientChoices?: Record<string, 'primary' | 'alternative'>
  inventoryItemId?: string
  quantity?: number
  unit?: string
  expectedUpdatedAt?: string
}

export interface ConsumeRegimeEntryOptions {
  consumedAt?: string
}

// =============================================================================
// Snapshot, Active Context, Bridge & Navigation Types
// =============================================================================

export type DietTab = 'inventory' | 'cookbook' | 'batches' | 'regime'

export interface DietActiveContext {
  tab: DietTab
  recipeId: string | null
  batchId: string | null
  regimeDate: string | null
}

export interface DietSnapshot {
  inventory: InventoryItem[]
  recipes: Recipe[]
  batches: BatchWithRequirements[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
  regimeDates: string[]
}

export interface DietGlobalBridge {
  vaultPath: string | null
  getActiveContext: () => DietActiveContext
  notifyChanged: () => void
}

export type DietNavigationAction = 'navigate'

export interface DietNavigationPayload {
  tab?: DietTab
  recipeId?: string | null
  batchId?: string | null
  date?: string
}

export interface DietNavigationCommand {
  action: DietNavigationAction
  payload?: DietNavigationPayload
}
