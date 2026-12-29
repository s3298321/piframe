import { describe, expect, it } from 'vitest'
import {
  parseRecipeMarkdown,
  RecipeMarkdownParseError,
  serializeRecipeMarkdown
} from '../src/shared/recipe-markdown'
import type { Recipe } from '../src/shared/types'

const sampleRecipe: Recipe = {
  id: 'rcp-a1b2c3d4',
  title: 'Lemon: Herb "Chicken" #1 (Quick)',
  tags: ['high-protein', 'meal-prep'],
  servingsNote: '1 bowl (~450g)',
  prepMinutes: 15,
  cookMinutes: 25,
  macrosAutoCalculated: false,
  macrosPerPortion: { protein: 48, carbs: 55, fat: 12 },
  ingredients: [
    {
      id: 'ing-1',
      primary: {
        label: 'Chicken Breast',
        brand: 'Kirkland: Organic',
        quantity: 200,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 },
        macroBasis: { amount: 100, unit: 'g' }
      },
      alternative: {
        label: 'Turkey Breast',
        quantity: 200,
        unit: 'g'
      },
      notes: 'diced, room temp'
    },
    {
      id: 'ing-2',
      primary: { label: 'Jasmine Rice', quantity: 75, unit: 'g' }
    }
  ],
  instructions: '## Steps\n\n1. Sear chicken.\n\n---\n\n2. Serve with rice.\n\n![Plated](images/plated.jpg)',
  images: ['images/plated.jpg'],
  createdAt: '2026-12-29T03:00:00.000Z',
  updatedAt: '2026-12-29T03:00:00.000Z'
}

describe('recipe-markdown codec', () => {
  it('round-trips full recipe including alternatives, YAML metacharacters, and --- in body (Review Focus #2)', () => {
    const md = serializeRecipeMarkdown(sampleRecipe)
    expect(md.startsWith('---\n')).toBe(true)
    const parsed = parseRecipeMarkdown(md, ['images/plated.jpg'])
    expect(parsed).toEqual(sampleRecipe)
  })

  it('parses hand-edited unquoted/single-quoted YAML scalars and CRLF line endings (Review Focus #2)', () => {
    const handEdited = [
      '---',
      "id: 'rcp-hand01'",
      'title: Simple Oats',
      'tags:',
      '  - breakfast',
      'macrosAutoCalculated: true',
      'macrosPerPortion:',
      '  protein: 15',
      '  carbs: 60',
      '  fat: 8',
      'ingredients:',
      '  - id: ing-oats',
      '    label: Rolled Oats',
      '    quantity: 80',
      '    unit: g',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---',
      '',
      'Boil oats for 5 minutes.'
    ].join('\r\n')
    const parsed = parseRecipeMarkdown(handEdited, [])
    expect(parsed.id).toBe('rcp-hand01')
    expect(parsed.title).toBe('Simple Oats')
    expect(parsed.tags).toEqual(['breakfast'])
    expect(parsed.ingredients[0].primary).toEqual({ label: 'Rolled Oats', quantity: 80, unit: 'g' })
    expect(parsed.instructions).toBe('Boil oats for 5 minutes.')
  })

  it('round-trips empty arrays, empty instructions, omitted optionals, and defensive images copy', () => {
    const minimal: Recipe = {
      id: 'rcp-min',
      title: 'Water',
      tags: [],
      ingredients: [],
      macrosPerPortion: { protein: 0, carbs: 0, fat: 0 },
      macrosAutoCalculated: false,
      instructions: '',
      images: [],
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z'
    }
    const md = serializeRecipeMarkdown(minimal)
    expect(md).toContain('tags: []\n')
    expect(md).toContain('ingredients: []\n')
    expect(md).not.toContain('servingsNote:')
    expect(md).not.toContain('prepMinutes:')
    expect(md).not.toContain('cookMinutes:')
    expect(md.endsWith('---\n')).toBe(true)

    const images = ['images/a.png']
    const parsed = parseRecipeMarkdown(md, images)
    images.push('images/mutated.png')
    expect(parsed).toEqual({ ...minimal, images: ['images/a.png'] })
  })

  it('round-trips alternative macros, macroBasis, empty optional strings, and -0 normalized to 0', () => {
    const recipe: Recipe = {
      id: 'rcp-alt',
      title: 'Toast & "Jam"\nLine 2 \\ Café',
      tags: ['snack', 'true', '123', 'a: b', 'chef\'s pick'],
      servingsNote: '',
      prepMinutes: -0,
      cookMinutes: 0,
      macrosAutoCalculated: true,
      macrosPerPortion: { protein: 6.5, carbs: 30, fat: -0 },
      ingredients: [
        {
          id: 'ing-1',
          primary: {
            label: 'Sourdough',
            brand: '',
            quantity: 2,
            unit: 'slice',
            macros: { protein: 4, carbs: 18, fat: 0.5 },
            macroBasis: { amount: 1, unit: 'slice' }
          },
          alternative: {
            label: 'Rye Bread',
            brand: 'Bakery #2',
            quantity: 2,
            unit: 'slice',
            macros: { protein: 3.5, carbs: 16, fat: 0.4 },
            macroBasis: { amount: 1, unit: 'slice' }
          },
          notes: ''
        }
      ],
      instructions: '---\nToast and serve.\n---',
      images: [],
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z'
    }
    const md = serializeRecipeMarkdown(recipe)
    expect(md).not.toContain('-0')
    const parsed = parseRecipeMarkdown(md)
    expect(parsed).toEqual({
      ...recipe,
      prepMinutes: 0,
      macrosPerPortion: { protein: 6.5, carbs: 30, fat: 0 }
    })
  })

  it('handles single-quoted escapes, inline comments, unit normalization, key ordering, and indentless lists', () => {
    const handEdited = [
      '---',
      '# top-level comment',
      "id: 'rcp-chef'",
      "title: 'Chef''s \\Raw Bowl' # inline comment",
      'tags:',
      '- quick-meal # comment after tag',
      '- "tagged: #1"',
      '- tag#literal',
      'servingsNote: null',
      'prepMinutes: 10 # minutes',
      'cookMinutes: ~',
      'macrosPerPortion:',
      '  protein: 20',
      '  carbs: 35',
      '  fat: 9',
      'ingredients:',
      '  - alternative:',
      '      label: Quinoa',
      '      quantity: 70',
      '      unit: grams',
      '    id: ing-grain',
      '    label: Oats',
      '    quantity: 80',
      '    unit: Grams',
      '    macroBasis:',
      '      amount: 2',
      '      unit: Tablespoons',
      '  -',
      '    id: ing-milk',
      '    label: Milk',
      '    quantity: 200',
      '    unit: milliliters',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')

    const parsed = parseRecipeMarkdown(handEdited)
    expect(parsed.title).toBe("Chef's \\Raw Bowl")
    expect(parsed.tags).toEqual(['quick-meal', 'tagged: #1', 'tag#literal'])
    expect(parsed.servingsNote).toBeUndefined()
    expect(parsed.prepMinutes).toBe(10)
    expect(parsed.cookMinutes).toBeUndefined()
    expect(parsed.macrosAutoCalculated).toBe(false)
    expect(parsed.instructions).toBe('')
    expect(parsed.ingredients[0]).toEqual({
      id: 'ing-grain',
      primary: {
        label: 'Oats',
        quantity: 80,
        unit: 'g',
        macroBasis: { amount: 2, unit: 'tbsp' }
      },
      alternative: {
        label: 'Quinoa',
        quantity: 70,
        unit: 'g'
      }
    })
    expect(parsed.ingredients[1].primary.unit).toBe('ml')
  })

  it('allows empty tags block with no items and treats it as []', () => {
    const raw = [
      '---',
      'id: rcp-empty-tags',
      'title: Plain Rice',
      'tags:',
      'macrosPerPortion:',
      '  protein: 4',
      '  carbs: 40',
      '  fat: 0.5',
      'ingredients: []',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---',
      'Steam.'
    ].join('\n')
    const parsed = parseRecipeMarkdown(raw)
    expect(parsed.tags).toEqual([])
    expect(parsed.instructions).toBe('Steam.')
  })

  it('rejects malformed frontmatter or missing required fields', () => {
    expect(() => parseRecipeMarkdown('# No frontmatter')).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown('---\nid: rcp-1\n---\nBody')).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown('---\n---\nBody')).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown('---\nid: rcp-1\n')).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown('  ---\nid: rcp-1\n---\nBody')).toThrow(RecipeMarkdownParseError)
  })

  it('rejects invalid numbers, negative values, bad quotes, tabs, duplicate keys, and bad units', () => {
    const base = (overrides: string[]) =>
      [
        '---',
        'id: rcp-1',
        'title: Test',
        'macrosPerPortion:',
        '  protein: 10',
        '  carbs: 10',
        '  fat: 5',
        'ingredients: []',
        'createdAt: 2026-12-29T00:00:00.000Z',
        'updatedAt: 2026-12-29T00:00:00.000Z',
        ...overrides,
        '---'
      ].join('\n')

    expect(() => parseRecipeMarkdown(base(['prepMinutes: -1']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['cookMinutes: "10"']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['macrosAutoCalculated: "true"']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['title: Duplicate']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['tags:\n  - 123']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['\tprepMinutes: 5']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['servingsNote: "unterminated']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(["servingsNote: 'unterminated"]))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['servingsNote: "bad" trailing']))).toThrow(RecipeMarkdownParseError)
    expect(() => parseRecipeMarkdown(base(['servingsNote: "\\q"']))).toThrow(RecipeMarkdownParseError)

    const badMacros = [
      '---',
      'id: rcp-1',
      'title: Test',
      'macrosPerPortion:',
      '  protein: -2',
      '  carbs: 10',
      '  fat: 5',
      'ingredients: []',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(badMacros)).toThrow(RecipeMarkdownParseError)

    const badIngredientQty = [
      '---',
      'id: rcp-1',
      'title: Test',
      'macrosPerPortion:',
      '  protein: 1',
      '  carbs: 1',
      '  fat: 1',
      'ingredients:',
      '  - id: ing-1',
      '    label: Oats',
      '    quantity: 0',
      '    unit: g',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(badIngredientQty)).toThrow(RecipeMarkdownParseError)

    const badIngredientUnit = badIngredientQty.replace('quantity: 0', 'quantity: 10').replace('unit: g', 'unit: "   "')
    expect(() => parseRecipeMarkdown(badIngredientUnit)).toThrow(RecipeMarkdownParseError)

    const badMacroBasis = [
      '---',
      'id: rcp-1',
      'title: Test',
      'macrosPerPortion:',
      '  protein: 1',
      '  carbs: 1',
      '  fat: 1',
      'ingredients:',
      '  - id: ing-1',
      '    label: Oats',
      '    quantity: 50',
      '    unit: g',
      '    macroBasis:',
      '      amount: 0',
      '      unit: g',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(badMacroBasis)).toThrow(RecipeMarkdownParseError)

    const dupIngId = [
      '---',
      'id: rcp-1',
      'title: Test',
      'macrosPerPortion:',
      '  protein: 1',
      '  carbs: 1',
      '  fat: 1',
      'ingredients:',
      '  - id: ing-1',
      '    label: Oats',
      '    quantity: 50',
      '    unit: g',
      '  - id: ing-1',
      '    label: Rice',
      '    quantity: 50',
      '    unit: g',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(dupIngId)).toThrow(RecipeMarkdownParseError)

    const badIndent = [
      '---',
      'id: rcp-1',
      '  title: Indented',
      'macrosPerPortion:',
      '  protein: 1',
      '  carbs: 1',
      '  fat: 1',
      'ingredients: []',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(badIndent)).toThrow(RecipeMarkdownParseError)

    const nonObjectIngredient = [
      '---',
      'id: rcp-1',
      'title: Test',
      'macrosPerPortion:',
      '  protein: 1',
      '  carbs: 1',
      '  fat: 1',
      'ingredients:',
      '  - Oats',
      'createdAt: 2026-12-29T00:00:00.000Z',
      'updatedAt: 2026-12-29T00:00:00.000Z',
      '---'
    ].join('\n')
    expect(() => parseRecipeMarkdown(nonObjectIngredient)).toThrow(RecipeMarkdownParseError)
  })

  it('rejects prototype pollution keys anywhere in frontmatter', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const topLevel = [
        '---',
        `${key}: bad`,
        'id: rcp-1',
        'title: Safe',
        'macrosPerPortion:',
        '  protein: 1',
        '  carbs: 1',
        '  fat: 1',
        'ingredients: []',
        'createdAt: 2026-12-29T00:00:00.000Z',
        'updatedAt: 2026-12-29T00:00:00.000Z',
        '---'
      ].join('\n')
      expect(() => parseRecipeMarkdown(topLevel)).toThrow(RecipeMarkdownParseError)

      const nested = [
        '---',
        'id: rcp-1',
        'title: Safe',
        'macrosPerPortion:',
        '  protein: 1',
        '  carbs: 1',
        '  fat: 1',
        '  ' + key + ': bad',
        'ingredients: []',
        'createdAt: 2026-12-29T00:00:00.000Z',
        'updatedAt: 2026-12-29T00:00:00.000Z',
        '---'
      ].join('\n')
      expect(() => parseRecipeMarkdown(nested)).toThrow(RecipeMarkdownParseError)
    }
  })

  it('rejects non-finite numbers when serializing', () => {
    const bad: Recipe = {
      ...sampleRecipe,
      macrosPerPortion: { protein: Number.NaN, carbs: 10, fat: 5 }
    }
    expect(() => serializeRecipeMarkdown(bad)).toThrow(RecipeMarkdownParseError)

    const inf: Recipe = {
      ...sampleRecipe,
      prepMinutes: Number.POSITIVE_INFINITY
    }
    expect(() => serializeRecipeMarkdown(inf)).toThrow(RecipeMarkdownParseError)
  })
})
