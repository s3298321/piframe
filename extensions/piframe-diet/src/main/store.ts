/**
 * Local-only, atomic, file-backed store for `piframe-diet` shared between
 * Electron Main RPC handlers and the zero-dependency Pi CLI extension.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  ALLOWED_IMAGE_EXTENSIONS,
  DIET_REL_ROOT,
  MAX_RECIPE_IMAGE_BYTES,
  type AddInventoryItemInput,
  type AddRegimeEntryInput,
  type Batch,
  type BatchDish,
  type BatchDishInput,
  type BatchDishPortionUsage,
  type BatchPlannedDeduction,
  type BatchStatus,
  type BatchWithRequirements,
  type CalculateRecipeMacrosResult,
  type CompleteBatchOptions,
  type ConsumeRegimeEntryOptions,
  type CreateBatchInput,
  type CreateRecipeInput,
  type DietSnapshot,
  type InventoryFile,
  type InventoryItem,
  type MacroBasis,
  type Macros,
  type Recipe,
  type RecipeIngredient,
  type RecipeIngredientInput,
  type RecipeIngredientSpec,
  type RegimeBatchEntry,
  type RegimeConsumedSnapshot,
  type RegimeCookbookEntry,
  type RegimeDayFile,
  type RegimeDayView,
  type RegimeDeductionRecord,
  type RegimeEntry,
  type RegimeEntryStatus,
  type RegimeEntryView,
  type RegimeInventoryEntry,
  type RegimeMealSlot,
  type RestockInventoryItemInput,
  type RestockResult,
  type UpdateBatchInput,
  type UpdateInventoryItemInput,
  type UpdateRecipeInput,
  type UpdateRegimeEntryInput
} from '../shared/types'
import {
  DietInsufficientInventoryError,
  applyBatchDeductions,
  calculateBatchRequirements,
  calculateRecipeMacrosFromInventory,
  canMakeRecipeNow,
  resolveSmartIngredientChoices
} from '../shared/batch-calc'
import {
  REGIME_MEAL_SLOTS,
  batchDishUsageKey,
  buildRegimeDayView,
  computeBatchPortionUsage,
  evaluateRegimeEntry,
  isValidCalendarDate,
  type RegimeEvaluationContext
} from '../shared/regime-calc'
import { parseRecipeMarkdown, serializeRecipeMarkdown } from '../shared/recipe-markdown'
import {
  EPSILON,
  areUnitsCompatible,
  defaultMacroBasis,
  getUnitFamily,
  normalizeBrand,
  normalizeLabel,
  normalizeUnit,
  roundMacro,
  roundQuantity
} from '../shared/units'

export { DietInsufficientInventoryError }

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const ALLOWED_IMAGE_EXT_SET = new Set<string>(ALLOWED_IMAGE_EXTENSIONS)
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const BATCH_STATUS_ORDER: Record<BatchStatus, number> = {
  in_progress: 0,
  done: 1,
  cancelled: 2
}
const VALID_MEAL_SLOTS = new Set<RegimeMealSlot>(REGIME_MEAL_SLOTS)
const VALID_REGIME_STATUSES = new Set<RegimeEntryStatus>(['planned', 'consumed'])

export interface InventoryCandidateSummary {
  id: string
  label: string
  brand: string
  quantity: number
  unit: string
}

export class DietNotFoundError extends Error {
  readonly code = 'ENOTFOUND' as const

  constructor(message: string) {
    super(message)
    this.name = 'DietNotFoundError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class DietValidationError extends Error {
  readonly code = 'EVALIDATION' as const

  constructor(message: string) {
    super(message)
    this.name = 'DietValidationError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class DietConflictError extends Error {
  readonly code = 'ECONFLICT' as const

  constructor(message: string) {
    super(message)
    this.name = 'DietConflictError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class DietAmbiguousInventoryError extends Error {
  readonly code = 'EAMBIGUOUS_INVENTORY' as const
  readonly candidates: InventoryCandidateSummary[]

  constructor(message: string, candidates: InventoryCandidateSummary[]) {
    super(message)
    this.name = 'DietAmbiguousInventoryError'
    this.candidates = candidates.map((c) => ({ ...c }))
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class DietUnitMismatchError extends Error {
  readonly code = 'EUNIT_MISMATCH' as const
  readonly requestedUnit: string
  readonly conflictingItems: InventoryCandidateSummary[]

  constructor(
    message: string,
    requestedUnit: string,
    conflictingItems: InventoryCandidateSummary[]
  ) {
    super(message)
    this.name = 'DietUnitMismatchError'
    this.requestedUnit = requestedUnit
    this.conflictingItems = conflictingItems.map((c) => ({ ...c }))
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

// =============================================================================
// Path Containment, ID & Slug Helpers
// =============================================================================

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function resolveRealPathWithClosestAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const missingParts: string[] = []
  let current = resolved

  for (;;) {
    try {
      const real = fs.realpathSync(current)
      return missingParts.length === 0 ? real : path.join(real, ...missingParts.reverse())
    } catch (err) {
      const code = getErrnoCode(err)
      if (code === 'ENOENT') {
        try {
          fs.lstatSync(current)
          // lstat succeeded while realpath failed with ENOENT -> dangling symlink.
          throw new DietValidationError(`Path contains a dangling symlink: ${targetPath}`)
        } catch (lstatErr) {
          if (lstatErr instanceof DietValidationError) throw lstatErr
          if (getErrnoCode(lstatErr) !== 'ENOENT') {
            throw new DietValidationError(`Invalid path: ${targetPath}`)
          }
        }
        const parent = path.dirname(current)
        if (parent === current) {
          return missingParts.length === 0 ? current : path.join(current, ...missingParts.reverse())
        }
        missingParts.push(path.basename(current))
        current = parent
        continue
      }
      throw new DietValidationError(`Invalid path or symlink target: ${targetPath}`)
    }
  }
}

function isRelativeInside(rel: string, allowEqual: boolean): boolean {
  if (rel === '') return allowEqual
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

function assertInsideRoot(root: string, candidate: string, allowEqual = true): string {
  const rootReal = resolveRealPathWithClosestAncestor(root)
  const targetReal = resolveRealPathWithClosestAncestor(candidate)
  const rel = path.relative(rootReal, targetReal)
  if (!isRelativeInside(rel, allowEqual)) {
    throw new DietValidationError(`Path escapes allowed directory: ${candidate}`)
  }
  return targetReal
}

function assertStrictlyInsideRoot(root: string, candidate: string): string {
  return assertInsideRoot(root, candidate, false)
}

function assertSafeId(id: unknown, kind: string): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new DietValidationError(`Invalid ${kind} id`)
  }
  return id
}

function generateId(prefix: 'inv' | 'rcp' | 'bat' | 'ing' | 'dsh' | 'reg'): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return slug.length > 0 ? slug : 'item'
}

function extractIdSuffix(stem: string): string | null {
  const sep = stem.lastIndexOf('--')
  if (sep <= 0) return null
  return stem.slice(sep + 2)
}

function nextTimestamp(prevIso?: string): string {
  const nowMs = Date.now()
  if (prevIso !== undefined) {
    const prevMs = Date.parse(prevIso)
    if (Number.isFinite(prevMs) && nowMs <= prevMs) {
      return new Date(prevMs + 1).toISOString()
    }
  }
  return new Date(nowMs).toISOString()
}

function compareTimestampsDesc(a: string, b: string): number {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return tb - ta
  }
  return b.localeCompare(a)
}

function toCandidate(item: InventoryItem): InventoryCandidateSummary {
  return {
    id: item.id,
    label: item.label,
    brand: item.brand,
    quantity: item.quantity,
    unit: item.unit
  }
}

// =============================================================================
// Validation Helpers
// =============================================================================

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new DietValidationError(`Field "${field}" must be a non-empty string`)
  }
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (trimmed.length === 0) {
    throw new DietValidationError(`Field "${field}" must not be empty`)
  }
  return trimmed
}

function validateBrand(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value !== 'string') {
    throw new DietValidationError('Field "brand" must be a string')
  }
  return value.trim().replace(/\s+/g, ' ')
}

function validateOptionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new DietValidationError(`Field "${field}" must be a string`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function validateNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new DietValidationError(`Field "${field}" must be a finite number >= 0`)
  }
  return value === 0 ? 0 : value
}

function validatePositiveNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new DietValidationError(`Field "${field}" must be a finite number > 0`)
  }
  return value
}

function validateUnit(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new DietValidationError(`Field "${field}" must be a non-empty unit string`)
  }
  const normalized = normalizeUnit(value)
  if (normalized.length === 0) {
    throw new DietValidationError(`Field "${field}" must be a non-empty unit string`)
  }
  return normalized
}

function validatePositiveQuantity(value: unknown, field: string): number {
  const rounded = roundQuantity(validatePositiveNumber(value, field))
  if (rounded <= 0) {
    throw new DietValidationError(`Field "${field}" must be at least 0.001`)
  }
  return rounded
}

function validateMultiplier(value: unknown, field = 'multiplier'): number {
  if (value === undefined) return 1
  return validatePositiveQuantity(value, field)
}

function validateCalendarDate(value: unknown, field = 'date'): string {
  if (typeof value !== 'string' || !isValidCalendarDate(value)) {
    throw new DietValidationError(`Invalid ${field}: expected a valid YYYY-MM-DD calendar date`)
  }
  return value
}

function validateMealSlot(value: unknown, field = 'mealSlot'): RegimeMealSlot {
  if (typeof value !== 'string' || !VALID_MEAL_SLOTS.has(value as RegimeMealSlot)) {
    throw new DietValidationError(
      `Invalid "${field}": expected "breakfast", "lunch", "dinner", or "other"`
    )
  }
  return value as RegimeMealSlot
}

function validateRegimeStatus(value: unknown, field = 'status'): RegimeEntryStatus {
  if (typeof value !== 'string' || !VALID_REGIME_STATUSES.has(value as RegimeEntryStatus)) {
    throw new DietValidationError(`Invalid "${field}": expected "planned" or "consumed"`)
  }
  return value as RegimeEntryStatus
}

function validateMacros(value: unknown, field: string): Macros {
  if (!isPlainObject(value)) {
    throw new DietValidationError(`Field "${field}" must be an object with protein, carbs, and fat`)
  }
  return {
    protein: roundMacro(validateNonNegativeNumber(value.protein, `${field}.protein`)),
    carbs: roundMacro(validateNonNegativeNumber(value.carbs, `${field}.carbs`)),
    fat: roundMacro(validateNonNegativeNumber(value.fat, `${field}.fat`))
  }
}

function validateMacroBasis(value: unknown, field: string): MacroBasis {
  if (!isPlainObject(value)) {
    throw new DietValidationError(`Field "${field}" must be an object with amount and unit`)
  }
  return {
    amount: validatePositiveQuantity(value.amount, `${field}.amount`),
    unit: validateUnit(value.unit, `${field}.unit`)
  }
}

function validateTags(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new DietValidationError('Field "tags" must be an array of strings')
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < value.length; i++) {
    const raw = value[i]
    if (typeof raw !== 'string') {
      throw new DietValidationError(`Field "tags[${i}]" must be a string`)
    }
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function validateIsoTimestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DietValidationError(`Field "${field}" must be a valid ISO-8601 timestamp`)
  }
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) {
    throw new DietValidationError(`Field "${field}" must be a valid ISO-8601 timestamp`)
  }
  return value.trim()
}

function checkExpectedUpdatedAt(
  current: string,
  expected: unknown,
  entityLabel: string,
  id: string
): void {
  if (expected === undefined) return
  if (typeof expected !== 'string') {
    throw new DietValidationError('Field "expectedUpdatedAt" must be a string')
  }
  if (current !== expected) {
    throw new DietConflictError(
      `Conflict updating ${entityLabel} "${id}": expected updatedAt "${expected}", found "${current}"`
    )
  }
}

function normalizeIngredientSpec(raw: unknown, field: string): RecipeIngredientSpec {
  if (!isPlainObject(raw)) {
    throw new DietValidationError(`Field "${field}" must be an object`)
  }
  const unit = validateUnit(raw.unit, `${field}.unit`)
  const spec: RecipeIngredientSpec = {
    label: validateNonEmptyString(raw.label, `${field}.label`),
    quantity: validatePositiveQuantity(raw.quantity, `${field}.quantity`),
    unit
  }
  const brand = validateOptionalText(raw.brand, `${field}.brand`)
  if (brand !== undefined) {
    spec.brand = brand.replace(/\s+/g, ' ')
  }
  if (raw.macros !== undefined) {
    spec.macros = validateMacros(raw.macros, `${field}.macros`)
    spec.macroBasis =
      raw.macroBasis !== undefined
        ? validateMacroBasis(raw.macroBasis, `${field}.macroBasis`)
        : defaultMacroBasis(unit)
  } else if (raw.macroBasis !== undefined) {
    spec.macroBasis = validateMacroBasis(raw.macroBasis, `${field}.macroBasis`)
  }
  return spec
}

function normalizeIngredients(rawIngredients: unknown): RecipeIngredient[] {
  if (!Array.isArray(rawIngredients)) {
    throw new DietValidationError('Field "ingredients" must be an array')
  }
  const seenIds = new Set<string>()
  return rawIngredients.map((entry, idx) => {
    const field = `ingredients[${idx}]`
    if (!isPlainObject(entry)) {
      throw new DietValidationError(`Field "${field}" must be an object`)
    }
    const id =
      entry.id !== undefined ? assertSafeId(String(entry.id), 'ingredient') : generateId('ing')
    if (seenIds.has(id)) {
      throw new DietValidationError(`Duplicate ingredient id "${id}"`)
    }
    seenIds.add(id)

    const ingredient: RecipeIngredient = {
      id,
      primary: normalizeIngredientSpec(entry.primary, `${field}.primary`)
    }
    if (entry.alternative !== undefined) {
      ingredient.alternative = normalizeIngredientSpec(entry.alternative, `${field}.alternative`)
    }
    const notes = validateOptionalText(entry.notes, `${field}.notes`)
    if (notes !== undefined) {
      ingredient.notes = notes
    }
    return ingredient
  })
}

function validateIngredientChoicesMap(
  rawChoices: unknown,
  recipe: Recipe,
  field: string
): Record<string, 'primary' | 'alternative'> {
  if (rawChoices === undefined) return {}
  if (!isPlainObject(rawChoices)) {
    throw new DietValidationError(`Field "${field}" must be an object`)
  }
  const ingMap = new Map<string, RecipeIngredient>()
  for (const ing of recipe.ingredients) {
    ingMap.set(ing.id, ing)
  }
  const out: Record<string, 'primary' | 'alternative'> = {}
  for (const [ingId, choice] of Object.entries(rawChoices)) {
    if (choice !== 'primary' && choice !== 'alternative') {
      throw new DietValidationError(
        `Invalid ingredient choice "${String(choice)}" for "${ingId}" in "${field}"`
      )
    }
    const ing = ingMap.get(ingId)
    if (!ing) {
      throw new DietValidationError(`Unknown ingredient id "${ingId}" in recipe "${recipe.id}"`)
    }
    if (choice === 'alternative' && !ing.alternative) {
      throw new DietValidationError(
        `Ingredient "${ingId}" in recipe "${recipe.id}" has no alternative`
      )
    }
    out[ingId] = choice
  }
  return out
}

function sanitizeImageFilename(filename: string): { safeName: string; ext: string; altText: string } {
  if (typeof filename !== 'string' || filename.trim().length === 0) {
    throw new DietValidationError('Image filename must be a non-empty string')
  }
  if (filename.includes('\0') || filename.includes('/') || filename.includes('\\')) {
    throw new DietValidationError(`Invalid image filename: ${filename}`)
  }
  const trimmed = filename.trim()
  if (trimmed === '.' || trimmed === '..') {
    throw new DietValidationError(`Invalid image filename: ${filename}`)
  }

  const rawExt = path.extname(trimmed)
  const ext = rawExt.toLowerCase()
  if (!ALLOWED_IMAGE_EXT_SET.has(ext)) {
    throw new DietValidationError(
      `Unsupported image extension "${ext || '(none)'}". Allowed: ${ALLOWED_IMAGE_EXTENSIONS.join(', ')}`
    )
  }

  const stemRaw = trimmed.slice(0, trimmed.length - rawExt.length)
  const sanitizedStem = stemRaw
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 80)
    .replace(/[-_.]+$/g, '')
  const finalStem = sanitizedStem.length > 0 ? sanitizedStem : 'image'
  const altText = finalStem.replace(/[-_]+/g, ' ').trim() || 'image'

  return {
    safeName: `${finalStem}${ext}`,
    ext,
    altText
  }
}

function parseImageRelativePath(imagePath: string): { filename: string; ext: string } {
  if (typeof imagePath !== 'string' || imagePath.length === 0) {
    throw new DietValidationError('Image path must be a non-empty string')
  }
  if (imagePath.includes('\0') || imagePath.includes('\\') || path.isAbsolute(imagePath)) {
    throw new DietValidationError(`Invalid image path: ${imagePath}`)
  }
  const parts = imagePath.split('/')
  if (parts.length !== 2 || parts[0] !== 'images') {
    throw new DietValidationError(`Image path must have the form "images/<filename>": ${imagePath}`)
  }
  const filename = parts[1]
  if (filename.length === 0 || filename === '.' || filename === '..' || filename.startsWith('.')) {
    throw new DietValidationError(`Invalid image filename in path: ${imagePath}`)
  }
  const ext = path.extname(filename).toLowerCase()
  if (!ALLOWED_IMAGE_EXT_SET.has(ext)) {
    throw new DietValidationError(`Unsupported image extension in path: ${imagePath}`)
  }
  return { filename, ext }
}

function decodeBase64Image(raw: string): Buffer {
  let payload = raw.trim()
  const dataUrlMatch = /^data:([^;,]+);base64,/i.exec(payload)
  if (dataUrlMatch) {
    const mime = dataUrlMatch[1].toLowerCase()
    if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
      throw new DietValidationError(`Unsupported image data URL MIME type: ${mime}`)
    }
    payload = payload.slice(dataUrlMatch[0].length)
  }

  const cleaned = payload.replace(/\s+/g, '')
  if (cleaned.length === 0) {
    throw new DietValidationError('Image base64 payload must not be empty')
  }
  if (cleaned.length % 4 !== 0 || !BASE64_RE.test(cleaned)) {
    throw new DietValidationError('Invalid base64 image payload')
  }

  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0
  const estimatedBytes = (cleaned.length / 4) * 3 - padding
  if (estimatedBytes <= 0) {
    throw new DietValidationError('Image base64 payload must not be empty')
  }
  if (estimatedBytes > MAX_RECIPE_IMAGE_BYTES) {
    throw new DietValidationError(
      `Image exceeds maximum allowed size of ${MAX_RECIPE_IMAGE_BYTES} bytes`
    )
  }

  const buffer = Buffer.from(cleaned, 'base64')
  if (buffer.length === 0) {
    throw new DietValidationError('Image base64 payload decoded to 0 bytes')
  }
  if (buffer.length > MAX_RECIPE_IMAGE_BYTES) {
    throw new DietValidationError(
      `Image exceeds maximum allowed size of ${MAX_RECIPE_IMAGE_BYTES} bytes`
    )
  }
  return buffer
}

// =============================================================================
// DietStore
// =============================================================================

export class DietStore {
  readonly vaultPath: string
  readonly rootDir: string
  private readonly inventoryPath: string
  private readonly recipesDir: string
  private readonly batchesDir: string
  private readonly regimeDir: string

  constructor(vaultPath: string) {
    if (typeof vaultPath !== 'string' || vaultPath.trim().length === 0) {
      throw new DietValidationError('vaultPath must be a non-empty string')
    }
    this.vaultPath = path.resolve(vaultPath)
    this.rootDir = path.join(this.vaultPath, ...DIET_REL_ROOT.split('/'))
    this.inventoryPath = path.join(this.rootDir, 'inventory.json')
    this.recipesDir = path.join(this.rootDir, 'recipes')
    this.batchesDir = path.join(this.rootDir, 'batches')
    this.regimeDir = path.join(this.rootDir, 'regime')
  }

  // ---------------------------------------------------------------------------
  // Internal I/O Helpers
  // ---------------------------------------------------------------------------

  private assertRootSafe(): string {
    return assertInsideRoot(this.vaultPath, this.rootDir, false)
  }

  private writeFileAtomic(targetPath: string, content: string | Buffer): void {
    this.assertRootSafe()
    assertStrictlyInsideRoot(this.rootDir, targetPath)
    const dir = path.dirname(targetPath)
    assertInsideRoot(this.rootDir, dir, true)
    fs.mkdirSync(dir, { recursive: true })
    // Re-verify realpath containment after directory creation.
    assertStrictlyInsideRoot(this.rootDir, targetPath)
    const tmpPath = path.join(
      dir,
      `.${path.basename(targetPath)}.tmp-${crypto.randomBytes(6).toString('hex')}`
    )
    assertStrictlyInsideRoot(this.rootDir, tmpPath)
    try {
      fs.writeFileSync(tmpPath, content)
      fs.renameSync(tmpPath, targetPath)
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath)
        }
      } catch {
        // ignore temp cleanup errors
      }
      throw err
    }
  }

  private readInventoryItems(): InventoryItem[] {
    this.assertRootSafe()
    if (!fs.existsSync(this.inventoryPath)) {
      return []
    }
    const realPath = assertStrictlyInsideRoot(this.rootDir, this.inventoryPath)
    const raw = fs.readFileSync(realPath, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new DietValidationError('Failed to parse inventory.json as JSON')
    }
    if (!isPlainObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.items)) {
      throw new DietValidationError('Invalid inventory.json schema (expected { version: 1, items: [] })')
    }
    return parsed.items.map((item) => this.cloneInventoryItem(item as InventoryItem))
  }

  private writeInventoryItems(items: InventoryItem[]): void {
    const file: InventoryFile = { version: 1, items }
    this.writeFileAtomic(this.inventoryPath, `${JSON.stringify(file, null, 2)}\n`)
  }

  private cloneInventoryItem(item: InventoryItem): InventoryItem {
    return {
      ...item,
      macros: { ...item.macros },
      macroBasis: { ...item.macroBasis }
    }
  }

  private buildInventoryItem(input: AddInventoryItemInput, overrideUnit?: string): InventoryItem {
    const label = validateNonEmptyString(input.label, 'label')
    const brand = validateBrand(input.brand)
    const quantity = roundQuantity(validateNonNegativeNumber(input.quantity, 'quantity'))
    const unit = overrideUnit ?? validateUnit(input.unit, 'unit')
    const macros = validateMacros(input.macros, 'macros')
    const macroBasis =
      input.macroBasis !== undefined
        ? validateMacroBasis(input.macroBasis, 'macroBasis')
        : defaultMacroBasis(unit)
    const notes = validateOptionalText(input.notes, 'notes')
    const now = nextTimestamp()

    const item: InventoryItem = {
      id: generateId('inv'),
      label,
      brand,
      quantity,
      unit,
      macros,
      macroBasis,
      createdAt: now,
      updatedAt: now
    }
    if (notes !== undefined) {
      item.notes = notes
    }
    return item
  }

  private discoverRecipeImages(recipeDir: string): string[] {
    const imagesDir = path.join(recipeDir, 'images')
    if (!fs.existsSync(imagesDir)) return []
    let imagesReal: string
    try {
      imagesReal = assertStrictlyInsideRoot(recipeDir, imagesDir)
    } catch {
      return []
    }
    if (!fs.statSync(imagesReal).isDirectory()) return []

    const entries = fs.readdirSync(imagesReal)
    const results: string[] = []
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      const ext = path.extname(entry).toLowerCase()
      if (!ALLOWED_IMAGE_EXT_SET.has(ext)) continue
      const fullPath = path.join(imagesReal, entry)
      try {
        const realFile = assertStrictlyInsideRoot(imagesReal, fullPath)
        if (fs.statSync(realFile).isFile()) {
          results.push(`images/${entry}`)
        }
      } catch {
        // Skip symlinks or entries escaping images/.
      }
    }
    results.sort((a, b) => a.localeCompare(b))
    return results
  }

  private loadRecipeFromDir(recipeDir: string): Recipe {
    assertStrictlyInsideRoot(this.recipesDir, recipeDir)
    const recipeMdPath = path.join(recipeDir, 'recipe.md')
    const realMdPath = assertStrictlyInsideRoot(recipeDir, recipeMdPath)
    const raw = fs.readFileSync(realMdPath, 'utf8')
    const images = this.discoverRecipeImages(recipeDir)
    return parseRecipeMarkdown(raw, images)
  }

  private findRecipeDir(id: string): string | null {
    this.assertRootSafe()
    if (!fs.existsSync(this.recipesDir)) return null
    const recipesReal = assertStrictlyInsideRoot(this.rootDir, this.recipesDir)
    const entries = fs.readdirSync(recipesReal).sort((a, b) => a.localeCompare(b))
    const matches: string[] = []
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      if (extractIdSuffix(entry) !== id) continue
      const candidate = path.join(recipesReal, entry)
      const realCandidate = assertStrictlyInsideRoot(recipesReal, candidate)
      if (!fs.statSync(realCandidate).isDirectory()) continue
      matches.push(candidate)
    }
    if (matches.length > 1) {
      throw new DietConflictError(`Multiple recipe directories found for id "${id}"`)
    }
    return matches[0] ?? null
  }

  private readAllRecipes(): Recipe[] {
    this.assertRootSafe()
    if (!fs.existsSync(this.recipesDir)) return []
    const recipesReal = assertStrictlyInsideRoot(this.rootDir, this.recipesDir)
    const entries = fs.readdirSync(recipesReal)
    const recipes: Recipe[] = []
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      const candidate = path.join(recipesReal, entry)
      let realCandidate: string
      try {
        realCandidate = assertStrictlyInsideRoot(recipesReal, candidate)
        if (!fs.statSync(realCandidate).isDirectory()) continue
      } catch {
        continue
      }
      const mdPath = path.join(realCandidate, 'recipe.md')
      if (!fs.existsSync(mdPath)) continue
      recipes.push(this.loadRecipeFromDir(realCandidate))
    }
    recipes.sort((a, b) => {
      const cmp = a.title.localeCompare(b.title)
      return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
    })
    return recipes
  }

  private loadBatchFromFile(batchPath: string): Batch {
    const realPath = assertStrictlyInsideRoot(this.batchesDir, batchPath)
    const raw = fs.readFileSync(realPath, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new DietValidationError(`Failed to parse batch file as JSON: ${path.basename(batchPath)}`)
    }
    if (!isPlainObject(parsed) || typeof parsed.id !== 'string' || !Array.isArray(parsed.dishes)) {
      throw new DietValidationError(`Invalid batch file schema: ${path.basename(batchPath)}`)
    }
    const dishes: BatchDish[] = parsed.dishes.map((rawDish, idx) => {
      if (!isPlainObject(rawDish)) {
        throw new DietValidationError(
          `Invalid batch dish entry at index ${idx}: ${path.basename(batchPath)}`
        )
      }
      return {
        ...(rawDish as unknown as BatchDish),
        multiplier: validateMultiplier(rawDish.multiplier, `dishes[${idx}].multiplier`),
        ingredientChoices: isPlainObject(rawDish.ingredientChoices)
          ? ({ ...rawDish.ingredientChoices } as Record<string, 'primary' | 'alternative'>)
          : {}
      }
    })
    let completedSnapshot = parsed.completedSnapshot as Batch['completedSnapshot']
    if (isPlainObject(parsed.completedSnapshot) && Array.isArray(parsed.completedSnapshot.dishes)) {
      completedSnapshot = {
        ...(parsed.completedSnapshot as unknown as NonNullable<Batch['completedSnapshot']>),
        dishes: parsed.completedSnapshot.dishes.map((rawSnap, idx) => {
          if (!isPlainObject(rawSnap)) {
            throw new DietValidationError(
              `Invalid completedSnapshot dish at index ${idx}: ${path.basename(batchPath)}`
            )
          }
          return {
            ...(rawSnap as unknown as NonNullable<Batch['completedSnapshot']>['dishes'][number]),
            multiplier: validateMultiplier(
              rawSnap.multiplier,
              `completedSnapshot.dishes[${idx}].multiplier`
            )
          }
        })
      }
    }
    return {
      ...(parsed as unknown as Batch),
      dishes,
      ...(completedSnapshot !== undefined ? { completedSnapshot } : {})
    }
  }

  private findBatchFile(id: string): string | null {
    this.assertRootSafe()
    if (!fs.existsSync(this.batchesDir)) return null
    const batchesReal = assertStrictlyInsideRoot(this.rootDir, this.batchesDir)
    const entries = fs.readdirSync(batchesReal).sort((a, b) => a.localeCompare(b))
    const matches: string[] = []
    for (const entry of entries) {
      if (entry.startsWith('.') || !entry.endsWith('.json')) continue
      const stem = entry.slice(0, -5)
      if (extractIdSuffix(stem) !== id) continue
      const candidate = path.join(batchesReal, entry)
      const realCandidate = assertStrictlyInsideRoot(batchesReal, candidate)
      if (!fs.statSync(realCandidate).isFile()) continue
      matches.push(candidate)
    }
    if (matches.length > 1) {
      throw new DietConflictError(`Multiple batch files found for id "${id}"`)
    }
    return matches[0] ?? null
  }

  private readAllBatchesRaw(): Batch[] {
    this.assertRootSafe()
    if (!fs.existsSync(this.batchesDir)) return []
    const batchesReal = assertStrictlyInsideRoot(this.rootDir, this.batchesDir)
    const entries = fs.readdirSync(batchesReal)
    const batches: Batch[] = []
    for (const entry of entries) {
      if (entry.startsWith('.') || !entry.endsWith('.json')) continue
      const candidate = path.join(batchesReal, entry)
      let realCandidate: string
      try {
        realCandidate = assertStrictlyInsideRoot(batchesReal, candidate)
        if (!fs.statSync(realCandidate).isFile()) continue
      } catch {
        continue
      }
      batches.push(this.loadBatchFromFile(realCandidate))
    }
    return this.sortBatches(batches)
  }

  private sortBatches(batches: Batch[]): Batch[] {
    return [...batches].sort((a, b) => {
      const orderDiff = BATCH_STATUS_ORDER[a.status] - BATCH_STATUS_ORDER[b.status]
      if (orderDiff !== 0) return orderDiff
      const aTime = a.status === 'done' && a.preparedAt ? a.preparedAt : a.updatedAt
      const bTime = b.status === 'done' && b.preparedAt ? b.preparedAt : b.updatedAt
      const timeCmp = compareTimestampsDesc(aTime, bTime)
      if (timeCmp !== 0) return timeCmp
      return a.id.localeCompare(b.id)
    })
  }

  private writeBatchFile(batchPath: string, batch: Batch): void {
    this.writeFileAtomic(batchPath, `${JSON.stringify(batch, null, 2)}\n`)
  }

  private wrapBatch(
    batch: Batch,
    recipes: Recipe[],
    inventory: InventoryItem[]
  ): BatchWithRequirements {
    return {
      batch,
      requirements:
        batch.status === 'in_progress'
          ? calculateBatchRequirements(batch, recipes, inventory)
          : null
    }
  }

  private resolveRecipeImageTarget(recipeDir: string, imagePath: string): {
    targetPath: string
    ext: string
  } {
    const { filename, ext } = parseImageRelativePath(imagePath)
    const imagesDir = path.join(recipeDir, 'images')
    const targetPath = path.join(imagesDir, filename)
    // Verify imagesDir and targetPath strictly stay inside recipeDir/images without escaping symlinks.
    const imagesReal = assertStrictlyInsideRoot(recipeDir, imagesDir)
    assertStrictlyInsideRoot(imagesReal, targetPath)
    return { targetPath, ext }
  }

  private readSourceImageBuffer(sourcePath: string): Buffer {
    if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
      throw new DietValidationError('sourcePath must be a non-empty string')
    }
    if (sourcePath.includes('\0')) {
      throw new DietValidationError('sourcePath must not contain null bytes')
    }
    const candidateAbs = path.isAbsolute(sourcePath)
      ? path.resolve(sourcePath)
      : path.resolve(this.vaultPath, sourcePath)
    const vaultReal = resolveRealPathWithClosestAncestor(this.vaultPath)
    const sourceReal = assertStrictlyInsideRoot(vaultReal, candidateAbs)

    const relFromVault = path.relative(vaultReal, sourceReal)
    const hasReservedSegment = relFromVault.split(path.sep).some((segment) => {
      const lower = segment.toLowerCase()
      return lower === '.pi' || lower === '.piframe'
    })
    if (hasReservedSegment) {
      throw new DietValidationError('sourcePath must not reference .pi/ or .piframe/')
    }

    if (!fs.existsSync(sourceReal)) {
      throw new DietNotFoundError(`Source image not found: ${sourcePath}`)
    }
    const stat = fs.statSync(sourceReal)
    if (!stat.isFile()) {
      throw new DietValidationError(`sourcePath must refer to a regular file: ${sourcePath}`)
    }
    const sourceBase = path.basename(sourceReal)
    if (sourceBase.startsWith('.')) {
      throw new DietValidationError(`sourcePath must not refer to a dotfile: ${sourcePath}`)
    }
    const sourceExt = path.extname(sourceReal).toLowerCase()
    if (!ALLOWED_IMAGE_EXT_SET.has(sourceExt)) {
      throw new DietValidationError(
        `Unsupported source image extension "${sourceExt || '(none)'}". Allowed: ${ALLOWED_IMAGE_EXTENSIONS.join(', ')}`
      )
    }
    if (stat.size === 0) {
      throw new DietValidationError('Source image file is empty')
    }
    if (stat.size > MAX_RECIPE_IMAGE_BYTES) {
      throw new DietValidationError(
        `Source image exceeds maximum allowed size of ${MAX_RECIPE_IMAGE_BYTES} bytes`
      )
    }
    return fs.readFileSync(sourceReal)
  }

  private resolveRegimeDayPath(date: string): string {
    validateCalendarDate(date)
    this.assertRootSafe()
    assertStrictlyInsideRoot(this.rootDir, this.regimeDir)
    const dayPath = path.join(this.regimeDir, `${date}.json`)
    assertStrictlyInsideRoot(this.regimeDir, dayPath)
    return dayPath
  }

  private cloneRegimeEntry(raw: unknown, fileLabel: string, expectedDate: string): RegimeEntry {
    if (!isPlainObject(raw)) {
      throw new DietValidationError(`Invalid regime entry in ${fileLabel}`)
    }
    const id = assertSafeId(raw.id, 'regime entry')
    const mealSlot = validateMealSlot(raw.mealSlot, 'mealSlot')
    const status = validateRegimeStatus(raw.status, 'status')
    let date = expectedDate
    if (raw.date !== undefined) {
      date = validateCalendarDate(raw.date, 'date')
      if (date !== expectedDate) {
        throw new DietValidationError(
          `Regime entry "${id}" date "${date}" does not match day file "${expectedDate}" in ${fileLabel}`
        )
      }
    }
    const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : nextTimestamp()
    const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt
    const consumedAt = typeof raw.consumedAt === 'string' ? raw.consumedAt : null
    const notes = typeof raw.notes === 'string' && raw.notes.trim().length > 0 ? raw.notes : undefined

    let consumedSnapshot: RegimeConsumedSnapshot | undefined
    if (isPlainObject(raw.consumedSnapshot)) {
      const rawSnap = raw.consumedSnapshot
      const rawMacros = isPlainObject(rawSnap.macros) ? rawSnap.macros : { protein: 0, carbs: 0, fat: 0 }
      let deductions: RegimeDeductionRecord[] = []
      if (rawSnap.deductions !== undefined) {
        if (!Array.isArray(rawSnap.deductions)) {
          throw new DietValidationError(
            `Invalid consumedSnapshot.deductions in ${fileLabel}: expected an array`
          )
        }
        deductions = rawSnap.deductions.map((d, idx) => {
          const field = `consumedSnapshot.deductions[${idx}]`
          if (!isPlainObject(d)) {
            throw new DietValidationError(`Invalid ${field} in ${fileLabel}: expected an object`)
          }
          if (typeof d.brand !== 'string') {
            throw new DietValidationError(`Field "${field}.brand" must be a string`)
          }
          return {
            inventoryItemId: assertSafeId(d.inventoryItemId, `${field}.inventoryItemId`),
            label: validateNonEmptyString(d.label, `${field}.label`),
            brand: d.brand,
            deductedQuantity: validatePositiveQuantity(
              d.deductedQuantity,
              `${field}.deductedQuantity`
            ),
            unit: validateUnit(d.unit, `${field}.unit`),
            remainingQuantity: roundQuantity(
              validateNonNegativeNumber(d.remainingQuantity, `${field}.remainingQuantity`)
            ),
            macros: validateMacros(d.macros, `${field}.macros`),
            macroBasis: validateMacroBasis(d.macroBasis, `${field}.macroBasis`)
          }
        })
      }
      consumedSnapshot = {
        title: typeof rawSnap.title === 'string' ? rawSnap.title : 'Unknown entry',
        macros: {
          protein: typeof rawMacros.protein === 'number' ? rawMacros.protein : 0,
          carbs: typeof rawMacros.carbs === 'number' ? rawMacros.carbs : 0,
          fat: typeof rawMacros.fat === 'number' ? rawMacros.fat : 0
        },
        kcal: typeof rawSnap.kcal === 'number' ? rawSnap.kcal : 0,
        ...(rawSnap.macrosUnavailable === true ? { macrosUnavailable: true } : {}),
        ...(typeof rawSnap.batchTitle === 'string' ? { batchTitle: rawSnap.batchTitle } : {}),
        ...(typeof rawSnap.multiplier === 'number' ? { multiplier: rawSnap.multiplier } : {}),
        deductions
      }
    }

    const base = {
      id,
      date,
      mealSlot,
      status,
      ...(notes !== undefined ? { notes } : {}),
      createdAt,
      updatedAt,
      consumedAt,
      ...(consumedSnapshot !== undefined ? { consumedSnapshot } : {})
    }

    if (raw.source === 'batch') {
      return {
        ...base,
        source: 'batch',
        batchId: assertSafeId(raw.batchId, 'batch'),
        dishId: assertSafeId(raw.dishId, 'dish'),
        portions: validatePositiveQuantity(raw.portions, 'portions')
      }
    }
    if (raw.source === 'cookbook') {
      const ingredientChoices: Record<string, 'primary' | 'alternative'> = {}
      if (raw.ingredientChoices !== undefined) {
        if (!isPlainObject(raw.ingredientChoices)) {
          throw new DietValidationError(
            `Invalid ingredientChoices in ${fileLabel}: expected an object`
          )
        }
        for (const [ingId, choice] of Object.entries(raw.ingredientChoices)) {
          if (choice !== 'primary' && choice !== 'alternative') {
            throw new DietValidationError(
              `Invalid ingredient choice "${String(choice)}" for "${ingId}" in ${fileLabel}`
            )
          }
          ingredientChoices[ingId] = choice
        }
      }
      return {
        ...base,
        source: 'cookbook',
        recipeId: assertSafeId(raw.recipeId, 'recipe'),
        portions: validatePositiveQuantity(raw.portions, 'portions'),
        multiplier: validateMultiplier(raw.multiplier, 'multiplier'),
        ingredientChoices
      }
    }
    if (raw.source === 'inventory') {
      return {
        ...base,
        source: 'inventory',
        inventoryItemId: assertSafeId(raw.inventoryItemId, 'inventory item'),
        quantity: validatePositiveQuantity(raw.quantity, 'quantity'),
        unit: validateUnit(raw.unit, 'unit')
      }
    }
    throw new DietValidationError(`Invalid regime entry source in ${fileLabel}`)
  }

  private readRegimeDayEntries(date: string): RegimeEntry[] {
    const dayPath = this.resolveRegimeDayPath(date)
    if (!fs.existsSync(dayPath)) {
      return []
    }
    const realPath = assertStrictlyInsideRoot(this.regimeDir, dayPath)
    const raw = fs.readFileSync(realPath, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new DietValidationError(`Failed to parse regime day file as JSON: ${date}.json`)
    }
    if (
      !isPlainObject(parsed) ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.entries) ||
      (parsed.date !== undefined && parsed.date !== date)
    ) {
      throw new DietValidationError(
        `Invalid regime day file schema for ${date}.json (expected { version: 1, date: "${date}", entries: [] })`
      )
    }
    return parsed.entries.map((entry) => this.cloneRegimeEntry(entry, `${date}.json`, date))
  }

  private readAllRegimeDays(): Map<string, RegimeEntry[]> {
    this.assertRootSafe()
    const days = new Map<string, RegimeEntry[]>()
    if (!fs.existsSync(this.regimeDir)) {
      return days
    }
    const regimeReal = assertStrictlyInsideRoot(this.rootDir, this.regimeDir)
    const dirEntries = fs.readdirSync(regimeReal)
    const dates: string[] = []
    for (const file of dirEntries) {
      if (file.startsWith('.') || !file.endsWith('.json')) continue
      const dateStem = file.slice(0, -5)
      if (!isValidCalendarDate(dateStem)) continue
      const candidate = path.join(regimeReal, file)
      try {
        const realCandidate = assertStrictlyInsideRoot(regimeReal, candidate)
        if (!fs.statSync(realCandidate).isFile()) continue
      } catch {
        continue
      }
      dates.push(dateStem)
    }
    dates.sort((a, b) => a.localeCompare(b))
    for (const date of dates) {
      const entries = this.readRegimeDayEntries(date)
      if (entries.length > 0) {
        days.set(date, entries)
      }
    }
    return days
  }

  private writeRegimeDayFile(date: string, entries: RegimeEntry[]): void {
    const dayPath = this.resolveRegimeDayPath(date)
    if (entries.length === 0) {
      if (fs.existsSync(dayPath)) {
        assertStrictlyInsideRoot(this.regimeDir, dayPath)
        if (fs.lstatSync(dayPath).isSymbolicLink()) {
          throw new DietValidationError(`Refusing to delete symlinked regime day file: ${date}.json`)
        }
        fs.unlinkSync(dayPath)
      }
      return
    }
    const file: RegimeDayFile = { version: 1, date, entries }
    this.writeFileAtomic(dayPath, `${JSON.stringify(file, null, 2)}\n`)
  }

  private throwConsumeBlocked(evalResult: RegimeEntryView, entry: RegimeEntry): never {
    if ((entry.source === 'cookbook' || entry.source === 'inventory') && evalResult.shortfalls.length > 0) {
      throw new DietInsufficientInventoryError({
        missingRecipeIds: [],
        shortfalls: evalResult.shortfalls,
        emptyBatch: false,
        prefix: 'Cannot consume regime entry due to insufficient inventory'
      })
    }
    throw new DietValidationError(evalResult.blockers.join(' ') || 'Cannot consume regime entry.')
  }

  private applyRegimeDeductions(
    inventory: InventoryItem[],
    plannedDeductions: BatchPlannedDeduction[],
    consumedAtIso: string
  ): { updatedInventory: InventoryItem[]; deductions: RegimeDeductionRecord[] } {
    const baseByItemId = new Map<string, number>()
    for (const planned of plannedDeductions) {
      baseByItemId.set(
        planned.inventoryItemId,
        (baseByItemId.get(planned.inventoryItemId) ?? 0) + planned.deductedBase
      )
    }

    const updatedInventory: InventoryItem[] = []
    const deductions: RegimeDeductionRecord[] = []
    for (const item of inventory) {
      const deductedBase = baseByItemId.get(item.id)
      if (deductedBase === undefined) {
        updatedInventory.push(this.cloneInventoryItem(item))
        continue
      }
      const unitInfo = getUnitFamily(item.unit)
      const deductedInUnit = deductedBase / unitInfo.toBaseFactor
      const rawRemaining = item.quantity - deductedInUnit
      const remainingQuantity = rawRemaining <= EPSILON ? 0 : roundQuantity(rawRemaining)
      const deductedQuantity =
        remainingQuantity === 0 ? roundQuantity(item.quantity) : roundQuantity(deductedInUnit)

      updatedInventory.push({
        ...this.cloneInventoryItem(item),
        quantity: remainingQuantity,
        updatedAt: consumedAtIso
      })
      deductions.push({
        inventoryItemId: item.id,
        label: item.label,
        brand: item.brand,
        deductedQuantity,
        unit: item.unit,
        remainingQuantity,
        macros: { ...item.macros },
        macroBasis: { ...item.macroBasis }
      })
    }
    return { updatedInventory, deductions }
  }

  private buildConsumedSnapshot(
    entry: RegimeEntry,
    evalResult: RegimeEntryView,
    ctx: RegimeEvaluationContext,
    deductions: RegimeDeductionRecord[]
  ): RegimeConsumedSnapshot {
    const snapshot: RegimeConsumedSnapshot = {
      title: evalResult.title,
      macros: { ...evalResult.macros },
      kcal: evalResult.kcal,
      deductions
    }
    if (evalResult.macrosUnavailable) {
      snapshot.macrosUnavailable = true
    }
    if (entry.source === 'batch') {
      const usage = ctx.batchPortionUsage[batchDishUsageKey(entry.batchId, entry.dishId)]
      if (usage) {
        snapshot.batchTitle = usage.batchTitle
        snapshot.multiplier = usage.multiplier
      }
    } else if (entry.source === 'cookbook') {
      snapshot.multiplier = entry.multiplier
    }
    return snapshot
  }

  private normalizeBatchDish(
    raw: BatchDishInput,
    recipeMap: Map<string, Recipe>,
    inventory: InventoryItem[],
    existingChoices?: Record<string, 'primary' | 'alternative'>
  ): BatchDish {
    if (!isPlainObject(raw)) {
      throw new DietValidationError('Batch dish entry must be an object')
    }
    const recipeId = assertSafeId(raw.recipeId, 'recipe')
    const recipe = recipeMap.get(recipeId)
    if (!recipe) {
      throw new DietNotFoundError(`Recipe not found: "${recipeId}"`)
    }
    const dishId =
      raw.dishId !== undefined ? assertSafeId(raw.dishId, 'dish') : generateId('dsh')
    const portions = validatePositiveQuantity(raw.portions, 'portions')
    const multiplier = validateMultiplier(raw.multiplier, 'multiplier')
    const validatedExplicit = validateIngredientChoicesMap(
      raw.ingredientChoices,
      recipe,
      'ingredientChoices'
    )
    const mergedSticky: Record<string, 'primary' | 'alternative'> = {
      ...(existingChoices ?? {}),
      ...validatedExplicit
    }
    const ingredientChoices = resolveSmartIngredientChoices(
      recipe,
      portions * multiplier,
      inventory,
      mergedSticky
    )
    return {
      dishId,
      recipeId,
      portions,
      multiplier,
      ingredientChoices
    }
  }

  // ---------------------------------------------------------------------------
  // Snapshot
  // ---------------------------------------------------------------------------

  getSnapshot(): DietSnapshot {
    const inventory = this.readInventoryItems()
    const recipes = this.readAllRecipes()
    const batchesRaw = this.readAllBatchesRaw()
    const batches = batchesRaw.map((batch) => this.wrapBatch(batch, recipes, inventory))
    const regimeDays = this.readAllRegimeDays()
    const regimeDates = Array.from(regimeDays.keys())
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const batchPortionUsage = computeBatchPortionUsage(batchesRaw, recipes, allRegimeEntries)
    return { inventory, recipes, batches, batchPortionUsage, regimeDates }
  }

  // ---------------------------------------------------------------------------
  // Inventory
  // ---------------------------------------------------------------------------

  listInventory(filter?: { query?: string; inStockOnly?: boolean; label?: string }): InventoryItem[] {
    let items = this.readInventoryItems()
    if (filter?.inStockOnly) {
      items = items.filter((item) => item.quantity > 0)
    }
    if (filter?.label !== undefined && filter.label.trim().length > 0) {
      const targetLabel = normalizeLabel(filter.label)
      items = items.filter((item) => normalizeLabel(item.label) === targetLabel)
    }
    if (filter?.query !== undefined && filter.query.trim().length > 0) {
      const q = filter.query.trim().toLowerCase()
      items = items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.brand.toLowerCase().includes(q) ||
          (item.notes?.toLowerCase().includes(q) ?? false)
      )
    }
    items.sort((a, b) => {
      const labelCmp = a.label.localeCompare(b.label)
      if (labelCmp !== 0) return labelCmp
      const brandCmp = a.brand.localeCompare(b.brand)
      if (brandCmp !== 0) return brandCmp
      return a.id.localeCompare(b.id)
    })
    return items
  }

  addInventoryItem(input: AddInventoryItemInput): InventoryItem {
    if (!isPlainObject(input)) {
      throw new DietValidationError('addInventoryItem input must be an object')
    }
    const items = this.readInventoryItems()
    const created = this.buildInventoryItem(input)
    items.push(created)
    this.writeInventoryItems(items)
    return this.cloneInventoryItem(created)
  }

  updateInventoryItem(id: string, patch: UpdateInventoryItemInput): InventoryItem {
    assertSafeId(id, 'inventory item')
    if (!isPlainObject(patch)) {
      throw new DietValidationError('updateInventoryItem patch must be an object')
    }
    const items = this.readInventoryItems()
    const idx = items.findIndex((item) => item.id === id)
    if (idx === -1) {
      throw new DietNotFoundError(`Inventory item not found: "${id}"`)
    }
    const existing = items[idx]
    checkExpectedUpdatedAt(existing.updatedAt, patch.expectedUpdatedAt, 'inventory item', id)

    const updated: InventoryItem = {
      ...existing,
      label: patch.label !== undefined ? validateNonEmptyString(patch.label, 'label') : existing.label,
      brand: patch.brand !== undefined ? validateBrand(patch.brand) : existing.brand,
      quantity:
        patch.quantity !== undefined
          ? roundQuantity(validateNonNegativeNumber(patch.quantity, 'quantity'))
          : existing.quantity,
      unit: patch.unit !== undefined ? validateUnit(patch.unit, 'unit') : existing.unit,
      macros:
        patch.macros !== undefined ? validateMacros(patch.macros, 'macros') : { ...existing.macros },
      macroBasis:
        patch.macroBasis !== undefined
          ? validateMacroBasis(patch.macroBasis, 'macroBasis')
          : { ...existing.macroBasis },
      updatedAt: nextTimestamp(existing.updatedAt)
    }

    if (patch.notes === null) {
      delete updated.notes
    } else if (patch.notes !== undefined) {
      const notes = validateOptionalText(patch.notes, 'notes')
      if (notes === undefined) {
        delete updated.notes
      } else {
        updated.notes = notes
      }
    }

    items[idx] = updated
    this.writeInventoryItems(items)
    return this.cloneInventoryItem(updated)
  }

  restockInventoryItem(input: RestockInventoryItemInput): RestockResult {
    if (!isPlainObject(input)) {
      throw new DietValidationError('restockInventoryItem input must be an object')
    }
    const quantity = validatePositiveQuantity(input.quantity, 'quantity')
    const restockUnit = validateUnit(input.unit, 'unit')
    const items = this.readInventoryItems()

    const applyRestock = (target: InventoryItem): RestockResult => {
      const from = getUnitFamily(restockUnit)
      const to = getUnitFamily(target.unit)
      if (from.family !== to.family) {
        throw new DietUnitMismatchError(
          `Cannot restock "${target.label}" (${target.id}) in "${restockUnit}": item uses incompatible unit "${target.unit}"`,
          restockUnit,
          [toCandidate(target)]
        )
      }
      const addedInTargetUnit = (input.quantity * from.toBaseFactor) / to.toBaseFactor
      const updated: InventoryItem = {
        ...target,
        quantity: roundQuantity(target.quantity + addedInTargetUnit),
        macros: { ...target.macros },
        macroBasis: { ...target.macroBasis },
        updatedAt: nextTimestamp(target.updatedAt)
      }
      if (input.notes !== undefined) {
        const notes = validateOptionalText(input.notes, 'notes')
        if (notes === undefined) {
          delete updated.notes
        } else {
          updated.notes = notes
        }
      }
      const idx = items.findIndex((it) => it.id === target.id)
      items[idx] = updated
      this.writeInventoryItems(items)
      return {
        item: this.cloneInventoryItem(updated),
        created: false,
        addedQuantity: quantity,
        addedUnit: restockUnit
      }
    }

    // Rule 1: Explicit id provided.
    if (input.id !== undefined) {
      const id = assertSafeId(input.id, 'inventory item')
      const target = items.find((item) => item.id === id)
      if (!target) {
        throw new DietNotFoundError(`Inventory item not found: "${id}"`)
      }
      return applyRestock(target)
    }

    // Rule 2: Match by (label, optional brand).
    const label = validateNonEmptyString(input.label, 'label')
    const normLabel = normalizeLabel(label)
    const labelMatches = items.filter((item) => normalizeLabel(item.label) === normLabel)
    const hasExplicitBrand = input.brand !== undefined && input.brand.trim().length > 0
    const normBrand = normalizeBrand(input.brand)
    const scopedCandidates = hasExplicitBrand
      ? labelMatches.filter((item) => normalizeBrand(item.brand) === normBrand)
      : labelMatches

    const compatible = scopedCandidates.filter((item) => areUnitsCompatible(item.unit, restockUnit))
    const incompatible = scopedCandidates.filter((item) => !areUnitsCompatible(item.unit, restockUnit))

    if (compatible.length === 0 && incompatible.length > 0) {
      const sortedIncompatible = incompatible
        .map(toCandidate)
        .sort((a, b) => a.id.localeCompare(b.id))
      throw new DietUnitMismatchError(
        `Cannot restock "${label}" in "${restockUnit}": existing matching item(s) use incompatible units (${sortedIncompatible.map((c) => `${c.id}: ${c.unit}`).join(', ')})`,
        restockUnit,
        sortedIncompatible
      )
    }

    if (compatible.length === 0 && incompatible.length === 0) {
      if (input.macros === undefined) {
        throw new DietValidationError(
          `No matching inventory item found for "${label}". Provide "macros" to create a new item, or specify an existing "id".`
        )
      }
      const created = this.buildInventoryItem(
        {
          label,
          brand: input.brand,
          quantity: input.quantity,
          unit: restockUnit,
          macros: input.macros,
          macroBasis: input.macroBasis,
          notes: input.notes
        },
        restockUnit
      )
      items.push(created)
      this.writeInventoryItems(items)
      return {
        item: this.cloneInventoryItem(created),
        created: true,
        addedQuantity: quantity,
        addedUnit: restockUnit
      }
    }

    const pickMostRecent = (candidates: InventoryItem[]): InventoryItem => {
      return [...candidates].sort((a, b) => {
        const timeCmp = compareTimestampsDesc(a.updatedAt, b.updatedAt)
        if (timeCmp !== 0) return timeCmp
        return a.id.localeCompare(b.id)
      })[0]
    }

    if (hasExplicitBrand || compatible.length === 1) {
      return applyRestock(pickMostRecent(compatible))
    }

    const distinctBrands = new Set(compatible.map((item) => normalizeBrand(item.brand)))
    if (distinctBrands.size === 1) {
      return applyRestock(pickMostRecent(compatible))
    }

    const unbranded = compatible.filter((item) => normalizeBrand(item.brand) === '')
    if (unbranded.length > 0) {
      return applyRestock(pickMostRecent(unbranded))
    }

    const candidates = compatible.map(toCandidate).sort((a, b) => {
      const brandCmp = a.brand.localeCompare(b.brand)
      if (brandCmp !== 0) return brandCmp
      return a.id.localeCompare(b.id)
    })
    throw new DietAmbiguousInventoryError(
      `Multiple branded inventory items match "${label}". Specify "id" or "brand": ${candidates.map((c) => `${c.id} (${c.brand || 'unbranded'})`).join(', ')}`,
      candidates
    )
  }

  deleteInventoryItem(id: string): { deleted: true; id: string } {
    assertSafeId(id, 'inventory item')
    const items = this.readInventoryItems()
    const next = items.filter((item) => item.id !== id)
    if (next.length === items.length) {
      throw new DietNotFoundError(`Inventory item not found: "${id}"`)
    }
    this.writeInventoryItems(next)
    return { deleted: true, id }
  }

  // ---------------------------------------------------------------------------
  // Recipes
  // ---------------------------------------------------------------------------

  listRecipes(filter?: { query?: string; tag?: string; canMakeNow?: boolean }): Recipe[] {
    let recipes = this.readAllRecipes()
    if (filter?.tag !== undefined && filter.tag.trim().length > 0) {
      const targetTag = filter.tag.trim().toLowerCase()
      recipes = recipes.filter((recipe) =>
        recipe.tags.some((tag) => tag.toLowerCase() === targetTag)
      )
    }
    if (filter?.query !== undefined && filter.query.trim().length > 0) {
      const q = filter.query.trim().toLowerCase()
      recipes = recipes.filter(
        (recipe) =>
          recipe.title.toLowerCase().includes(q) ||
          recipe.tags.some((tag) => tag.toLowerCase().includes(q)) ||
          (recipe.servingsNote?.toLowerCase().includes(q) ?? false) ||
          recipe.instructions.toLowerCase().includes(q) ||
          recipe.ingredients.some(
            (ing) =>
              ing.primary.label.toLowerCase().includes(q) ||
              (ing.primary.brand?.toLowerCase().includes(q) ?? false) ||
              (ing.alternative?.label.toLowerCase().includes(q) ?? false) ||
              (ing.alternative?.brand?.toLowerCase().includes(q) ?? false)
          )
      )
    }
    if (filter?.canMakeNow) {
      const inventory = this.readInventoryItems()
      recipes = recipes.filter((recipe) => canMakeRecipeNow(recipe, inventory, 1))
    }
    return recipes
  }

  getRecipe(id: string): Recipe | null {
    assertSafeId(id, 'recipe')
    const dir = this.findRecipeDir(id)
    if (!dir) return null
    return this.loadRecipeFromDir(dir)
  }

  createRecipe(input: CreateRecipeInput): Recipe {
    if (!isPlainObject(input)) {
      throw new DietValidationError('createRecipe input must be an object')
    }
    const title = validateNonEmptyString(input.title, 'title')
    const tags = validateTags(input.tags)
    const servingsNote = validateOptionalText(input.servingsNote, 'servingsNote')
    const prepMinutes =
      input.prepMinutes !== undefined
        ? validateNonNegativeNumber(input.prepMinutes, 'prepMinutes')
        : undefined
    const cookMinutes =
      input.cookMinutes !== undefined
        ? validateNonNegativeNumber(input.cookMinutes, 'cookMinutes')
        : undefined
    const ingredients = normalizeIngredients(input.ingredients)
    const instructions =
      input.instructions !== undefined
        ? typeof input.instructions === 'string'
          ? input.instructions.trim()
          : (() => {
              throw new DietValidationError('Field "instructions" must be a string')
            })()
        : ''

    let macrosPerPortion: Macros
    let macrosAutoCalculated: boolean
    if (input.autoCalculateMacros === true) {
      const calc = calculateRecipeMacrosFromInventory(ingredients, this.readInventoryItems())
      macrosPerPortion = calc.macrosPerPortion
      macrosAutoCalculated = true
    } else if (input.macrosPerPortion !== undefined) {
      macrosPerPortion = validateMacros(input.macrosPerPortion, 'macrosPerPortion')
      macrosAutoCalculated = false
    } else {
      macrosPerPortion = { protein: 0, carbs: 0, fat: 0 }
      macrosAutoCalculated = false
    }

    const now = nextTimestamp()
    const id = generateId('rcp')
    const recipe: Recipe = {
      id,
      title,
      tags,
      ingredients,
      macrosPerPortion,
      macrosAutoCalculated,
      instructions,
      images: [],
      createdAt: now,
      updatedAt: now
    }
    if (servingsNote !== undefined) recipe.servingsNote = servingsNote
    if (prepMinutes !== undefined) recipe.prepMinutes = prepMinutes
    if (cookMinutes !== undefined) recipe.cookMinutes = cookMinutes

    const recipeDir = path.join(this.recipesDir, `${slugifyTitle(title)}--${id}`)
    const recipeMdPath = path.join(recipeDir, 'recipe.md')
    this.writeFileAtomic(recipeMdPath, serializeRecipeMarkdown(recipe))
    return recipe
  }

  updateRecipe(id: string, patch: UpdateRecipeInput): Recipe {
    assertSafeId(id, 'recipe')
    if (!isPlainObject(patch)) {
      throw new DietValidationError('updateRecipe patch must be an object')
    }
    const existingDir = this.findRecipeDir(id)
    if (!existingDir) {
      throw new DietNotFoundError(`Recipe not found: "${id}"`)
    }
    const existing = this.loadRecipeFromDir(existingDir)
    checkExpectedUpdatedAt(existing.updatedAt, patch.expectedUpdatedAt, 'recipe', id)

    const title = patch.title !== undefined ? validateNonEmptyString(patch.title, 'title') : existing.title
    const tags = patch.tags !== undefined ? validateTags(patch.tags) : [...existing.tags]
    const ingredients =
      patch.ingredients !== undefined ? normalizeIngredients(patch.ingredients) : existing.ingredients
    const instructions =
      patch.instructions !== undefined
        ? typeof patch.instructions === 'string'
          ? patch.instructions.trim()
          : (() => {
              throw new DietValidationError('Field "instructions" must be a string')
            })()
        : existing.instructions

    if (
      patch.macrosAutoCalculated !== undefined &&
      typeof patch.macrosAutoCalculated !== 'boolean'
    ) {
      throw new DietValidationError('Field "macrosAutoCalculated" must be a boolean')
    }

    let macrosPerPortion = { ...existing.macrosPerPortion }
    let macrosAutoCalculated = existing.macrosAutoCalculated
    if (patch.autoCalculateMacros === true) {
      const calc = calculateRecipeMacrosFromInventory(ingredients, this.readInventoryItems())
      macrosPerPortion = calc.macrosPerPortion
      macrosAutoCalculated = true
    } else if (patch.macrosPerPortion !== undefined) {
      macrosPerPortion = validateMacros(patch.macrosPerPortion, 'macrosPerPortion')
      macrosAutoCalculated = patch.macrosAutoCalculated ?? false
    } else if (patch.macrosAutoCalculated !== undefined) {
      macrosAutoCalculated = patch.macrosAutoCalculated
    }

    const updated: Recipe = {
      id: existing.id,
      title,
      tags,
      ingredients,
      macrosPerPortion,
      macrosAutoCalculated,
      instructions,
      images: [...existing.images],
      createdAt: existing.createdAt,
      updatedAt: nextTimestamp(existing.updatedAt)
    }

    const servingsNote =
      patch.servingsNote === null
        ? undefined
        : patch.servingsNote !== undefined
          ? validateOptionalText(patch.servingsNote, 'servingsNote')
          : existing.servingsNote
    if (servingsNote !== undefined) updated.servingsNote = servingsNote

    const prepMinutes =
      patch.prepMinutes === null
        ? undefined
        : patch.prepMinutes !== undefined
          ? validateNonNegativeNumber(patch.prepMinutes, 'prepMinutes')
          : existing.prepMinutes
    if (prepMinutes !== undefined) updated.prepMinutes = prepMinutes

    const cookMinutes =
      patch.cookMinutes === null
        ? undefined
        : patch.cookMinutes !== undefined
          ? validateNonNegativeNumber(patch.cookMinutes, 'cookMinutes')
          : existing.cookMinutes
    if (cookMinutes !== undefined) updated.cookMinutes = cookMinutes

    const nextDir = path.join(path.dirname(existingDir), `${slugifyTitle(title)}--${id}`)
    const needsRename = nextDir !== existingDir
    if (needsRename) {
      assertStrictlyInsideRoot(this.recipesDir, nextDir)
      if (fs.existsSync(nextDir)) {
        throw new DietConflictError(`Target recipe folder already exists for "${id}"`)
      }
    }

    this.writeFileAtomic(path.join(existingDir, 'recipe.md'), serializeRecipeMarkdown(updated))
    if (needsRename) {
      fs.renameSync(existingDir, nextDir)
    }
    updated.images = this.discoverRecipeImages(needsRename ? nextDir : existingDir)
    return updated
  }

  deleteRecipe(id: string): { deleted: true; id: string } {
    assertSafeId(id, 'recipe')
    const recipeDir = this.findRecipeDir(id)
    if (!recipeDir) {
      throw new DietNotFoundError(`Recipe not found: "${id}"`)
    }
    const blocking = this.readAllBatchesRaw().filter(
      (batch) =>
        batch.status === 'in_progress' && batch.dishes.some((dish) => dish.recipeId === id)
    )
    if (blocking.length > 0) {
      const desc = blocking.map((batch) => `${batch.id} ("${batch.title}")`).join(', ')
      throw new DietConflictError(
        `Cannot delete recipe "${id}" because it is referenced by in-progress batch(es): ${desc}`
      )
    }
    assertStrictlyInsideRoot(this.recipesDir, recipeDir)
    if (fs.lstatSync(recipeDir).isSymbolicLink()) {
      throw new DietValidationError(`Refusing to delete symlinked recipe directory: ${id}`)
    }
    fs.rmSync(recipeDir, { recursive: true, force: false })
    return { deleted: true, id }
  }

  calculateRecipeMacros(ingredients: RecipeIngredient[]): CalculateRecipeMacrosResult {
    const normalized = normalizeIngredients(ingredients)
    return calculateRecipeMacrosFromInventory(normalized, this.readInventoryItems())
  }

  // ---------------------------------------------------------------------------
  // Recipe Images
  // ---------------------------------------------------------------------------

  addRecipeImage(
    recipeId: string,
    input: { filename: string; base64?: string; sourcePath?: string }
  ): { imagePath: string; markdown: string } {
    assertSafeId(recipeId, 'recipe')
    if (!isPlainObject(input)) {
      throw new DietValidationError('addRecipeImage input must be an object')
    }
    const recipeDir = this.findRecipeDir(recipeId)
    if (!recipeDir) {
      throw new DietNotFoundError(`Recipe not found: "${recipeId}"`)
    }

    const { safeName, ext, altText } = sanitizeImageFilename(input.filename)
    const hasBase64 = input.base64 !== undefined
    const hasSourcePath = input.sourcePath !== undefined
    if (hasBase64 && hasSourcePath) {
      throw new DietValidationError('Provide either base64 or sourcePath, not both')
    }
    if (!hasBase64 && !hasSourcePath) {
      throw new DietValidationError('Either base64 or sourcePath must be provided')
    }

    const bytes = hasSourcePath
      ? this.readSourceImageBuffer(input.sourcePath!)
      : decodeBase64Image(input.base64!)

    const imagesDir = path.join(recipeDir, 'images')
    assertStrictlyInsideRoot(recipeDir, imagesDir)

    const stem = safeName.slice(0, safeName.length - ext.length)
    let finalName = safeName
    let suffix = 2
    while (fs.existsSync(path.join(imagesDir, finalName))) {
      finalName = `${stem}-${suffix}${ext}`
      suffix++
    }

    const targetPath = path.join(imagesDir, finalName)
    this.writeFileAtomic(targetPath, bytes)
    const imagePath = `images/${finalName}`
    return {
      imagePath,
      markdown: `![${altText}](${imagePath})`
    }
  }

  readRecipeImage(recipeId: string, imagePath: string): { dataUrl: string; mimeType: string } {
    assertSafeId(recipeId, 'recipe')
    const recipeDir = this.findRecipeDir(recipeId)
    if (!recipeDir) {
      throw new DietNotFoundError(`Recipe not found: "${recipeId}"`)
    }
    const { targetPath, ext } = this.resolveRecipeImageTarget(recipeDir, imagePath)
    if (!fs.existsSync(targetPath)) {
      throw new DietNotFoundError(`Recipe image not found: "${imagePath}"`)
    }
    const stat = fs.statSync(targetPath)
    if (!stat.isFile()) {
      throw new DietValidationError(`Recipe image path is not a file: "${imagePath}"`)
    }
    if (stat.size > MAX_RECIPE_IMAGE_BYTES) {
      throw new DietValidationError(
        `Recipe image exceeds maximum allowed size of ${MAX_RECIPE_IMAGE_BYTES} bytes`
      )
    }
    const mimeType = IMAGE_MIME_BY_EXT[ext]
    const bytes = fs.readFileSync(targetPath)
    return {
      mimeType,
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`
    }
  }

  deleteRecipeImage(recipeId: string, imagePath: string): { deleted: true; imagePath: string } {
    assertSafeId(recipeId, 'recipe')
    const recipeDir = this.findRecipeDir(recipeId)
    if (!recipeDir) {
      throw new DietNotFoundError(`Recipe not found: "${recipeId}"`)
    }
    const { targetPath } = this.resolveRecipeImageTarget(recipeDir, imagePath)
    if (!fs.existsSync(targetPath)) {
      throw new DietNotFoundError(`Recipe image not found: "${imagePath}"`)
    }
    if (fs.lstatSync(targetPath).isSymbolicLink()) {
      throw new DietValidationError(`Refusing to delete symlinked image: "${imagePath}"`)
    }
    fs.unlinkSync(targetPath)
    return { deleted: true, imagePath }
  }

  // ---------------------------------------------------------------------------
  // Batches
  // ---------------------------------------------------------------------------

  listBatches(filter?: { status?: BatchStatus }): BatchWithRequirements[] {
    let batches = this.readAllBatchesRaw()
    if (filter?.status !== undefined) {
      batches = batches.filter((batch) => batch.status === filter.status)
    }
    const hasActive = batches.some((batch) => batch.status === 'in_progress')
    const recipes = hasActive ? this.readAllRecipes() : []
    const inventory = hasActive ? this.readInventoryItems() : []
    return batches.map((batch) => this.wrapBatch(batch, recipes, inventory))
  }

  getBatch(id: string): BatchWithRequirements | null {
    assertSafeId(id, 'batch')
    const batchPath = this.findBatchFile(id)
    if (!batchPath) return null
    const batch = this.loadBatchFromFile(batchPath)
    if (batch.status !== 'in_progress') {
      return { batch, requirements: null }
    }
    return this.wrapBatch(batch, this.readAllRecipes(), this.readInventoryItems())
  }

  createBatch(input: CreateBatchInput): BatchWithRequirements {
    if (!isPlainObject(input)) {
      throw new DietValidationError('createBatch input must be an object')
    }
    const title = validateNonEmptyString(input.title, 'title')
    const notes = validateOptionalText(input.notes, 'notes')
    const recipes = this.readAllRecipes()
    const inventory = this.readInventoryItems()
    const recipeMap = new Map<string, Recipe>()
    for (const recipe of recipes) {
      recipeMap.set(recipe.id, recipe)
    }

    const rawDishes = input.dishes ?? []
    if (!Array.isArray(rawDishes)) {
      throw new DietValidationError('Field "dishes" must be an array')
    }
    const seenDishIds = new Set<string>()
    const dishes: BatchDish[] = rawDishes.map((raw) => {
      const dish = this.normalizeBatchDish(raw, recipeMap, inventory)
      if (seenDishIds.has(dish.dishId)) {
        throw new DietValidationError(`Duplicate dish id "${dish.dishId}"`)
      }
      seenDishIds.add(dish.dishId)
      return dish
    })

    const now = nextTimestamp()
    const id = generateId('bat')
    const batch: Batch = {
      id,
      title,
      status: 'in_progress',
      dishes,
      createdAt: now,
      updatedAt: now,
      preparedAt: null,
      cancelledAt: null
    }
    if (notes !== undefined) {
      batch.notes = notes
    }

    const batchPath = path.join(this.batchesDir, `${slugifyTitle(title)}--${id}.json`)
    this.writeBatchFile(batchPath, batch)
    return this.wrapBatch(batch, recipes, inventory)
  }

  updateBatch(id: string, patch: UpdateBatchInput): BatchWithRequirements {
    assertSafeId(id, 'batch')
    if (!isPlainObject(patch)) {
      throw new DietValidationError('updateBatch patch must be an object')
    }
    const existingPath = this.findBatchFile(id)
    if (!existingPath) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    const existing = this.loadBatchFromFile(existingPath)
    if (existing.status !== 'in_progress') {
      throw new DietConflictError(
        `Cannot modify batch "${id}" because its status is "${existing.status}"`
      )
    }
    checkExpectedUpdatedAt(existing.updatedAt, patch.expectedUpdatedAt, 'batch', id)

    if (
      patch.dishes !== undefined &&
      (patch.addDishes !== undefined ||
        patch.removeDishIds !== undefined ||
        patch.updateDishes !== undefined)
    ) {
      throw new DietValidationError(
        'Cannot combine full "dishes" replacement with addDishes/removeDishIds/updateDishes'
      )
    }

    const recipes = this.readAllRecipes()
    const inventory = this.readInventoryItems()
    const recipeMap = new Map<string, Recipe>()
    for (const recipe of recipes) {
      recipeMap.set(recipe.id, recipe)
    }

    const title = patch.title !== undefined ? validateNonEmptyString(patch.title, 'title') : existing.title
    let dishes: BatchDish[]

    if (patch.dishes !== undefined) {
      if (!Array.isArray(patch.dishes)) {
        throw new DietValidationError('Field "dishes" must be an array')
      }
      const existingById = new Map(existing.dishes.map((dish) => [dish.dishId, dish]))
      const seenDishIds = new Set<string>()
      dishes = patch.dishes.map((raw) => {
        const prev =
          raw.dishId !== undefined ? existingById.get(raw.dishId) : undefined
        const preservedChoices =
          prev && prev.recipeId === raw.recipeId ? prev.ingredientChoices : undefined
        const dish = this.normalizeBatchDish(raw, recipeMap, inventory, preservedChoices)
        if (seenDishIds.has(dish.dishId)) {
          throw new DietValidationError(`Duplicate dish id "${dish.dishId}"`)
        }
        seenDishIds.add(dish.dishId)
        return dish
      })
    } else {
      dishes = existing.dishes.map((dish) => ({
        ...dish,
        ingredientChoices: { ...dish.ingredientChoices }
      }))

      if (patch.removeDishIds !== undefined) {
        if (!Array.isArray(patch.removeDishIds)) {
          throw new DietValidationError('Field "removeDishIds" must be an array')
        }
        for (const removeId of patch.removeDishIds) {
          assertSafeId(removeId, 'dish')
          const before = dishes.length
          dishes = dishes.filter((dish) => dish.dishId !== removeId)
          if (dishes.length === before) {
            throw new DietNotFoundError(`Dish "${removeId}" not found in batch "${id}"`)
          }
        }
      }

      if (patch.updateDishes !== undefined) {
        if (!Array.isArray(patch.updateDishes)) {
          throw new DietValidationError('Field "updateDishes" must be an array')
        }
        for (const upd of patch.updateDishes) {
          if (!isPlainObject(upd)) {
            throw new DietValidationError('updateDishes entry must be an object')
          }
          const dishId = assertSafeId(upd.dishId, 'dish')
          const idx = dishes.findIndex((dish) => dish.dishId === dishId)
          if (idx === -1) {
            throw new DietNotFoundError(`Dish "${dishId}" not found in batch "${id}"`)
          }
          const current = dishes[idx]
          const recipe = recipeMap.get(current.recipeId)
          if (!recipe) {
            throw new DietNotFoundError(`Recipe not found: "${current.recipeId}"`)
          }
          const portions =
            upd.portions !== undefined
              ? validatePositiveQuantity(upd.portions, 'portions')
              : current.portions
          const multiplier =
            upd.multiplier !== undefined
              ? validateMultiplier(upd.multiplier, 'multiplier')
              : current.multiplier ?? 1
          const validatedPatchChoices = validateIngredientChoicesMap(
            upd.ingredientChoices,
            recipe,
            'ingredientChoices'
          )
          const mergedSticky: Record<string, 'primary' | 'alternative'> = {
            ...current.ingredientChoices,
            ...validatedPatchChoices
          }
          dishes[idx] = {
            ...current,
            portions,
            multiplier,
            ingredientChoices: resolveSmartIngredientChoices(
              recipe,
              portions * multiplier,
              inventory,
              mergedSticky
            )
          }
        }
      }

      if (patch.addDishes !== undefined) {
        if (!Array.isArray(patch.addDishes)) {
          throw new DietValidationError('Field "addDishes" must be an array')
        }
        const seenDishIds = new Set(dishes.map((dish) => dish.dishId))
        for (const raw of patch.addDishes) {
          const added = this.normalizeBatchDish(raw, recipeMap, inventory)
          if (seenDishIds.has(added.dishId)) {
            throw new DietValidationError(`Duplicate dish id "${added.dishId}"`)
          }
          seenDishIds.add(added.dishId)
          dishes.push(added)
        }
      }
    }

    const updated: Batch = {
      ...existing,
      title,
      dishes,
      updatedAt: nextTimestamp(existing.updatedAt)
    }
    if (patch.notes === null) {
      delete updated.notes
    } else if (patch.notes !== undefined) {
      const notes = validateOptionalText(patch.notes, 'notes')
      if (notes === undefined) {
        delete updated.notes
      } else {
        updated.notes = notes
      }
    }

    const nextPath = path.join(path.dirname(existingPath), `${slugifyTitle(title)}--${id}.json`)
    const needsRename = nextPath !== existingPath
    if (needsRename) {
      assertStrictlyInsideRoot(this.batchesDir, nextPath)
      if (fs.existsSync(nextPath)) {
        throw new DietConflictError(`Target batch file already exists for "${id}"`)
      }
    }

    this.writeBatchFile(existingPath, updated)
    if (needsRename) {
      fs.renameSync(existingPath, nextPath)
    }
    return this.wrapBatch(updated, recipes, inventory)
  }

  completeBatch(id: string, opts?: CompleteBatchOptions): BatchWithRequirements {
    assertSafeId(id, 'batch')
    const batchPath = this.findBatchFile(id)
    if (!batchPath) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    const existing = this.loadBatchFromFile(batchPath)
    if (existing.status !== 'in_progress') {
      throw new DietConflictError(
        `Cannot complete batch "${id}" because its status is "${existing.status}"`
      )
    }
    const nowIso = nextTimestamp(existing.updatedAt)
    const preparedAt =
      opts?.preparedAt !== undefined
        ? validateIsoTimestamp(opts.preparedAt, 'preparedAt')
        : nowIso

    const recipes = this.readAllRecipes()
    const inventory = this.readInventoryItems()
    // Re-validates strictly and throws DietInsufficientInventoryError before any write.
    const { updatedInventory, completedSnapshot } = applyBatchDeductions(
      existing,
      recipes,
      inventory,
      preparedAt
    )

    const completed: Batch = {
      ...existing,
      status: 'done',
      preparedAt,
      cancelledAt: null,
      updatedAt: nowIso,
      completedSnapshot
    }

    // Write inventory.json atomically FIRST before freezing the batch file.
    this.writeInventoryItems(updatedInventory)
    this.writeBatchFile(batchPath, completed)
    return { batch: completed, requirements: null }
  }

  cancelBatch(id: string): BatchWithRequirements {
    assertSafeId(id, 'batch')
    const batchPath = this.findBatchFile(id)
    if (!batchPath) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    const existing = this.loadBatchFromFile(batchPath)
    if (existing.status !== 'in_progress') {
      throw new DietConflictError(
        `Cannot cancel batch "${id}" because its status is "${existing.status}"`
      )
    }
    const nowIso = nextTimestamp(existing.updatedAt)
    const cancelled: Batch = {
      ...existing,
      status: 'cancelled',
      cancelledAt: nowIso,
      updatedAt: nowIso
    }
    this.writeBatchFile(batchPath, cancelled)
    return { batch: cancelled, requirements: null }
  }

  deleteBatch(id: string): { deleted: true; id: string } {
    assertSafeId(id, 'batch')
    const batchPath = this.findBatchFile(id)
    if (!batchPath) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    const existing = this.loadBatchFromFile(batchPath)
    if (existing.status === 'done') {
      throw new DietConflictError(`Cannot delete completed batch "${id}"`)
    }
    assertStrictlyInsideRoot(this.batchesDir, batchPath)
    if (fs.lstatSync(batchPath).isSymbolicLink()) {
      throw new DietValidationError(`Refusing to delete symlinked batch file: ${id}`)
    }
    fs.unlinkSync(batchPath)
    return { deleted: true, id }
  }

  duplicateBatch(id: string, title?: string): BatchWithRequirements {
    assertSafeId(id, 'batch')
    const batchPath = this.findBatchFile(id)
    if (!batchPath) {
      throw new DietNotFoundError(`Batch not found: "${id}"`)
    }
    const existing = this.loadBatchFromFile(batchPath)
    const nextTitle =
      title !== undefined ? validateNonEmptyString(title, 'title') : `${existing.title} (Copy)`

    const recipesById = new Map(this.readAllRecipes().map((recipe) => [recipe.id, recipe]))
    return this.createBatch({
      title: nextTitle,
      notes: existing.notes,
      dishes: existing.dishes.map((dish) => {
        const recipe = recipesById.get(dish.recipeId)
        const ingMap = recipe
          ? new Map(recipe.ingredients.map((ing) => [ing.id, ing]))
          : null
        const filteredChoices: Record<string, 'primary' | 'alternative'> = {}
        if (ingMap) {
          for (const [ingId, choice] of Object.entries(dish.ingredientChoices)) {
            const ing = ingMap.get(ingId)
            if (!ing) continue
            if (choice === 'alternative' && !ing.alternative) continue
            filteredChoices[ingId] = choice
          }
        }
        return {
          recipeId: dish.recipeId,
          portions: dish.portions,
          multiplier: dish.multiplier ?? 1,
          ingredientChoices: filteredChoices
        }
      })
    })
  }

  // ---------------------------------------------------------------------------
  // Regime
  // ---------------------------------------------------------------------------

  listRegimeDates(): string[] {
    return Array.from(this.readAllRegimeDays().keys())
  }

  getBatchPortionUsage(): Record<string, BatchDishPortionUsage> {
    const batches = this.readAllBatchesRaw()
    const recipes = this.readAllRecipes()
    const allRegimeEntries = Array.from(this.readAllRegimeDays().values()).flat()
    return computeBatchPortionUsage(batches, recipes, allRegimeEntries)
  }

  getRegimeDay(date: string): RegimeDayView {
    const validDate = validateCalendarDate(date)
    // Validate day path eagerly so escaping/dangling symlinks fail even before scanning.
    this.resolveRegimeDayPath(validDate)
    const regimeDays = this.readAllRegimeDays()
    const dayEntries = regimeDays.get(validDate) ?? []
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const batches = this.readAllBatchesRaw()
    const recipes = this.readAllRecipes()
    const inventory = this.readInventoryItems()
    const ctx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, allRegimeEntries)
    }
    return buildRegimeDayView(validDate, dayEntries, ctx)
  }

  listRegimeRange(
    startDate: string,
    endDate: string,
    status?: RegimeEntryStatus
  ): RegimeDayView[] {
    const start = validateCalendarDate(startDate, 'startDate')
    const end = validateCalendarDate(endDate, 'endDate')
    if (start > end) {
      throw new DietValidationError(`startDate "${start}" must not be after endDate "${end}"`)
    }
    const statusFilter = status !== undefined ? validateRegimeStatus(status, 'status') : undefined
    const regimeDays = this.readAllRegimeDays()
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const batches = this.readAllBatchesRaw()
    const recipes = this.readAllRecipes()
    const inventory = this.readInventoryItems()
    const ctx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, allRegimeEntries)
    }

    const result: RegimeDayView[] = []
    for (const [date, entries] of regimeDays.entries()) {
      if (date < start || date > end) continue
      const filtered =
        statusFilter !== undefined ? entries.filter((e) => e.status === statusFilter) : entries
      if (filtered.length === 0) continue
      result.push(buildRegimeDayView(date, filtered, ctx))
    }
    return result
  }

  addRegimeEntry(input: AddRegimeEntryInput): RegimeEntryView {
    if (!isPlainObject(input)) {
      throw new DietValidationError('addRegimeEntry input must be an object')
    }
    const date = validateCalendarDate(input.date, 'date')
    // Eagerly check path containment / dangling symlinks before any work.
    this.resolveRegimeDayPath(date)
    const mealSlot = validateMealSlot(input.mealSlot, 'mealSlot')
    const notes = validateOptionalText(input.notes, 'notes')
    if (input.consumeNow !== undefined && typeof input.consumeNow !== 'boolean') {
      throw new DietValidationError('Field "consumeNow" must be a boolean')
    }
    const consumeNow = input.consumeNow === true

    const inventory = this.readInventoryItems()
    const recipes = this.readAllRecipes()
    const batches = this.readAllBatchesRaw()
    const regimeDays = this.readAllRegimeDays()
    const dayEntries = [...(regimeDays.get(date) ?? [])]
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const batchPortionUsage = computeBatchPortionUsage(batches, recipes, allRegimeEntries)
    const ctx: RegimeEvaluationContext = { batches, recipes, inventory, batchPortionUsage }

    const id = generateId('reg')
    const now = nextTimestamp()
    const base = {
      id,
      date,
      mealSlot,
      status: 'planned' as const,
      ...(notes !== undefined ? { notes } : {}),
      createdAt: now,
      updatedAt: now,
      consumedAt: null
    }

    let entry: RegimeEntry
    if (input.source === 'batch') {
      const batchId = assertSafeId(input.batchId, 'batch')
      const dishId = assertSafeId(input.dishId, 'dish')
      const portions = validatePositiveQuantity(input.portions, 'portions')
      const batch = batches.find((b) => b.id === batchId)
      if (!batch) {
        throw new DietNotFoundError(`Batch not found: "${batchId}"`)
      }
      if (batch.status === 'cancelled') {
        throw new DietValidationError('Cannot add a Regime entry from a cancelled batch.')
      }
      const usage = batchPortionUsage[batchDishUsageKey(batchId, dishId)]
      if (!usage) {
        throw new DietNotFoundError(`Dish "${dishId}" not found in batch "${batchId}"`)
      }
      if (portions > usage.remainingUnallocated + EPSILON) {
        throw new DietValidationError(
          `Only ${usage.remainingUnallocated} unallocated portion(s) remain for "${usage.recipeTitle}" in batch "${usage.batchTitle}".`
        )
      }
      entry = { ...base, source: 'batch', batchId, dishId, portions } satisfies RegimeBatchEntry
    } else if (input.source === 'cookbook') {
      const recipeId = assertSafeId(input.recipeId, 'recipe')
      const recipe = recipes.find((r) => r.id === recipeId)
      if (!recipe) {
        throw new DietNotFoundError(`Recipe not found: "${recipeId}"`)
      }
      const portions = validatePositiveQuantity(input.portions, 'portions')
      const multiplier = validateMultiplier(input.multiplier, 'multiplier')
      const validatedExplicit = validateIngredientChoicesMap(
        input.ingredientChoices,
        recipe,
        'ingredientChoices'
      )
      const ingredientChoices = resolveSmartIngredientChoices(
        recipe,
        portions * multiplier,
        inventory,
        validatedExplicit
      )
      entry = {
        ...base,
        source: 'cookbook',
        recipeId,
        portions,
        multiplier,
        ingredientChoices
      } satisfies RegimeCookbookEntry
    } else if (input.source === 'inventory') {
      const inventoryItemId = assertSafeId(input.inventoryItemId, 'inventory item')
      const item = inventory.find((candidate) => candidate.id === inventoryItemId)
      if (!item) {
        throw new DietNotFoundError(`Inventory item not found: "${inventoryItemId}"`)
      }
      const quantity = validatePositiveQuantity(input.quantity, 'quantity')
      const unit = validateUnit(input.unit, 'unit')
      if (!areUnitsCompatible(unit, item.unit)) {
        throw new DietUnitMismatchError(
          `Cannot log "${item.label}" (${item.id}) in "${unit}": item uses incompatible unit "${item.unit}"`,
          unit,
          [toCandidate(item)]
        )
      }
      entry = {
        ...base,
        source: 'inventory',
        inventoryItemId,
        quantity,
        unit
      } satisfies RegimeInventoryEntry
    } else {
      throw new DietValidationError(
        `Invalid source "${String((input as { source?: unknown }).source)}": expected "batch", "cookbook", or "inventory"`
      )
    }

    if (consumeNow) {
      const evalResult = evaluateRegimeEntry(entry, ctx)
      if (!evalResult.canConsume) {
        this.throwConsumeBlocked(evalResult, entry)
      }
      let nextInventory = inventory
      let deductions: RegimeDeductionRecord[] = []
      if (entry.source === 'cookbook' || entry.source === 'inventory') {
        const applied = this.applyRegimeDeductions(inventory, evalResult.plannedDeductions, now)
        nextInventory = applied.updatedInventory
        deductions = applied.deductions
        this.writeInventoryItems(nextInventory)
      }
      const consumedSnapshot = this.buildConsumedSnapshot(entry, evalResult, ctx, deductions)
      const consumedEntry: RegimeEntry = {
        ...entry,
        status: 'consumed',
        consumedAt: now,
        consumedSnapshot
      }
      dayEntries.push(consumedEntry)
      this.writeRegimeDayFile(date, dayEntries)
      const nextAll = [...allRegimeEntries, consumedEntry]
      const nextCtx: RegimeEvaluationContext = {
        batches,
        recipes,
        inventory: nextInventory,
        batchPortionUsage: computeBatchPortionUsage(batches, recipes, nextAll)
      }
      return evaluateRegimeEntry(consumedEntry, nextCtx)
    }

    dayEntries.push(entry)
    this.writeRegimeDayFile(date, dayEntries)
    const nextAll = [...allRegimeEntries, entry]
    const nextCtx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, nextAll)
    }
    return evaluateRegimeEntry(entry, nextCtx)
  }

  updateRegimeEntry(date: string, id: string, patch: UpdateRegimeEntryInput): RegimeEntryView {
    const sourceDate = validateCalendarDate(date, 'date')
    assertSafeId(id, 'regime entry')
    if (!isPlainObject(patch)) {
      throw new DietValidationError('updateRegimeEntry patch must be an object')
    }
    const sourceEntries = this.readRegimeDayEntries(sourceDate)
    const idx = sourceEntries.findIndex((entry) => entry.id === id)
    if (idx === -1) {
      throw new DietNotFoundError(`Regime entry "${id}" not found on ${sourceDate}`)
    }
    const existing = sourceEntries[idx]
    if (existing.status === 'consumed') {
      throw new DietValidationError('Undo consumption before editing this entry.')
    }
    checkExpectedUpdatedAt(existing.updatedAt, patch.expectedUpdatedAt, 'regime entry', id)

    const targetDate =
      patch.newDate !== undefined ? validateCalendarDate(patch.newDate, 'newDate') : sourceDate
    const mealSlot =
      patch.mealSlot !== undefined ? validateMealSlot(patch.mealSlot, 'mealSlot') : existing.mealSlot
    const nowIso = nextTimestamp(existing.updatedAt)

    const inventory = this.readInventoryItems()
    const recipes = this.readAllRecipes()
    const batches = this.readAllBatchesRaw()
    const regimeDays = this.readAllRegimeDays()
    const allRegimeEntries = Array.from(regimeDays.values()).flat()

    const applyNotes = (target: RegimeEntry): void => {
      if (patch.notes === null) {
        delete target.notes
      } else if (patch.notes !== undefined) {
        const notes = validateOptionalText(patch.notes, 'notes')
        if (notes === undefined) {
          delete target.notes
        } else {
          target.notes = notes
        }
      }
    }

    let updated: RegimeEntry
    if (existing.source === 'batch') {
      const nextBatchId =
        patch.batchId !== undefined ? assertSafeId(patch.batchId, 'batch') : existing.batchId
      const nextDishId =
        patch.dishId !== undefined ? assertSafeId(patch.dishId, 'dish') : existing.dishId
      const nextPortions =
        patch.portions !== undefined
          ? validatePositiveQuantity(patch.portions, 'portions')
          : existing.portions
      const refChanged = nextBatchId !== existing.batchId || nextDishId !== existing.dishId
      const increasedPortions = nextPortions > existing.portions + EPSILON

      if (refChanged || increasedPortions) {
        const batch = batches.find((b) => b.id === nextBatchId)
        if (!batch) {
          throw new DietNotFoundError(`Batch not found: "${nextBatchId}"`)
        }
        if (batch.status === 'cancelled') {
          throw new DietValidationError('Cannot assign a Regime entry to a cancelled batch.')
        }
        const usageWithoutSelf = computeBatchPortionUsage(
          batches,
          recipes,
          allRegimeEntries.filter((entry) => entry.id !== existing.id)
        )
        const usage = usageWithoutSelf[batchDishUsageKey(nextBatchId, nextDishId)]
        if (!usage) {
          throw new DietNotFoundError(`Dish "${nextDishId}" not found in batch "${nextBatchId}"`)
        }
        if (nextPortions > usage.remainingUnallocated + EPSILON) {
          throw new DietValidationError(
            `Only ${usage.remainingUnallocated} unallocated portion(s) remain for "${usage.recipeTitle}" in batch "${usage.batchTitle}".`
          )
        }
      }

      updated = {
        ...existing,
        date: targetDate,
        mealSlot,
        batchId: nextBatchId,
        dishId: nextDishId,
        portions: nextPortions,
        updatedAt: nowIso
      }
      applyNotes(updated)
    } else if (existing.source === 'cookbook') {
      const nextRecipeId =
        patch.recipeId !== undefined ? assertSafeId(patch.recipeId, 'recipe') : existing.recipeId
      const recipeChanged = nextRecipeId !== existing.recipeId
      const cookbookFieldChanged =
        recipeChanged ||
        patch.portions !== undefined ||
        patch.multiplier !== undefined ||
        patch.ingredientChoices !== undefined
      const recipe = recipes.find((r) => r.id === nextRecipeId)
      if (cookbookFieldChanged && !recipe) {
        throw new DietNotFoundError(`Recipe not found: "${nextRecipeId}"`)
      }
      const nextPortions =
        patch.portions !== undefined
          ? validatePositiveQuantity(patch.portions, 'portions')
          : existing.portions
      const nextMultiplier =
        patch.multiplier !== undefined
          ? validateMultiplier(patch.multiplier, 'multiplier')
          : existing.multiplier

      let nextChoices: Record<string, 'primary' | 'alternative'> = { ...existing.ingredientChoices }
      if (recipe && cookbookFieldChanged) {
        const validatedPatch = validateIngredientChoicesMap(
          patch.ingredientChoices,
          recipe,
          'ingredientChoices'
        )
        const sticky: Record<string, 'primary' | 'alternative'> = recipeChanged
          ? validatedPatch
          : { ...existing.ingredientChoices, ...validatedPatch }
        nextChoices = resolveSmartIngredientChoices(
          recipe,
          nextPortions * nextMultiplier,
          inventory,
          sticky
        )
      }

      updated = {
        ...existing,
        date: targetDate,
        mealSlot,
        recipeId: nextRecipeId,
        portions: nextPortions,
        multiplier: nextMultiplier,
        ingredientChoices: nextChoices,
        updatedAt: nowIso
      }
      applyNotes(updated)
    } else {
      const nextItemId =
        patch.inventoryItemId !== undefined
          ? assertSafeId(patch.inventoryItemId, 'inventory item')
          : existing.inventoryItemId
      const nextQuantity =
        patch.quantity !== undefined
          ? validatePositiveQuantity(patch.quantity, 'quantity')
          : existing.quantity
      const nextUnit =
        patch.unit !== undefined ? validateUnit(patch.unit, 'unit') : existing.unit
      const itemOrUnitChanged =
        nextItemId !== existing.inventoryItemId || patch.unit !== undefined
      if (itemOrUnitChanged) {
        const item = inventory.find((candidate) => candidate.id === nextItemId)
        if (!item) {
          throw new DietNotFoundError(`Inventory item not found: "${nextItemId}"`)
        }
        if (!areUnitsCompatible(nextUnit, item.unit)) {
          throw new DietUnitMismatchError(
            `Cannot log "${item.label}" (${item.id}) in "${nextUnit}": item uses incompatible unit "${item.unit}"`,
            nextUnit,
            [toCandidate(item)]
          )
        }
      }

      updated = {
        ...existing,
        date: targetDate,
        mealSlot,
        inventoryItemId: nextItemId,
        quantity: nextQuantity,
        unit: nextUnit,
        updatedAt: nowIso
      }
      applyNotes(updated)
    }

    if (targetDate === sourceDate) {
      const nextSourceEntries = sourceEntries.map((entry) => (entry.id === id ? updated : entry))
      this.writeRegimeDayFile(sourceDate, nextSourceEntries)
    } else {
      // Cross-date move: write destination FIRST, then update/unlink source.
      const destEntries = this.readRegimeDayEntries(targetDate)
      this.writeRegimeDayFile(targetDate, [...destEntries, updated])
      const nextSourceEntries = sourceEntries.filter((entry) => entry.id !== id)
      this.writeRegimeDayFile(sourceDate, nextSourceEntries)
    }

    const nextAll = allRegimeEntries.map((entry) => (entry.id === id ? updated : entry))
    const nextCtx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, nextAll)
    }
    return evaluateRegimeEntry(updated, nextCtx)
  }

  consumeRegimeEntry(
    date: string,
    id: string,
    opts?: ConsumeRegimeEntryOptions
  ): RegimeEntryView {
    const validDate = validateCalendarDate(date, 'date')
    assertSafeId(id, 'regime entry')
    if (opts !== undefined && !isPlainObject(opts)) {
      throw new DietValidationError('consumeRegimeEntry options must be an object')
    }
    const dayEntries = this.readRegimeDayEntries(validDate)
    const idx = dayEntries.findIndex((entry) => entry.id === id)
    if (idx === -1) {
      throw new DietNotFoundError(`Regime entry "${id}" not found on ${validDate}`)
    }
    const existing = dayEntries[idx]
    if (existing.status === 'consumed') {
      throw new DietValidationError('Regime entry is already consumed.')
    }

    const nowIso = nextTimestamp(existing.updatedAt)
    const consumedAt =
      opts?.consumedAt !== undefined
        ? validateIsoTimestamp(opts.consumedAt, 'consumedAt')
        : nowIso

    const inventory = this.readInventoryItems()
    const recipes = this.readAllRecipes()
    const batches = this.readAllBatchesRaw()
    const regimeDays = this.readAllRegimeDays()
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const ctx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, allRegimeEntries)
    }

    const evalResult = evaluateRegimeEntry(existing, ctx)
    if (!evalResult.canConsume) {
      this.throwConsumeBlocked(evalResult, existing)
    }

    let nextInventory = inventory
    let deductions: RegimeDeductionRecord[] = []
    if (existing.source === 'cookbook' || existing.source === 'inventory') {
      const applied = this.applyRegimeDeductions(inventory, evalResult.plannedDeductions, nowIso)
      nextInventory = applied.updatedInventory
      deductions = applied.deductions
      // Write inventory.json atomically FIRST before marking the day entry consumed.
      this.writeInventoryItems(nextInventory)
    }

    const consumedSnapshot = this.buildConsumedSnapshot(existing, evalResult, ctx, deductions)
    const consumedEntry: RegimeEntry = {
      ...existing,
      status: 'consumed',
      updatedAt: nowIso,
      consumedAt,
      consumedSnapshot
    }
    dayEntries[idx] = consumedEntry
    this.writeRegimeDayFile(validDate, dayEntries)

    const nextAll = allRegimeEntries.map((entry) => (entry.id === id ? consumedEntry : entry))
    const nextCtx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory: nextInventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, nextAll)
    }
    return evaluateRegimeEntry(consumedEntry, nextCtx)
  }

  unconsumeRegimeEntry(date: string, id: string): RegimeEntryView {
    const validDate = validateCalendarDate(date, 'date')
    assertSafeId(id, 'regime entry')
    const dayEntries = this.readRegimeDayEntries(validDate)
    const idx = dayEntries.findIndex((entry) => entry.id === id)
    if (idx === -1) {
      throw new DietNotFoundError(`Regime entry "${id}" not found on ${validDate}`)
    }
    const existing = dayEntries[idx]
    if (existing.status !== 'consumed') {
      throw new DietValidationError('Only consumed entries can be undone.')
    }

    const nowIso = nextTimestamp(existing.updatedAt)
    const deductions = existing.consumedSnapshot?.deductions ?? []
    let nextInventory = this.readInventoryItems()

    if (deductions.length > 0) {
      for (const deduction of deductions) {
        const byId = nextInventory.find((item) => item.id === deduction.inventoryItemId)
        if (byId && areUnitsCompatible(deduction.unit, byId.unit)) {
          const from = getUnitFamily(deduction.unit)
          const to = getUnitFamily(byId.unit)
          const added = (deduction.deductedQuantity * from.toBaseFactor) / to.toBaseFactor
          byId.quantity = roundQuantity(byId.quantity + added)
          byId.updatedAt = nextTimestamp(byId.updatedAt)
          continue
        }

        const normLabel = normalizeLabel(deduction.label)
        const normBrand = normalizeBrand(deduction.brand)
        const compatibleMatches = nextInventory.filter(
          (item) =>
            normalizeLabel(item.label) === normLabel &&
            normalizeBrand(item.brand) === normBrand &&
            areUnitsCompatible(deduction.unit, item.unit)
        )
        if (compatibleMatches.length > 0) {
          compatibleMatches.sort((a, b) => {
            const cmp = compareTimestampsDesc(a.updatedAt, b.updatedAt)
            return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
          })
          const target = compatibleMatches[0]
          const from = getUnitFamily(deduction.unit)
          const to = getUnitFamily(target.unit)
          const added = (deduction.deductedQuantity * from.toBaseFactor) / to.toBaseFactor
          target.quantity = roundQuantity(target.quantity + added)
          target.updatedAt = nextTimestamp(target.updatedAt)
          continue
        }

        // Reuse original inventoryItemId whenever unoccupied so other planned entries heal.
        const idOccupied = nextInventory.some((item) => item.id === deduction.inventoryItemId)
        nextInventory.push({
          id: idOccupied ? generateId('inv') : deduction.inventoryItemId,
          label: deduction.label,
          brand: deduction.brand,
          quantity: roundQuantity(deduction.deductedQuantity),
          unit: deduction.unit,
          macros: { ...deduction.macros },
          macroBasis: { ...deduction.macroBasis },
          createdAt: nowIso,
          updatedAt: nowIso
        })
      }
      // Write inventory.json atomically FIRST before marking the day entry planned again.
      this.writeInventoryItems(nextInventory)
    }

    const plannedEntry: RegimeEntry = {
      ...existing,
      status: 'planned',
      consumedAt: null,
      updatedAt: nowIso
    }
    delete plannedEntry.consumedSnapshot
    dayEntries[idx] = plannedEntry
    this.writeRegimeDayFile(validDate, dayEntries)

    const batches = this.readAllBatchesRaw()
    const recipes = this.readAllRecipes()
    const regimeDays = this.readAllRegimeDays()
    const allRegimeEntries = Array.from(regimeDays.values()).flat()
    const nextCtx: RegimeEvaluationContext = {
      batches,
      recipes,
      inventory: nextInventory,
      batchPortionUsage: computeBatchPortionUsage(batches, recipes, allRegimeEntries)
    }
    return evaluateRegimeEntry(plannedEntry, nextCtx)
  }

  deleteRegimeEntry(date: string, id: string): { deleted: true; id: string; date: string } {
    const validDate = validateCalendarDate(date, 'date')
    assertSafeId(id, 'regime entry')
    const dayEntries = this.readRegimeDayEntries(validDate)
    const existing = dayEntries.find((entry) => entry.id === id)
    if (!existing) {
      throw new DietNotFoundError(`Regime entry "${id}" not found on ${validDate}`)
    }
    if (existing.status === 'consumed') {
      throw new DietValidationError('Undo consumption before deleting this entry.')
    }
    const nextEntries = dayEntries.filter((entry) => entry.id !== id)
    this.writeRegimeDayFile(validDate, nextEntries)
    return { deleted: true, id, date: validDate }
  }
}
