// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_DIET_CHANGED,
  type BatchWithRequirements,
  type CalculateRecipeMacrosResult,
  type DietActiveContext,
  type DietSnapshot,
  type InventoryItem,
  type Recipe,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { createRef } from 'react'
import { DietApp } from '../src/renderer/DietApp'
import { CookbookView } from '../src/renderer/components/CookbookView'
import { createDietRpcClient } from '../src/renderer/rpc-client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ONE_PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0sAAAAASUVORK5CYII='

function makeItem(
  overrides: Partial<InventoryItem> & { id: string; label: string }
): InventoryItem {
  return {
    brand: '',
    quantity: 500,
    unit: 'g',
    macros: { protein: 31, carbs: 0, fat: 3.6 },
    macroBasis: { amount: 100, unit: 'g' },
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

function makeRecipe(overrides: Partial<Recipe> & { id: string; title: string }): Recipe {
  return {
    tags: [],
    ingredients: [
      {
        id: 'ing-1',
        primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' }
      }
    ],
    macrosPerPortion: { protein: 62, carbs: 0, fat: 7.2 },
    macrosAutoCalculated: true,
    instructions: 'Sear until golden.',
    images: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

function makeBatch(
  overrides: Partial<BatchWithRequirements['batch']> & { id: string; title: string }
): BatchWithRequirements {
  return {
    batch: {
      status: 'in_progress',
      dishes: [],
      createdAt: '2026-12-21T10:00:00.000Z',
      updatedAt: '2026-12-21T10:00:00.000Z',
      preparedAt: null,
      cancelledAt: null,
      ...overrides
    },
    requirements: null
  }
}

function makeMockCtx(options: {
  snapshot?: DietSnapshot
  call?: (method: string, params?: unknown) => Promise<unknown>
}) {
  const eventHandlers = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const activeContexts: DietActiveContext[] = []
  let currentSnapshot: DietSnapshot = options.snapshot ?? {
    inventory: [],
    recipes: [],
    batches: [],
    batchPortionUsage: {},
    regimeDates: []
  }

  const call = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'diet.setActiveContext') {
      activeContexts.push(params as DietActiveContext)
    }
    if (options.call) {
      return options.call(method, params)
    }
    if (method === 'diet.getSnapshot') {
      return currentSnapshot
    }
    if (method === 'diet.setActiveContext') {
      return params as DietActiveContext
    }
    if (method === 'diet.readRecipeImage') {
      return {
        dataUrl: ONE_PIXEL_PNG_DATA_URL,
        mimeType: 'image/png'
      }
    }
    throw new Error(`Unexpected RPC call: ${method}`)
  })

  const askAbout = vi.fn()
  const openChat = vi.fn()
  const onOpenExternal = vi.fn(async () => {})

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: 'piframe-diet',
    workspaceId: 'diet',
    vaultPath: '/mock/vault',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: call as WorkspaceExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        eventHandlers.add(handler)
        return () => {
          eventHandlers.delete(handler)
        }
      }
    },
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: async () => {
        throw new Error('no service')
      },
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: async () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: false,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => () => {},
      requestAuth: async () => false,
      lock: async () => {}
    },
    chat: { askAbout, openChat },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal,
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {}
  }

  return {
    ctx,
    call,
    askAbout,
    openChat,
    onOpenExternal,
    activeContexts,
    setSnapshot(next: DietSnapshot) {
      currentSnapshot = next
    },
    emitChanged() {
      for (const handler of eventHandlers) {
        handler({ extensionId: 'piframe-diet', event: EVENT_DIET_CHANGED })
      }
    }
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function openCookbookTab(host: HTMLElement): Promise<void> {
  const radios = Array.from(
    host.querySelectorAll('[role="radiogroup"][aria-label="Diet sections"] [role="radio"]')
  )
  await act(async () => {
    click(radios[1])
  })
  await flush()
}

describe('CookbookView, MarkdownBody, and RecipeEditor', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('filters master-detail recipe list by search, tag chip, and "Can make now" toggle', async () => {
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-2', label: 'Rice', quantity: 1000, unit: 'g' }),
      makeItem({ id: 'inv-3', label: 'Salmon', quantity: 0, unit: 'g' })
    ]
    const recipes: Recipe[] = [
      makeRecipe({
        id: 'rcp-chicken',
        title: 'Chicken Rice Bowl',
        tags: ['high-protein', 'meal-prep'],
        ingredients: [
          { id: 'ing-1', primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' } },
          { id: 'ing-2', primary: { label: 'Rice', quantity: 150, unit: 'g' } }
        ],
        macrosPerPortion: { protein: 50, carbs: 45, fat: 8 }
      }),
      makeRecipe({
        id: 'rcp-salmon',
        title: 'Garlic Salmon',
        tags: ['seafood', 'quick'],
        ingredients: [{ id: 'ing-3', primary: { label: 'Salmon', quantity: 180, unit: 'g' } }],
        macrosPerPortion: { protein: 38, carbs: 4, fat: 18 }
      }),
      makeRecipe({
        id: 'rcp-oats',
        title: 'Protein Oats',
        tags: ['breakfast', 'quick'],
        ingredients: [{ id: 'ing-4', primary: { label: 'Oats', quantity: 80, unit: 'g' } }],
        macrosPerPortion: { protein: 25, carbs: 55, fat: 7 }
      })
    ]
    const mock = makeMockCtx({
      snapshot: { inventory, recipes, batches: [], batchPortionUsage: {}, regimeDates: [] }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    const listText = (): string => host.querySelector('.diet-list')?.textContent ?? ''
    expect(listText()).toContain('Chicken Rice Bowl')
    expect(listText()).toContain('Garlic Salmon')
    expect(listText()).toContain('Protein Oats')

    // Search filter
    const cookbookPane = host.querySelector('[data-diet-pane="cookbook"]') as HTMLElement
    const search = cookbookPane.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => {
      setInputValue(search, 'salmon')
    })
    expect(listText()).toContain('Garlic Salmon')
    expect(listText()).not.toContain('Chicken Rice Bowl')

    // Clear search and click tag chip "quick"
    await act(async () => {
      setInputValue(search, '')
    })
    const quickChip = Array.from(host.querySelectorAll('.diet-tag-chip')).find(
      (el) => el.textContent?.trim() === 'quick'
    )!
    await act(async () => {
      click(quickChip)
    })
    expect(listText()).toContain('Garlic Salmon')
    expect(listText()).toContain('Protein Oats')
    expect(listText()).not.toContain('Chicken Rice Bowl')

    // Clear tag chip and toggle "Can make now"
    await act(async () => {
      click(quickChip)
    })
    const canMakeToggle = host.querySelector(
      '[role="switch"][aria-label="Can make now"]'
    ) as HTMLButtonElement
    expect(canMakeToggle).not.toBeNull()
    await act(async () => {
      click(canMakeToggle)
    })
    expect(listText()).toContain('Chicken Rice Bowl')
    expect(listText()).not.toContain('Garlic Salmon')
    expect(listText()).not.toContain('Protein Oats')
  })

  it('renders Read Mode macros, kcal, live stock badges, sanitized Markdown, resolved image, and lightbox', async () => {
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-2', label: 'Broccoli', quantity: 100, unit: 'g' }),
      makeItem({ id: 'inv-3', label: 'Garlic', quantity: 3, unit: 'clove' })
    ]
    const recipe = makeRecipe({
      id: 'rcp-read',
      title: 'Herb Chicken Plate',
      tags: ['dinner'],
      servingsNote: '1 large plate',
      prepMinutes: 10,
      cookMinutes: 20,
      macrosPerPortion: { protein: 48, carbs: 30, fat: 12 },
      macrosAutoCalculated: false,
      images: ['images/plated.jpg'],
      ingredients: [
        {
          id: 'ing-1',
          primary: { label: 'Chicken Breast', brand: 'Kirkland', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' },
          notes: 'sliced thin'
        },
        {
          id: 'ing-2',
          primary: { label: 'Broccoli', quantity: 250, unit: 'g' }
        },
        {
          id: 'ing-3',
          primary: { label: 'Saffron', quantity: 1, unit: 'g' }
        },
        {
          id: 'ing-4',
          primary: { label: 'Garlic', quantity: 20, unit: 'g' }
        }
      ],
      instructions: [
        'Cook chicken thoroughly.',
        '',
        '<script>window.__xss_ran = true;</script>',
        '[Bad Link](javascript:alert(1))',
        '![External](https://evil.example/tracker.png)',
        '![Plated Dish](images/plated.jpg)'
      ].join('\n')
    })

    const mock = makeMockCtx({
      snapshot: { inventory, recipes: [recipe], batches: [], batchPortionUsage: {}, regimeDates: [] }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    const detail = host.querySelector('.diet-split-detail')!
    // Macros + derived kcal: 48*4 + 30*4 + 12*9 = 192 + 120 + 108 = 420 kcal
    expect(detail.textContent).toContain('48g')
    expect(detail.textContent).toContain('30g')
    expect(detail.textContent).toContain('12g')
    expect(detail.textContent).toContain('420 kcal')
    expect(detail.textContent).toContain('Manual')
    expect(detail.textContent).toContain('1 large plate')
    expect(detail.textContent).toContain('Turkey Breast')

    // All 4 live stock badges present
    const badgesText = Array.from(detail.querySelectorAll('.pf-badge')).map((b) =>
      b.textContent?.trim()
    )
    expect(badgesText).toContain('In stock')
    expect(badgesText).toContain('Low')
    expect(badgesText).toContain('Out')
    expect(badgesText).toContain('Unit mismatch')

    // XSS stripped and external image blocked
    expect(detail.querySelector('script')).toBeNull()
    expect((window as { __xss_ran?: boolean }).__xss_ran).toBeUndefined()
    expect(detail.querySelector('a[href^="javascript:"]')).toBeNull()
    expect(detail.querySelector('img[src^="https://"]')).toBeNull()
    expect(detail.textContent).toContain('External')

    // Relative image resolved via RPC
    expect(mock.call).toHaveBeenCalledWith('diet.readRecipeImage', {
      recipeId: 'rcp-read',
      imagePath: 'images/plated.jpg'
    })
    const platedImg = detail.querySelector('img[data-diet-image="images/plated.jpg"]') as HTMLImageElement
    expect(platedImg).not.toBeNull()
    expect(platedImg.getAttribute('src')).toBe(ONE_PIXEL_PNG_DATA_URL)

    // Click image opens lightbox Dialog, Escape respects [inert], closes when active
    await act(async () => {
      click(platedImg)
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    host.setAttribute('inert', '')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    host.removeAttribute('inert')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('calls ctx.chat.askAbout with recipe metadata and wires Add to Batch menu', async () => {
    const recipe = makeRecipe({ id: 'rcp-42', title: 'Teriyaki Beef Bowl' })
    const inProgress = makeBatch({ id: 'bat-open', title: 'Sunday Prep' })
    const doneBatch = makeBatch({ id: 'bat-done', title: 'Old Prep', status: 'done' })
    let batches = [inProgress, doneBatch]

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes: [recipe], batches }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateBatch') {
          const rec = params as { id: string }
          return batches.find((b) => b.batch.id === rec.id)!
        }
        if (method === 'diet.createBatch') {
          const created = makeBatch({ id: 'bat-new', title: 'Teriyaki Beef Bowl Batch' })
          batches = [...batches, created]
          return created
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    // Ask Pi
    const cookbookPane = host.querySelector('[data-diet-pane="cookbook"]') as HTMLElement
    const askBtn = Array.from(cookbookPane.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ask Pi')
    )!
    await act(async () => {
      click(askBtn)
    })
    expect(mock.askAbout).toHaveBeenCalledTimes(1)
    const quote = mock.askAbout.mock.calls[0][0]
    expect(quote.meta?.label).toBe('Teriyaki Beef Bowl')
    expect(String(quote.meta?.context)).toContain('rcp-42')

    // Add to existing in_progress batch (done batch should not appear)
    const addBatchTrigger = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add to Batch')
    )!
    await act(async () => {
      click(addBatchTrigger)
    })
    const menuItems = Array.from(document.body.querySelectorAll('[role="menuitem"]'))
    expect(menuItems.some((m) => m.textContent?.includes('Sunday Prep'))).toBe(true)
    expect(menuItems.some((m) => m.textContent?.includes('Old Prep'))).toBe(false)

    const existingBatchItem = menuItems.find((m) => m.textContent?.includes('Sunday Prep'))!
    await act(async () => {
      click(existingBatchItem)
    })
    await flush()

    expect(mock.call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-open',
      addDishes: [{ recipeId: 'rcp-42', portions: 1 }]
    })
    expect(host.querySelector('.diet-root')?.getAttribute('data-diet-tab')).toBe('batches')
    expect(mock.activeContexts.at(-1)?.batchId).toBe('bat-open')
  })

  it('disables Delete when referenced by an in_progress batch and allows Delete via ConfirmDialog otherwise', async () => {
    const blockedRecipe = makeRecipe({ id: 'rcp-blocked', title: 'Locked Curry' })
    const freeRecipe = makeRecipe({ id: 'rcp-free', title: 'Free Salad' })
    let recipes = [blockedRecipe, freeRecipe]
    const batches = [
      makeBatch({
        id: 'bat-1',
        title: 'Weeknight Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: 'rcp-blocked', portions: 2, ingredientChoices: {} }]
      }),
      makeBatch({
        id: 'bat-2',
        title: 'Last Week',
        status: 'done',
        dishes: [{ dishId: 'dsh-2', recipeId: 'rcp-free', portions: 2, ingredientChoices: {} }]
      })
    ]

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes, batches }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.deleteRecipe') {
          const { id } = params as { id: string }
          recipes = recipes.filter((r) => r.id !== id)
          return { deleted: true, id }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    // First recipe is Free Salad (alphabetical? No, array order: Locked Curry first)
    const lockedRow = Array.from(host.querySelectorAll('.diet-list-row')).find((r) =>
      r.textContent?.includes('Locked Curry')
    )!
    await act(async () => {
      click(lockedRow)
    })
    const deleteLockedBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement
    expect(deleteLockedBtn.disabled).toBe(true)
    expect(host.textContent).toContain('Weeknight Prep')

    // Free Salad is only in a done batch -> Delete is enabled and confirms
    const freeRow = Array.from(host.querySelectorAll('.diet-list-row')).find((r) =>
      r.textContent?.includes('Free Salad')
    )!
    await act(async () => {
      click(freeRow)
    })
    const deleteFreeBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement
    expect(deleteFreeBtn.disabled).toBe(false)
    await act(async () => {
      click(deleteFreeBtn)
    })
    const confirmDialog = document.body.querySelector('[role="alertdialog"]')!
    await act(async () => {
      click(confirmDialog.querySelector('.dialog-confirm')!)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.deleteRecipe', { id: 'rcp-free' })
    expect(host.querySelector('.diet-list')?.textContent).not.toContain('Free Salad')
  })

  it('supports Edit mode (ingredients, alternative, auto-calculate with unmatched warning, image insert/delete) and Create mode', async () => {
    let recipes: Recipe[] = [
      makeRecipe({
        id: 'rcp-edit',
        title: 'Base Bowl',
        tags: ['lunch'],
        images: ['images/existing.png'],
        ingredients: [
          { id: 'ing-1', primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' } }
        ],
        instructions: 'Original step.'
      })
    ]

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes, batches: [] }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.readRecipeImage') {
          return { dataUrl: ONE_PIXEL_PNG_DATA_URL, mimeType: 'image/png' }
        }
        if (method === 'diet.calculateRecipeMacros') {
          const result: CalculateRecipeMacrosResult = {
            macrosPerPortion: { protein: 44, carbs: 12, fat: 9 },
            unmatchedIngredients: ['Mystery Spice']
          }
          return result
        }
        if (method === 'diet.updateRecipe') {
          const { id, ...patch } = params as { id: string } & Partial<Recipe>
          const updated: Recipe = {
            ...recipes[0],
            ...patch,
            id,
            updatedAt: '2026-12-29T01:00:00.000Z'
          }
          recipes = [updated]
          return updated
        }
        if (method === 'diet.createRecipe') {
          const input = params as Omit<Recipe, 'id' | 'createdAt' | 'updatedAt' | 'images'>
          const created: Recipe = makeRecipe({
            ...input,
            id: 'rcp-created',
            title: input.title,
            images: []
          })
          recipes = [...recipes, created]
          return created
        }
        if (method === 'diet.deleteRecipeImage') {
          const { imagePath } = params as { recipeId: string; imagePath: string }
          recipes = recipes.map((r) => ({
            ...r,
            images: r.images.filter((img) => img !== imagePath)
          }))
          return { deleted: true, imagePath }
        }
        if (method === 'diet.addRecipeImage') {
          const { filename } = params as { recipeId: string; filename: string; base64?: string }
          const imagePath = `images/${filename}`
          recipes = recipes.map((r) => ({
            ...r,
            images: [...r.images, imagePath]
          }))
          return { imagePath, markdown: `![${filename.replace(/\.[^.]+$/, '')}](${imagePath})` }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    // Enter Edit mode
    const editBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit'
    )!
    await act(async () => {
      click(editBtn)
    })
    await flush()

    // Edit title
    const titleInput = host.querySelector('input[name="recipeTitle"]') as HTMLInputElement
    await act(async () => {
      setInputValue(titleInput, 'Upgraded Bowl')
    })

    // Add alternative to row 0
    const addAltBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Alternative')
    )!
    await act(async () => {
      click(addAltBtn)
    })
    const altLabelInput = host.querySelector(
      'input[name="ing-alt-label-0"]'
    ) as HTMLInputElement
    const altQtyInput = host.querySelector(
      'input[name="ing-alt-qty-0"]'
    ) as HTMLInputElement
    await act(async () => {
      setInputValue(altLabelInput, 'Tofu')
      setInputValue(altQtyInput, '200')
    })

    // Add second ingredient row and fill it
    const addIngBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Ingredient')
    )!
    await act(async () => {
      click(addIngBtn)
    })
    await act(async () => {
      setInputValue(
        host.querySelector('input[name="ing-label-1"]') as HTMLInputElement,
        'Mystery Spice'
      )
      setInputValue(host.querySelector('input[name="ing-qty-1"]') as HTMLInputElement, '5')
      setInputValue(host.querySelector('input[name="ing-unit-1"]') as HTMLInputElement, 'g')
    })

    // Auto-calculate from ingredients
    const calcBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Auto-calculate from ingredients')
    )!
    await act(async () => {
      click(calcBtn)
    })
    await flush()

    expect(mock.call).toHaveBeenCalledWith(
      'diet.calculateRecipeMacros',
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          expect.objectContaining({
            id: 'ing-1',
            primary: expect.objectContaining({ label: 'Chicken Breast' }),
            alternative: expect.objectContaining({ label: 'Tofu' })
          }),
          expect.objectContaining({
            primary: expect.objectContaining({ label: 'Mystery Spice', quantity: 5, unit: 'g' })
          })
        ])
      })
    )
    expect(host.textContent).toContain('Mystery Spice')
    expect((host.querySelector('input[name="recipeProtein"]') as HTMLInputElement).value).toBe('44')

    // Insert existing thumbnail into markdown & delete thumbnail
    const readImgCalls = mock.call.mock.calls.filter(([m]) => m === 'diet.readRecipeImage')
    expect(readImgCalls).toHaveLength(1)

    const insertBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Insert images/existing.png'
    )!
    await act(async () => {
      click(insertBtn)
    })
    const instructions = host.querySelector(
      'textarea[name="recipeInstructions"]'
    ) as HTMLTextAreaElement
    expect(instructions.value).toContain('![existing](images/existing.png)')

    // Upload an image via file picker
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const imgFile = new File([new Uint8Array([137, 80, 78, 71])], 'plated.png', {
      type: 'image/png'
    })
    Object.defineProperty(fileInput, 'files', { value: [imgFile], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith(
      'diet.addRecipeImage',
      expect.objectContaining({
        recipeId: 'rcp-edit',
        filename: 'plated.png',
        base64: expect.stringMatching(/^data:image\/png;base64,/)
      })
    )
    expect(instructions.value).toContain('![plated](images/plated.png)')

    const delImgBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Remove images/existing.png'
    )!
    await act(async () => {
      click(delImgBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.deleteRecipeImage', {
      recipeId: 'rcp-edit',
      imagePath: 'images/existing.png'
    })

    // Save Edit
    const saveBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save Recipe'
    )!
    await act(async () => {
      click(saveBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith(
      'diet.updateRecipe',
      expect.objectContaining({
        id: 'rcp-edit',
        title: 'Upgraded Bowl',
        autoCalculateMacros: true
      })
    )

    // Create Mode via header "+ New Recipe" CTA
    const newBtn = Array.from(host.querySelectorAll('.diet-header button')).find((b) =>
      b.textContent?.includes('New Recipe')
    )!
    await act(async () => {
      click(newBtn)
    })
    await act(async () => {
      setInputValue(host.querySelector('input[name="recipeTitle"]') as HTMLInputElement, 'Fresh Oats')
      setInputValue(host.querySelector('input[name="ing-label-0"]') as HTMLInputElement, 'Oats')
      setInputValue(host.querySelector('input[name="ing-qty-0"]') as HTMLInputElement, '80')
      setInputValue(host.querySelector('input[name="ing-unit-0"]') as HTMLInputElement, 'g')
    })
    const createSaveBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Create Recipe'
    )!
    await act(async () => {
      click(createSaveBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith(
      'diet.createRecipe',
      expect.objectContaining({
        title: 'Fresh Oats',
        ingredients: [
          expect.objectContaining({
            primary: expect.objectContaining({ label: 'Oats', quantity: 80, unit: 'g' })
          })
        ]
      })
    )

    // Switching away and back to Cookbook must NOT re-trigger stale createSignal
    const tabRadios = Array.from(
      host.querySelectorAll('[role="radiogroup"][aria-label="Diet sections"] [role="radio"]')
    )
    await act(async () => {
      click(tabRadios[0])
    })
    await flush()
    await act(async () => {
      click(tabRadios[1])
    })
    await flush()
    expect(host.querySelector('form.diet-recipe-editor')).toBeNull()
  })

  it('preserves unsaved edits on external update with non-destructive Reload banner and guards Cmd/Ctrl+S against [inert]', async () => {
    let recipe = makeRecipe({
      id: 'rcp-live',
      title: 'Original Title',
      instructions: 'Original instructions.',
      updatedAt: '2026-12-29T00:00:00.000Z'
    })

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes: [recipe], batches: [] }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateRecipe') {
          const { id, ...patch } = params as { id: string } & Partial<Recipe>
          recipe = { ...recipe, ...patch, id, updatedAt: '2026-12-29T02:00:00.000Z' }
          return recipe
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    const wrapper = document.createElement('div')
    wrapper.appendChild(host)
    document.body.appendChild(wrapper)

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    // Enter Edit mode and make unsaved edits
    const editBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit'
    )!
    await act(async () => {
      click(editBtn)
    })
    const titleInput = host.querySelector('input[name="recipeTitle"]') as HTMLInputElement
    const instructions = host.querySelector(
      'textarea[name="recipeInstructions"]'
    ) as HTMLTextAreaElement
    await act(async () => {
      setInputValue(titleInput, 'My Unsaved Title')
      setInputValue(instructions, 'My unsaved instructions.')
    })

    // Simulate external Pi mutation updating recipe.updatedAt
    recipe = {
      ...recipe,
      title: 'Pi Updated Title',
      instructions: 'Pi updated instructions.',
      updatedAt: '2026-12-29T00:05:00.000Z'
    }
    await act(async () => {
      mock.emitChanged()
    })
    await flush()

    // Reload banner appears and unsaved edits are preserved!
    const banner = host.querySelector('.pf-banner')
    expect(banner?.textContent).toContain('updated externally')
    expect((host.querySelector('input[name="recipeTitle"]') as HTMLInputElement).value).toBe(
      'My Unsaved Title'
    )
    expect(
      (host.querySelector('textarea[name="recipeInstructions"]') as HTMLTextAreaElement).value
    ).toBe('My unsaved instructions.')

    // Cmd/Ctrl+S while inside [inert] MUST be ignored
    wrapper.setAttribute('inert', '')
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    await flush()
    expect(mock.call).not.toHaveBeenCalledWith('diet.updateRecipe', expect.anything())

    // Un-park and click Reload -> pulls Pi's updated version and clears banner
    wrapper.removeAttribute('inert')
    const reloadBtn = Array.from(banner?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Reload'
    )!
    await act(async () => {
      click(reloadBtn)
    })
    expect((host.querySelector('input[name="recipeTitle"]') as HTMLInputElement).value).toBe(
      'Pi Updated Title'
    )
    expect(
      (host.querySelector('textarea[name="recipeInstructions"]') as HTMLTextAreaElement).value
    ).toBe('Pi updated instructions.')
    expect(host.querySelector('.pf-banner')).toBeNull()

    // Cmd+S when active saves the recipe
    await act(async () => {
      setInputValue(host.querySelector('input[name="recipeTitle"]') as HTMLInputElement, 'Saved via Shortcut')
    })
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith(
      'diet.updateRecipe',
      expect.objectContaining({ id: 'rcp-live', title: 'Saved via Shortcut' })
    )

    wrapper.remove()
  })

  it('preserves inline macros when collapsed via Hide Macros and removes them only when cleared', async () => {
    let savedPatch: Record<string, unknown> | null = null
    const recipe = makeRecipe({
      id: 'rcp-inline-macros',
      title: 'Protein Shake',
      ingredients: [
        {
          id: 'ing-whey',
          primary: {
            label: 'Whey Isolate',
            quantity: 1,
            unit: 'scoop',
            macros: { protein: 25, carbs: 2, fat: 1 },
            macroBasis: { amount: 1, unit: 'scoop' }
          }
        }
      ]
    })

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes: [recipe], batches: [] }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateRecipe') {
          savedPatch = params as Record<string, unknown>
          return { ...recipe, updatedAt: '2026-12-29T03:00:00.000Z' }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    // Enter Edit mode (inline macros panel starts expanded for ingredients with saved macros)
    const editBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit'
    )!
    await act(async () => {
      click(editBtn)
    })

    // Collapse via Hide Macros (should NOT delete saved macros or basis)
    const hideBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Hide Macros'
    )!
    await act(async () => {
      click(hideBtn)
    })
    expect(
      Array.from(host.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Macros (set)')
    ).toBe(true)

    // Changing unit while collapsed must not wipe saved macroBasis
    const saveBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save Recipe'
    )!
    await act(async () => {
      setInputValue(host.querySelector('input[name="ing-unit-0"]') as HTMLInputElement, 'g')
    })
    await act(async () => {
      click(saveBtn)
    })
    await flush()

    const savedIngredients = (savedPatch as { ingredients?: Array<{ primary: Record<string, unknown> }> } | null)
      ?.ingredients
    expect(savedIngredients?.[0].primary.macros).toEqual({ protein: 25, carbs: 2, fat: 1 })
    expect(savedIngredients?.[0].primary.macroBasis).toEqual({ amount: 1, unit: 'scoop' })

    // Re-open Edit mode, click Clear inside the macros panel, and verify inline macros are removed on Save
    const editBtn2 = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit'
    )!
    await act(async () => {
      click(editBtn2)
    })
    const clearBtn = host.querySelector(
      'button[aria-label="Clear primary ingredient 1 macros"]'
    ) as HTMLButtonElement
    await act(async () => {
      click(clearBtn)
    })
    const saveBtn2 = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save Recipe'
    )!
    await act(async () => {
      click(saveBtn2)
    })
    await flush()

    const clearedIngredients = (savedPatch as { ingredients?: Array<{ primary: Record<string, unknown> }> } | null)
      ?.ingredients
    expect(clearedIngredients?.[0].primary.macros).toBeUndefined()
    expect(clearedIngredients?.[0].primary.macroBasis).toBeUndefined()
  })

  it('inserts all Markdown snippets when uploading multiple images in one action', async () => {
    const recipe = makeRecipe({
      id: 'rcp-multi-img',
      title: 'Meal Prep Platter',
      instructions: 'Prep steps:'
    })

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes: [recipe], batches: [] }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.addRecipeImage') {
          const { filename } = params as { recipeId: string; filename: string; base64?: string }
          const stem = filename.replace(/\.[^.]+$/, '')
          return { imagePath: `images/${filename}`, markdown: `![${stem}](images/${filename})` }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    const editBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit'
    )!
    await act(async () => {
      click(editBtn)
    })

    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const fileA = new File([new Uint8Array([137, 80, 78, 71])], 'first.png', { type: 'image/png' })
    const fileB = new File([new Uint8Array([137, 80, 78, 71])], 'second.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [fileA, fileB], configurable: true })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    await flush()

    const instructions = host.querySelector(
      'textarea[name="recipeInstructions"]'
    ) as HTMLTextAreaElement
    expect(instructions.value).toContain('![first](images/first.png)')
    expect(instructions.value).toContain('![second](images/second.png)')
  })

  it('refreshes batchMenuItems closure when onAddRecipeToBatch changes', async () => {
    const recipes = [makeRecipe({ id: 'rcp-menu', title: 'Overnight Oats' })]
    const batches = [makeBatch({ id: 'bat-1', title: 'Morning Prep' })]
    const mock = makeMockCtx({
      snapshot: { inventory: [], recipes, batches, batchPortionUsage: {}, regimeDates: [] }
    })
    const rpcClient = createDietRpcClient(mock.ctx.rpc)
    const containerRef = createRef<HTMLDivElement>()
    const firstHandler = vi.fn(async () => {})
    const secondHandler = vi.fn(async () => {})

    await act(async () => {
      root.render(
        <div ref={containerRef}>
          <CookbookView
            recipes={recipes}
            inventory={[]}
            batches={batches}
            loading={false}
            selectedRecipeId="rcp-menu"
            onSelectRecipe={() => {}}
            onAddRecipeToBatch={firstHandler}
            createSignal={{ tab: 'cookbook', seq: 0 }}
            rpcClient={rpcClient}
            onReload={async () => {}}
            onAskAbout={() => {}}
            onOpenExternal={async () => {}}
            externalChangeTick={0}
            containerRef={containerRef}
          />
        </div>
      )
    })

    // Re-render with same recipes/batches references but a new onAddRecipeToBatch callback.
    await act(async () => {
      root.render(
        <div ref={containerRef}>
          <CookbookView
            recipes={recipes}
            inventory={[]}
            batches={batches}
            loading={false}
            selectedRecipeId="rcp-menu"
            onSelectRecipe={() => {}}
            onAddRecipeToBatch={secondHandler}
            createSignal={{ tab: 'cookbook', seq: 0 }}
            rpcClient={rpcClient}
            onReload={async () => {}}
            onAskAbout={() => {}}
            onOpenExternal={async () => {}}
            externalChangeTick={0}
            containerRef={containerRef}
          />
        </div>
      )
    })

    const addBatchTrigger = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add to Batch')
    )!
    await act(async () => {
      click(addBatchTrigger)
    })
    const existingBatchItem = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(
      (m) => m.textContent?.includes('Morning Prep')
    )!
    await act(async () => {
      click(existingBatchItem)
    })
    await flush()

    expect(firstHandler).not.toHaveBeenCalled()
    expect(secondHandler).toHaveBeenCalledTimes(1)
    expect(secondHandler).toHaveBeenCalledWith('rcp-menu', 'bat-1')
  })

  it('does not trigger autoCalculateMacros or overwrite stored macros on unrelated edits to an auto-calculated recipe', async () => {
    const savedPatches: Array<Record<string, unknown>> = []
    const recipe = makeRecipe({
      id: 'rcp-auto-preserve',
      title: 'Macro Preserved Bowl',
      macrosPerPortion: { protein: 62, carbs: 10, fat: 7.2 },
      macrosAutoCalculated: true,
      instructions: 'Original step.'
    })

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return {
            inventory: [
              // Inventory changed dramatically since recipe creation
              makeItem({
                id: 'inv-1',
                label: 'Chicken Breast',
                macros: { protein: 1, carbs: 99, fat: 50 }
              })
            ],
            recipes: [recipe],
            batches: [],
            batchPortionUsage: {},
            regimeDates: []
          }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateRecipe') {
          savedPatches.push(params as Record<string, unknown>)
          return { ...recipe, updatedAt: '2026-12-29T04:00:00.000Z' }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    const cookbookPane = host.querySelector('[data-diet-pane="cookbook"]') as HTMLElement
    await act(async () => {
      click(
        Array.from(cookbookPane.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Edit'
        )!
      )
    })

    await act(async () => {
      setInputValue(
        cookbookPane.querySelector('input[name="recipeTitle"]') as HTMLInputElement,
        'Macro Preserved Bowl Renamed'
      )
      setInputValue(
        cookbookPane.querySelector('textarea[name="recipeInstructions"]') as HTMLTextAreaElement,
        'Updated instructions only.'
      )
    })

    await act(async () => {
      click(
        Array.from(cookbookPane.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Save Recipe'
        )!
      )
    })
    await flush()

    expect(savedPatches).toHaveLength(1)
    expect(savedPatches[0].autoCalculateMacros).toBeUndefined()
    expect(savedPatches[0].macrosAutoCalculated).toBe(true)
    expect(savedPatches[0].macrosPerPortion).toEqual({ protein: 62, carbs: 10, fat: 7.2 })
    expect(savedPatches[0].title).toBe('Macro Preserved Bowl Renamed')
    expect(savedPatches[0].instructions).toBe('Updated instructions only.')

    // Manually editing a macro field flips macrosAutoCalculated to false without autoCalculateMacros
    await act(async () => {
      click(
        Array.from(cookbookPane.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Edit'
        )!
      )
    })
    await act(async () => {
      setInputValue(cookbookPane.querySelector('input[name="recipeProtein"]') as HTMLInputElement, '55')
    })
    await act(async () => {
      click(
        Array.from(cookbookPane.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Save Recipe'
        )!
      )
    })
    await flush()

    expect(savedPatches).toHaveLength(2)
    expect(savedPatches[1].autoCalculateMacros).toBeUndefined()
    expect(savedPatches[1].macrosAutoCalculated).toBe(false)
    expect(savedPatches[1].macrosPerPortion).toEqual({ protein: 55, carbs: 10, fat: 7.2 })
  })

  it('parks inactive internal tab panes preserving RecipeEditor draft and blocking Cmd/Ctrl+S while parked', async () => {
    const recipe = makeRecipe({
      id: 'rcp-park',
      title: 'Saved Title',
      instructions: 'Saved instructions.'
    })
    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return { inventory: [], recipes: [recipe], batches: [] }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateRecipe') {
          return { ...recipe, ...(params as Partial<Recipe>), updatedAt: '2026-12-29T05:00:00.000Z' }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openCookbookTab(host)

    const inventoryPane = host.querySelector('[data-diet-pane="inventory"]') as HTMLElement
    const cookbookPane = host.querySelector('[data-diet-pane="cookbook"]') as HTMLElement
    const batchesPane = host.querySelector('[data-diet-pane="batches"]') as HTMLElement

    expect(cookbookPane.hasAttribute('inert')).toBe(false)
    expect(cookbookPane.getAttribute('aria-hidden')).toBeNull()
    expect(inventoryPane.hasAttribute('inert')).toBe(true)
    expect(inventoryPane.getAttribute('aria-hidden')).toBe('true')
    expect(inventoryPane.classList.contains('diet-tab-pane--parked')).toBe(true)
    expect(batchesPane.hasAttribute('inert')).toBe(true)

    // Enter Edit mode and type unsaved draft changes
    await act(async () => {
      click(
        Array.from(cookbookPane.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Edit'
        )!
      )
    })
    await act(async () => {
      setInputValue(
        cookbookPane.querySelector('input[name="recipeTitle"]') as HTMLInputElement,
        'Draft Across Tabs'
      )
      setInputValue(
        cookbookPane.querySelector('textarea[name="recipeInstructions"]') as HTMLTextAreaElement,
        'Keep me alive while parked.'
      )
    })

    // Switch to Inventory tab -> Cookbook pane stays mounted & parked with inert + aria-hidden
    const tabRadios = Array.from(
      host.querySelectorAll('[role="radiogroup"][aria-label="Diet sections"] [role="radio"]')
    )
    await act(async () => {
      click(tabRadios[0])
    })
    await flush()

    expect(cookbookPane.hasAttribute('inert')).toBe(true)
    expect(cookbookPane.getAttribute('aria-hidden')).toBe('true')
    expect(cookbookPane.classList.contains('diet-tab-pane--parked')).toBe(true)
    expect(inventoryPane.hasAttribute('inert')).toBe(false)

    // Cmd/Ctrl+S while Cookbook is parked MUST NOT submit the recipe
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    await flush()
    expect(mock.call).not.toHaveBeenCalledWith('diet.updateRecipe', expect.anything())

    // Switch back to Cookbook -> draft is completely preserved and Cmd/Ctrl+S saves again
    await openCookbookTab(host)
    expect(cookbookPane.hasAttribute('inert')).toBe(false)
    expect(cookbookPane.getAttribute('aria-hidden')).toBeNull()
    expect((cookbookPane.querySelector('input[name="recipeTitle"]') as HTMLInputElement).value).toBe(
      'Draft Across Tabs'
    )
    expect(
      (cookbookPane.querySelector('textarea[name="recipeInstructions"]') as HTMLTextAreaElement)
        .value
    ).toBe('Keep me alive while parked.')

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith(
      'diet.updateRecipe',
      expect.objectContaining({ id: 'rcp-park', title: 'Draft Across Tabs' })
    )
  })
})
