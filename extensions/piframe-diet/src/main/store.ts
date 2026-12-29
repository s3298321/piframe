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
  type Batch,
  type BatchDish,
  type BatchDishInput,
  type BatchStatus,
  type BatchWithRequirements,
  type CalculateRecipeMacrosResult,
  type CompleteBatchOptions,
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
  type RestockInventoryItemInput,
  type RestockResult,
  type UpdateBatchInput,
  type UpdateInventoryItemInput,
  type UpdateRecipeInput
} from '../shared/types'
import {
  DietInsufficientInventoryError,
  applyBatchDeductions,
  calculateBatchRequirements,
  calculateRecipeMacrosFromInventory,
  canMakeRecipeNow,
  resolveSmartIngredientChoices
} from '../shared/batch-calc'
import { parseRecipeMarkdown, serializeRecipeMarkdown } from '../shared/recipe-markdown'
import {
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

function generateId(prefix: 'inv' | 'rcp' | 'bat' | 'ing' | 'dsh'): string {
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
    amount: roundQuantity(validatePositiveNumber(value.amount, `${field}.amount`)),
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
    quantity: roundQuantity(validatePositiveNumber(raw.quantity, `${field}.quantity`)),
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

  constructor(vaultPath: string) {
    if (typeof vaultPath !== 'string' || vaultPath.trim().length === 0) {
      throw new DietValidationError('vaultPath must be a non-empty string')
    }
    this.vaultPath = path.resolve(vaultPath)
    this.rootDir = path.join(this.vaultPath, ...DIET_REL_ROOT.split('/'))
    this.inventoryPath = path.join(this.rootDir, 'inventory.json')
    this.recipesDir = path.join(this.rootDir, 'recipes')
    this.batchesDir = path.join(this.rootDir, 'batches')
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
    return parsed as unknown as Batch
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
    const portions = roundQuantity(validatePositiveNumber(raw.portions, 'portions'))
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
      portions,
      inventory,
      mergedSticky
    )
    return {
      dishId,
      recipeId,
      portions,
      ingredientChoices
    }
  }

  // ---------------------------------------------------------------------------
  // Snapshot
  // ---------------------------------------------------------------------------

  getSnapshot(): DietSnapshot {
    const inventory = this.readInventoryItems()
    const recipes = this.readAllRecipes()
    const batches = this.readAllBatchesRaw().map((batch) =>
      this.wrapBatch(batch, recipes, inventory)
    )
    return { inventory, recipes, batches }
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
    const quantity = roundQuantity(validatePositiveNumber(input.quantity, 'quantity'))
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
              ? roundQuantity(validatePositiveNumber(upd.portions, 'portions'))
              : current.portions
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
            ingredientChoices: resolveSmartIngredientChoices(
              recipe,
              portions,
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
          ingredientChoices: filteredChoices
        }
      })
    })
  }
}
