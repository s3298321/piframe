/**
 * Zero-dependency deterministic YAML frontmatter + Markdown codec for `recipe.md`.
 * Strictly scoped to the `Recipe` schema with prototype-pollution protection.
 */

import type { MacroBasis, Macros, Recipe, RecipeIngredient, RecipeIngredientSpec } from './types'
import { normalizeUnit } from './units'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const UNQUOTED_KEY_RE = /^([A-Za-z0-9_-]+):(?:[ \t](.*)|[ \t]*)$/

export class RecipeMarkdownParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RecipeMarkdownParseError'
  }
}

interface ParsedLine {
  lineNumber: number
  indent: number
  content: string
}

interface ParseState {
  index: number
}

function createSafeRecord(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function setRecordValue(
  record: Record<string, unknown>,
  key: string,
  value: unknown,
  lineNumber: number
): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new RecipeMarkdownParseError(`Forbidden YAML key "${key}" on line ${lineNumber}`)
  }
  if (Object.hasOwn(record, key)) {
    throw new RecipeMarkdownParseError(`Duplicate YAML key "${key}" on line ${lineNumber}`)
  }
  record[key] = value
}

function isSequenceItem(content: string): boolean {
  return content === '-' || content.startsWith('- ')
}

function normalizeNumberForOutput(value: number, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RecipeMarkdownParseError(`Invalid non-finite number for "${field}"`)
  }
  return value === 0 ? 0 : value
}

function serializeMacros(macros: Macros, indent: string, fieldPrefix: string): string[] {
  return [
    `${indent}protein: ${normalizeNumberForOutput(macros.protein, `${fieldPrefix}.protein`)}`,
    `${indent}carbs: ${normalizeNumberForOutput(macros.carbs, `${fieldPrefix}.carbs`)}`,
    `${indent}fat: ${normalizeNumberForOutput(macros.fat, `${fieldPrefix}.fat`)}`
  ]
}

function serializeMacroBasis(basis: MacroBasis, indent: string, fieldPrefix: string): string[] {
  return [
    `${indent}amount: ${normalizeNumberForOutput(basis.amount, `${fieldPrefix}.amount`)}`,
    `${indent}unit: ${JSON.stringify(basis.unit)}`
  ]
}

function serializeIngredientSpecFields(
  spec: RecipeIngredientSpec,
  indent: string,
  fieldPrefix: string
): string[] {
  const lines: string[] = [`${indent}label: ${JSON.stringify(spec.label)}`]
  if (spec.brand !== undefined) {
    lines.push(`${indent}brand: ${JSON.stringify(spec.brand)}`)
  }
  lines.push(`${indent}quantity: ${normalizeNumberForOutput(spec.quantity, `${fieldPrefix}.quantity`)}`)
  lines.push(`${indent}unit: ${JSON.stringify(spec.unit)}`)
  if (spec.macros !== undefined) {
    lines.push(`${indent}macros:`)
    lines.push(...serializeMacros(spec.macros, `${indent}  `, `${fieldPrefix}.macros`))
  }
  if (spec.macroBasis !== undefined) {
    lines.push(`${indent}macroBasis:`)
    lines.push(...serializeMacroBasis(spec.macroBasis, `${indent}  `, `${fieldPrefix}.macroBasis`))
  }
  return lines
}

export function serializeRecipeMarkdown(recipe: Recipe): string {
  const lines: string[] = [
    `id: ${JSON.stringify(recipe.id)}`,
    `title: ${JSON.stringify(recipe.title)}`
  ]

  if (recipe.tags.length === 0) {
    lines.push('tags: []')
  } else {
    lines.push('tags:')
    for (const tag of recipe.tags) {
      lines.push(`  - ${JSON.stringify(tag)}`)
    }
  }

  if (recipe.servingsNote !== undefined) {
    lines.push(`servingsNote: ${JSON.stringify(recipe.servingsNote)}`)
  }
  if (recipe.prepMinutes !== undefined) {
    lines.push(`prepMinutes: ${normalizeNumberForOutput(recipe.prepMinutes, 'prepMinutes')}`)
  }
  if (recipe.cookMinutes !== undefined) {
    lines.push(`cookMinutes: ${normalizeNumberForOutput(recipe.cookMinutes, 'cookMinutes')}`)
  }

  lines.push(`macrosAutoCalculated: ${recipe.macrosAutoCalculated ? 'true' : 'false'}`)
  lines.push('macrosPerPortion:')
  lines.push(...serializeMacros(recipe.macrosPerPortion, '  ', 'macrosPerPortion'))

  if (recipe.ingredients.length === 0) {
    lines.push('ingredients: []')
  } else {
    lines.push('ingredients:')
    recipe.ingredients.forEach((ing, idx) => {
      const prefix = `ingredients[${idx}]`
      lines.push(`  - id: ${JSON.stringify(ing.id)}`)
      lines.push(...serializeIngredientSpecFields(ing.primary, '    ', `${prefix}.primary`))
      if (ing.alternative !== undefined) {
        lines.push('    alternative:')
        lines.push(...serializeIngredientSpecFields(ing.alternative, '      ', `${prefix}.alternative`))
      }
      if (ing.notes !== undefined) {
        lines.push(`    notes: ${JSON.stringify(ing.notes)}`)
      }
    })
  }

  lines.push(`createdAt: ${JSON.stringify(recipe.createdAt)}`)
  lines.push(`updatedAt: ${JSON.stringify(recipe.updatedAt)}`)

  const trimmedInstructions = recipe.instructions.trim()
  if (trimmedInstructions.length === 0) {
    return `---\n${lines.join('\n')}\n---\n`
  }
  return `---\n${lines.join('\n')}\n---\n\n${trimmedInstructions}\n`
}

function splitFrontmatter(raw: string): { frontmatter: string; body: string } {
  const normalized = raw.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) {
    throw new RecipeMarkdownParseError('Recipe markdown must start with YAML frontmatter ("---")')
  }

  const rest = normalized.slice(4)
  const emptyMatch = /^---[ \t]*(?:\n|$)/.exec(rest)
  if (emptyMatch) {
    return {
      frontmatter: '',
      body: rest.slice(emptyMatch[0].length)
    }
  }

  const closeMatch = /\n---[ \t]*(?:\n|$)/.exec(rest)
  if (!closeMatch || closeMatch.index === undefined) {
    throw new RecipeMarkdownParseError('Unterminated YAML frontmatter (missing closing "---")')
  }

  return {
    frontmatter: rest.slice(0, closeMatch.index),
    body: rest.slice(closeMatch.index + closeMatch[0].length)
  }
}

function tokenizeFrontmatter(frontmatter: string): ParsedLine[] {
  if (frontmatter.length === 0) return []
  const rawLines = frontmatter.split('\n')
  const parsed: ParsedLine[] = []

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]
    const lineNumber = i + 2 // line 1 is opening "---"
    let indent = 0
    while (indent < rawLine.length) {
      const ch = rawLine[indent]
      if (ch === ' ') {
        indent++
      } else if (ch === '\t') {
        throw new RecipeMarkdownParseError(
          `Tab indentation is not allowed in YAML frontmatter (line ${lineNumber})`
        )
      } else {
        break
      }
    }

    const content = rawLine.slice(indent).trimEnd()
    if (content.length === 0 || content.startsWith('#')) {
      continue
    }

    parsed.push({ lineNumber, indent, content })
  }

  return parsed
}

function parseQuotedString(input: string, lineNumber: number): { value: string; endIndex: number } {
  const quote = input[0]
  if (quote === '"') {
    for (let i = 1; i < input.length; i++) {
      const ch = input[i]
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === '"') {
        const slice = input.slice(0, i + 1)
        try {
          const decoded = JSON.parse(slice) as unknown
          if (typeof decoded !== 'string') {
            throw new Error('Expected string')
          }
          return { value: decoded, endIndex: i + 1 }
        } catch {
          throw new RecipeMarkdownParseError(
            `Invalid double-quoted string escape on line ${lineNumber}`
          )
        }
      }
    }
    throw new RecipeMarkdownParseError(`Unterminated double-quoted string on line ${lineNumber}`)
  }

  // Single-quoted YAML string: '' encodes a literal single quote; backslashes are literal.
  let out = ''
  for (let i = 1; i < input.length; i++) {
    const ch = input[i]
    if (ch === "'") {
      if (input[i + 1] === "'") {
        out += "'"
        i++
      } else {
        return { value: out, endIndex: i + 1 }
      }
    } else {
      out += ch
    }
  }
  throw new RecipeMarkdownParseError(`Unterminated single-quoted string on line ${lineNumber}`)
}

function stripInlineComment(raw: string): string {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trimEnd()
    }
  }
  return raw.trimEnd()
}

function parseScalar(raw: string, lineNumber: number): unknown {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''

  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const { value, endIndex } = parseQuotedString(trimmed, lineNumber)
    const remainder = trimmed.slice(endIndex)
    if (remainder.length > 0 && !/^[ \t]+(?:#.*)?$/.test(remainder)) {
      throw new RecipeMarkdownParseError(`Unexpected trailing content after quoted string on line ${lineNumber}`)
    }
    return value
  }

  const cleaned = stripInlineComment(trimmed)
  if (cleaned === '[]') return []
  if (cleaned === '{}') return createSafeRecord()
  if (cleaned === 'true') return true
  if (cleaned === 'false') return false
  if (cleaned === 'null' || cleaned === '~') return null

  if (NUMBER_RE.test(cleaned)) {
    const num = Number(cleaned)
    if (!Number.isFinite(num)) {
      throw new RecipeMarkdownParseError(`Invalid non-finite number "${cleaned}" on line ${lineNumber}`)
    }
    return num === 0 ? 0 : num
  }

  return cleaned
}

function trySplitKeyValue(
  content: string,
  lineNumber: number
): { key: string; valueRaw: string } | null {
  if (content[0] === '"' || content[0] === "'") {
    const { value: key, endIndex } = parseQuotedString(content, lineNumber)
    const rest = content.slice(endIndex)
    const match = /^:(?:[ \t](.*)|[ \t]*)$/.exec(rest)
    if (!match) return null
    return { key, valueRaw: match[1] ?? '' }
  }

  const match = UNQUOTED_KEY_RE.exec(content)
  if (!match) return null
  return { key: match[1], valueRaw: match[2] ?? '' }
}

function hasInlineValue(valueRaw: string): boolean {
  const trimmed = valueRaw.trim()
  if (trimmed.length === 0) return false
  if (trimmed[0] === '"' || trimmed[0] === "'") return true
  return stripInlineComment(trimmed).length > 0
}

function parseEntryValue(
  lines: ParsedLine[],
  state: ParseState,
  keyIndent: number,
  valueRaw: string,
  lineNumber: number
): unknown {
  if (hasInlineValue(valueRaw)) {
    const value = parseScalar(valueRaw, lineNumber)
    const next = lines[state.index]
    if (next && next.indent > keyIndent) {
      throw new RecipeMarkdownParseError(`Unexpected indentation on line ${next.lineNumber}`)
    }
    return value
  }

  const next = lines[state.index]
  if (!next) return null
  if (next.indent > keyIndent) {
    return isSequenceItem(next.content)
      ? parseBlockSequence(lines, state, next.indent)
      : parseBlockMapping(lines, state, next.indent)
  }
  if (next.indent === keyIndent && isSequenceItem(next.content)) {
    return parseBlockSequence(lines, state, next.indent)
  }
  return null
}

function parseMappingEntriesInto(
  record: Record<string, unknown>,
  lines: ParsedLine[],
  state: ParseState,
  mappingIndent: number
): void {
  while (state.index < lines.length) {
    const line = lines[state.index]
    if (line.indent < mappingIndent) break
    if (line.indent > mappingIndent) {
      throw new RecipeMarkdownParseError(`Unexpected indentation on line ${line.lineNumber}`)
    }
    if (isSequenceItem(line.content)) {
      break
    }

    const kv = trySplitKeyValue(line.content, line.lineNumber)
    if (!kv) {
      throw new RecipeMarkdownParseError(
        `Expected "key: value" mapping entry on line ${line.lineNumber}`
      )
    }

    state.index++
    const value = parseEntryValue(lines, state, mappingIndent, kv.valueRaw, line.lineNumber)
    setRecordValue(record, kv.key, value, line.lineNumber)
  }
}

function parseBlockMapping(
  lines: ParsedLine[],
  state: ParseState,
  mappingIndent: number
): Record<string, unknown> {
  const record = createSafeRecord()
  parseMappingEntriesInto(record, lines, state, mappingIndent)
  return record
}

function parseBlockSequence(
  lines: ParsedLine[],
  state: ParseState,
  seqIndent: number
): unknown[] {
  const items: unknown[] = []

  while (state.index < lines.length) {
    const line = lines[state.index]
    if (line.indent < seqIndent) break
    if (line.indent > seqIndent) {
      throw new RecipeMarkdownParseError(`Unexpected indentation on line ${line.lineNumber}`)
    }
    if (!isSequenceItem(line.content)) {
      break
    }

    state.index++
    const afterDash = line.content.slice(1)
    let spaces = 0
    while (spaces < afterDash.length && afterDash[spaces] === ' ') {
      spaces++
    }
    const rest = afterDash.slice(spaces).trimEnd()

    if (rest.length === 0 || rest.startsWith('#')) {
      const next = lines[state.index]
      if (next && next.indent > seqIndent) {
        items.push(
          isSequenceItem(next.content)
            ? parseBlockSequence(lines, state, next.indent)
            : parseBlockMapping(lines, state, next.indent)
        )
      } else {
        items.push(null)
      }
      continue
    }

    const kv = trySplitKeyValue(rest, line.lineNumber)
    if (kv) {
      const itemContentIndent = line.indent + 1 + spaces
      const record = createSafeRecord()
      const firstVal = parseEntryValue(
        lines,
        state,
        itemContentIndent,
        kv.valueRaw,
        line.lineNumber
      )
      setRecordValue(record, kv.key, firstVal, line.lineNumber)
      parseMappingEntriesInto(record, lines, state, itemContentIndent)
      items.push(record)
      continue
    }

    const value = parseScalar(rest, line.lineNumber)
    const next = lines[state.index]
    if (next && next.indent > seqIndent) {
      throw new RecipeMarkdownParseError(`Unexpected indentation on line ${next.lineNumber}`)
    }
    items.push(value)
  }

  return items
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RecipeMarkdownParseError(`Expected non-empty string for "${field}"`)
  }
  return value
}

function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new RecipeMarkdownParseError(`Expected string for "${field}"`)
  }
  return value
}

function assertNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RecipeMarkdownParseError(`Expected finite non-negative number for "${field}"`)
  }
  return value === 0 ? 0 : value
}

function assertPositiveNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RecipeMarkdownParseError(`Expected finite positive number for "${field}"`)
  }
  return value
}

function parseUnit(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new RecipeMarkdownParseError(`Expected non-empty unit string for "${field}"`)
  }
  const normalized = normalizeUnit(value)
  if (normalized.length === 0) {
    throw new RecipeMarkdownParseError(`Expected non-empty unit string for "${field}"`)
  }
  return normalized
}

function parseMacros(value: unknown, field: string): Macros {
  if (!isRecord(value)) {
    throw new RecipeMarkdownParseError(`Expected object for "${field}"`)
  }
  return {
    protein: assertNonNegativeNumber(value.protein, `${field}.protein`),
    carbs: assertNonNegativeNumber(value.carbs, `${field}.carbs`),
    fat: assertNonNegativeNumber(value.fat, `${field}.fat`)
  }
}

function parseMacroBasis(value: unknown, field: string): MacroBasis {
  if (!isRecord(value)) {
    throw new RecipeMarkdownParseError(`Expected object for "${field}"`)
  }
  return {
    amount: assertPositiveNumber(value.amount, `${field}.amount`),
    unit: parseUnit(value.unit, `${field}.unit`)
  }
}

function parseIngredientSpec(record: Record<string, unknown>, field: string): RecipeIngredientSpec {
  const spec: RecipeIngredientSpec = {
    label: assertNonEmptyString(record.label, `${field}.label`),
    quantity: assertPositiveNumber(record.quantity, `${field}.quantity`),
    unit: parseUnit(record.unit, `${field}.unit`)
  }

  const brand = assertOptionalString(record.brand, `${field}.brand`)
  if (brand !== undefined) {
    spec.brand = brand
  }
  if (record.macros !== undefined && record.macros !== null) {
    spec.macros = parseMacros(record.macros, `${field}.macros`)
  }
  if (record.macroBasis !== undefined && record.macroBasis !== null) {
    spec.macroBasis = parseMacroBasis(record.macroBasis, `${field}.macroBasis`)
  }

  return spec
}

function parseIngredient(
  value: unknown,
  index: number,
  seenIds: Set<string>
): RecipeIngredient {
  const field = `ingredients[${index}]`
  if (!isRecord(value)) {
    throw new RecipeMarkdownParseError(`Expected object for "${field}"`)
  }

  const id = assertNonEmptyString(value.id, `${field}.id`)
  if (seenIds.has(id)) {
    throw new RecipeMarkdownParseError(`Duplicate ingredient id "${id}" in recipe frontmatter`)
  }
  seenIds.add(id)

  const ingredient: RecipeIngredient = {
    id,
    primary: parseIngredientSpec(value, `${field}.primary`)
  }

  if (value.alternative !== undefined && value.alternative !== null) {
    if (!isRecord(value.alternative)) {
      throw new RecipeMarkdownParseError(`Expected object for "${field}.alternative"`)
    }
    ingredient.alternative = parseIngredientSpec(value.alternative, `${field}.alternative`)
  }

  const notes = assertOptionalString(value.notes, `${field}.notes`)
  if (notes !== undefined) {
    ingredient.notes = notes
  }

  return ingredient
}

export function parseRecipeMarkdown(raw: string, images: string[] = []): Recipe {
  const { frontmatter, body } = splitFrontmatter(raw)
  const lines = tokenizeFrontmatter(frontmatter)
  const state: ParseState = { index: 0 }

  if (lines.length === 0) {
    throw new RecipeMarkdownParseError('Recipe frontmatter is empty')
  }
  if (lines[0].indent !== 0) {
    throw new RecipeMarkdownParseError(`Unexpected indentation on line ${lines[0].lineNumber}`)
  }

  const root = parseBlockMapping(lines, state, 0)
  if (state.index < lines.length) {
    throw new RecipeMarkdownParseError(`Unexpected line in YAML frontmatter (line ${lines[state.index].lineNumber})`)
  }

  const id = assertNonEmptyString(root.id, 'id')
  const title = assertNonEmptyString(root.title, 'title')

  let tags: string[] = []
  if (root.tags !== undefined && root.tags !== null) {
    if (!Array.isArray(root.tags)) {
      throw new RecipeMarkdownParseError('Expected array of strings for "tags"')
    }
    tags = root.tags.map((tag, idx) => {
      if (typeof tag !== 'string') {
        throw new RecipeMarkdownParseError(`Expected string for "tags[${idx}]"`)
      }
      return tag
    })
  }

  const macrosPerPortion = parseMacros(root.macrosPerPortion, 'macrosPerPortion')

  if (!Array.isArray(root.ingredients)) {
    throw new RecipeMarkdownParseError('Expected array for "ingredients"')
  }
  const seenIngredientIds = new Set<string>()
  const ingredients = root.ingredients.map((item, idx) =>
    parseIngredient(item, idx, seenIngredientIds)
  )

  let macrosAutoCalculated = false
  if (root.macrosAutoCalculated !== undefined && root.macrosAutoCalculated !== null) {
    if (typeof root.macrosAutoCalculated !== 'boolean') {
      throw new RecipeMarkdownParseError('Expected boolean for "macrosAutoCalculated"')
    }
    macrosAutoCalculated = root.macrosAutoCalculated
  }

  const createdAt = assertNonEmptyString(root.createdAt, 'createdAt')
  const updatedAt = assertNonEmptyString(root.updatedAt, 'updatedAt')

  const recipe: Recipe = {
    id,
    title,
    tags,
    ingredients,
    macrosPerPortion,
    macrosAutoCalculated,
    instructions: body.trim(),
    images: [...images],
    createdAt,
    updatedAt
  }

  const servingsNote = assertOptionalString(root.servingsNote, 'servingsNote')
  if (servingsNote !== undefined) {
    recipe.servingsNote = servingsNote
  }
  if (root.prepMinutes !== undefined && root.prepMinutes !== null) {
    recipe.prepMinutes = assertNonNegativeNumber(root.prepMinutes, 'prepMinutes')
  }
  if (root.cookMinutes !== undefined && root.cookMinutes !== null) {
    recipe.cookMinutes = assertNonNegativeNumber(root.cookMinutes, 'cookMinutes')
  }

  return recipe
}
