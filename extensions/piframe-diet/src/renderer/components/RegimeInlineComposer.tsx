import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react'
import {
  Badge,
  Banner,
  Button,
  IconButton,
  Input,
  SearchInput,
  type BadgeTone
} from '@piframe/ui/react'
import { canMakeRecipeNow } from '../../shared/batch-calc'
import { batchDishUsageKey, evaluateRegimeEntry } from '../../shared/regime-calc'
import type {
  AddRegimeEntryInput,
  BatchDishPortionUsage,
  BatchWithRequirements,
  InventoryItem,
  Macros,
  Recipe,
  RegimeEntry,
  RegimeEntrySource,
  RegimeMealSlot
} from '../../shared/types'
import {
  EPSILON,
  computeKcal,
  normalizeUnit,
  roundMacro,
  roundQuantity
} from '../../shared/units'
import type { DietRpcClient } from '../rpc-client'
import { isWorkspaceInert } from './InventoryItemDialog'

const UNIT_SUGGESTIONS = [
  'g',
  'kg',
  'mg',
  'ml',
  'cl',
  'dl',
  'l',
  'tsp',
  'tbsp',
  'cup',
  'oz',
  'lb',
  'pcs',
  'slice',
  'clove',
  'scoop',
  'can',
  'pack'
]

type SourceFilter = 'all' | RegimeEntrySource

const SOURCE_FILTERS: Array<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'batch', label: 'Batch' },
  { value: 'cookbook', label: 'Cookbook' },
  { value: 'inventory', label: 'Inventory' }
]

const SOURCE_BADGE: Record<RegimeEntrySource, { label: string; tone: BadgeTone }> = {
  batch: { label: 'Batch', tone: 'accent' },
  cookbook: { label: 'Cookbook', tone: 'neutral' },
  inventory: { label: 'Inventory', tone: 'neutral' }
}

const PORTION_PRESETS = [0.5, 1, 1.5, 2] as const

function inventoryPresetsForUnit(unit: string): number[] {
  const norm = normalizeUnit(unit)
  if (norm === 'g') return [50, 100, 150, 200]
  if (norm === 'kg') return [0.1, 0.25, 0.5, 1]
  if (norm === 'ml') return [50, 100, 200, 250]
  if (norm === 'l') return [0.1, 0.25, 0.5, 1]
  return [1, 2, 3, 4]
}

function defaultInventoryQty(item: InventoryItem): string {
  if (item.macroBasis.amount > 0) {
    return String(roundQuantity(item.macroBasis.amount))
  }
  return '1'
}

function formatMacroLine(macros: Macros, kcal: number): string {
  return `${roundMacro(macros.protein)}g P · ${roundMacro(macros.carbs)}g C · ${roundMacro(macros.fat)}g F · ${kcal} kcal`
}

interface UnifiedCandidate {
  key: string
  source: RegimeEntrySource
  title: string
  subtitle: string
  meta: string
  macrosText: string
  available: boolean
  searchText: string
  batchId?: string
  dishId?: string
  recipeId?: string
  inventoryItemId?: string
}

export interface RegimeInlineComposerProps {
  date: string
  slot: RegimeMealSlot
  slotLabel: string
  batches: BatchWithRequirements[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
  containerRef: RefObject<HTMLDivElement | null>
  rpcClient: DietRpcClient
  onClose: () => void
  onSaved: () => Promise<void>
}

export function RegimeInlineComposer({
  date,
  slot,
  slotLabel,
  batches,
  recipes,
  inventory,
  batchPortionUsage,
  containerRef,
  rpcClient,
  onClose,
  onSaved
}: RegimeInlineComposerProps): JSX.Element {
  const unitListId = useId()
  const composerRef = useRef<HTMLDivElement | null>(null)
  const searchWrapperRef = useRef<HTMLDivElement | null>(null)
  const savingRef = useRef(false)

  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [activeIdx, setActiveIdx] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  const [portions, setPortions] = useState('1')
  const [multiplier, setMultiplier] = useState('1')
  const [ingredientChoices, setIngredientChoices] = useState<
    Record<string, 'primary' | 'alternative'>
  >({})
  const [quantity, setQuantity] = useState('100')
  const [unit, setUnit] = useState('g')
  const [showNote, setShowNote] = useState(false)
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastAddedTitle, setLastAddedTitle] = useState<string | null>(null)

  savingRef.current = saving

  const focusSearchInput = useCallback((): void => {
    const input = searchWrapperRef.current?.querySelector('input')
    if (input && typeof input.focus === 'function') {
      input.focus()
    }
  }, [])

  // Auto-focus the search input on mount or when returning from Step B
  useEffect(() => {
    if (selectedKey === null) {
      focusSearchInput()
    }
  }, [selectedKey, slot, focusSearchInput])

  // Escape closes composer (or returns to search from Step B) while guarding [inert] & saving
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (savingRef.current) return
      if (isWorkspaceInert(containerRef.current)) return
      if (document.body.querySelector('[role="dialog"], [role="alertdialog"]')) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [containerRef, onClose])

  const recipeMap = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes])
  const inventoryMap = useMemo(() => new Map(inventory.map((i) => [i.id, i])), [inventory])

  const allCandidates = useMemo((): UnifiedCandidate[] => {
    const list: UnifiedCandidate[] = []

    // 1. Batch dishes (done with remaining first, then in_progress)
    const sortedBatches = [...batches]
      .filter((b) => b.batch.status === 'done' || b.batch.status === 'in_progress')
      .sort((a, b) => {
        if (a.batch.status !== b.batch.status) {
          return a.batch.status === 'done' ? -1 : 1
        }
        return b.batch.updatedAt.localeCompare(a.batch.updatedAt)
      })

    for (const entry of sortedBatches) {
      const { batch } = entry
      if (batch.status === 'done' && batch.completedSnapshot) {
        for (const snap of batch.completedSnapshot.dishes) {
          const usageKey = batchDishUsageKey(batch.id, snap.dishId)
          const usage = batchPortionUsage[usageKey]
          const remaining = usage ? usage.remainingUnallocated : snap.portions
          if (usage && usage.remainingForConsumption <= EPSILON) continue
          const mult = roundQuantity(snap.multiplier ?? 1)
          const kcal = computeKcal(snap.macrosPerPortion)
          list.push({
            key: `batch:${usageKey}`,
            source: 'batch',
            title: snap.recipeTitle,
            subtitle: `${batch.title}${mult !== 1 ? ` · ×${mult}` : ''}`,
            meta: `${roundQuantity(remaining)} / ${roundQuantity(snap.portions)} left`,
            macrosText: `${roundMacro(snap.macrosPerPortion.protein)}g P · ${kcal} kcal`,
            available: remaining > EPSILON,
            searchText: `${snap.recipeTitle} ${batch.title} batch`.toLowerCase(),
            batchId: batch.id,
            dishId: snap.dishId
          })
        }
      } else if (batch.status === 'in_progress') {
        for (const dish of batch.dishes) {
          const recipe = recipeMap.get(dish.recipeId)
          const title = recipe?.title ?? dish.recipeId
          const mult = roundQuantity(dish.multiplier ?? 1)
          const macros = recipe
            ? {
                protein: roundMacro(recipe.macrosPerPortion.protein * mult),
                carbs: roundMacro(recipe.macrosPerPortion.carbs * mult),
                fat: roundMacro(recipe.macrosPerPortion.fat * mult)
              }
            : { protein: 0, carbs: 0, fat: 0 }
          const kcal = computeKcal(macros)
          list.push({
            key: `batch:${batchDishUsageKey(batch.id, dish.dishId)}`,
            source: 'batch',
            title,
            subtitle: `${batch.title}${mult !== 1 ? ` · ×${mult}` : ''}`,
            meta: `In progress · ${roundQuantity(dish.portions)}p`,
            macrosText: `${roundMacro(macros.protein)}g P · ${kcal} kcal`,
            available: false,
            searchText: `${title} ${batch.title} batch`.toLowerCase(),
            batchId: batch.id,
            dishId: dish.dishId
          })
        }
      }
    }

    // 2. Cookbook recipes
    for (const recipe of recipes) {
      const ready = canMakeRecipeNow(recipe, inventory)
      const kcal = computeKcal(recipe.macrosPerPortion)
      list.push({
        key: `cookbook:${recipe.id}`,
        source: 'cookbook',
        title: recipe.title,
        subtitle: recipe.tags.length > 0 ? recipe.tags.slice(0, 3).join(' · ') : 'Recipe',
        meta: ready ? 'In stock' : 'Short',
        macrosText: `${roundMacro(recipe.macrosPerPortion.protein)}g P · ${kcal} kcal`,
        available: ready,
        searchText: `${recipe.title} ${recipe.tags.join(' ')} cookbook recipe`.toLowerCase(),
        recipeId: recipe.id
      })
    }

    // 3. Inventory items
    for (const item of inventory) {
      const kcal = computeKcal(item.macros)
      list.push({
        key: `inventory:${item.id}`,
        source: 'inventory',
        title: item.label,
        subtitle: item.brand || 'Inventory',
        meta: `${roundQuantity(item.quantity)} ${item.unit}`,
        macrosText: `${roundMacro(item.macros.protein)}g P · ${kcal} kcal / ${roundQuantity(item.macroBasis.amount)}${item.macroBasis.unit}`,
        available: item.quantity > EPSILON,
        searchText: `${item.label} ${item.brand} ${item.notes ?? ''} inventory`.toLowerCase(),
        inventoryItemId: item.id
      })
    }

    return list
  }, [batches, recipes, inventory, batchPortionUsage, recipeMap])

  const filteredCandidates = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allCandidates.filter((c) => {
      if (sourceFilter !== 'all' && c.source !== sourceFilter) return false
      if (!q) return true
      return c.searchText.includes(q)
    })
  }, [allCandidates, query, sourceFilter])

  useEffect(() => {
    setActiveIdx(0)
  }, [query, sourceFilter])

  const selectedCandidate = useMemo(
    () => (selectedKey ? allCandidates.find((c) => c.key === selectedKey) ?? null : null),
    [selectedKey, allCandidates]
  )

  const selectedRecipe = useMemo(
    () =>
      selectedCandidate?.source === 'cookbook' && selectedCandidate.recipeId
        ? recipeMap.get(selectedCandidate.recipeId) ?? null
        : null,
    [selectedCandidate, recipeMap]
  )

  const selectedInventoryItem = useMemo(
    () =>
      selectedCandidate?.source === 'inventory' && selectedCandidate.inventoryItemId
        ? inventoryMap.get(selectedCandidate.inventoryItemId) ?? null
        : null,
    [selectedCandidate, inventoryMap]
  )

  const selectCandidate = (candidate: UnifiedCandidate): void => {
    setSelectedKey(candidate.key)
    setError(null)
    setLastAddedTitle(null)
    setPortions('1')
    setMultiplier('1')
    setIngredientChoices({})
    setShowNote(false)
    setNotes('')
    if (candidate.source === 'inventory' && candidate.inventoryItemId) {
      const item = inventoryMap.get(candidate.inventoryItemId)
      if (item) {
        setQuantity(defaultInventoryQty(item))
        setUnit(item.macroBasis.unit || item.unit)
      }
    }
  }

  const parsedPortions = Number(portions)
  const parsedMultiplier = Number(multiplier)
  const parsedQuantity = Number(quantity)

  const syntheticEntry = useMemo((): RegimeEntry | null => {
    if (!selectedCandidate) return null
    const now = new Date().toISOString()
    if (selectedCandidate.source === 'batch') {
      if (
        !selectedCandidate.batchId ||
        !selectedCandidate.dishId ||
        !Number.isFinite(parsedPortions) ||
        parsedPortions <= 0
      ) {
        return null
      }
      return {
        id: 'reg-inline-preview',
        date,
        mealSlot: slot,
        status: 'planned',
        consumedAt: null,
        source: 'batch',
        batchId: selectedCandidate.batchId,
        dishId: selectedCandidate.dishId,
        portions: roundQuantity(parsedPortions),
        createdAt: now,
        updatedAt: now
      }
    }
    if (selectedCandidate.source === 'cookbook') {
      if (
        !selectedCandidate.recipeId ||
        !Number.isFinite(parsedPortions) ||
        parsedPortions <= 0 ||
        !Number.isFinite(parsedMultiplier) ||
        parsedMultiplier <= 0
      ) {
        return null
      }
      return {
        id: 'reg-inline-preview',
        date,
        mealSlot: slot,
        status: 'planned',
        consumedAt: null,
        source: 'cookbook',
        recipeId: selectedCandidate.recipeId,
        portions: roundQuantity(parsedPortions),
        multiplier: roundQuantity(parsedMultiplier),
        ingredientChoices: { ...ingredientChoices },
        createdAt: now,
        updatedAt: now
      }
    }
    if (
      !selectedCandidate.inventoryItemId ||
      !Number.isFinite(parsedQuantity) ||
      parsedQuantity <= 0 ||
      !unit.trim()
    ) {
      return null
    }
    return {
      id: 'reg-inline-preview',
      date,
      mealSlot: slot,
      status: 'planned',
      consumedAt: null,
      source: 'inventory',
      inventoryItemId: selectedCandidate.inventoryItemId,
      quantity: roundQuantity(parsedQuantity),
      unit: unit.trim(),
      createdAt: now,
      updatedAt: now
    }
  }, [
    selectedCandidate,
    date,
    slot,
    parsedPortions,
    parsedMultiplier,
    ingredientChoices,
    parsedQuantity,
    unit
  ])

  const plainBatches = useMemo(() => batches.map((b) => b.batch), [batches])

  const liveEval = useMemo(() => {
    if (!syntheticEntry) return null
    const baseEval = evaluateRegimeEntry(syntheticEntry, {
      batches: plainBatches,
      recipes,
      inventory,
      batchPortionUsage
    })
    if (syntheticEntry.source !== 'batch') return baseEval

    const usageKey = batchDishUsageKey(syntheticEntry.batchId, syntheticEntry.dishId)
    const usage = batchPortionUsage[usageKey]
    if (!usage || usage.batchStatus !== 'done') return baseEval
    if (syntheticEntry.portions <= usage.remainingUnallocated + EPSILON) return baseEval

    const blocker =
      usage.remainingUnallocated <= EPSILON
        ? 'No unallocated portions remain for this batch dish.'
        : `Only ${roundQuantity(usage.remainingUnallocated)} unallocated portion(s) remain for this batch dish.`
    const blockers = baseEval.blockers.includes(blocker)
      ? baseEval.blockers
      : [blocker, ...baseEval.blockers]
    return {
      ...baseEval,
      canConsume: false,
      blockers
    }
  }, [syntheticEntry, plainBatches, recipes, inventory, batchPortionUsage])

  const formValid = Boolean(syntheticEntry)

  const handleSubmit = async (consumeNow: boolean): Promise<void> => {
    if (!selectedCandidate || !syntheticEntry || saving) return
    if (consumeNow && !liveEval?.canConsume) return
    setSaving(true)
    setError(null)
    try {
      const trimmedNotes = notes.trim() || undefined
      let payload: AddRegimeEntryInput
      if (selectedCandidate.source === 'batch' && syntheticEntry.source === 'batch') {
        payload = {
          date,
          mealSlot: slot,
          source: 'batch',
          batchId: syntheticEntry.batchId,
          dishId: syntheticEntry.dishId,
          portions: syntheticEntry.portions,
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          consumeNow
        }
      } else if (selectedCandidate.source === 'cookbook' && syntheticEntry.source === 'cookbook') {
        const hasChoices = Object.keys(syntheticEntry.ingredientChoices).length > 0
        payload = {
          date,
          mealSlot: slot,
          source: 'cookbook',
          recipeId: syntheticEntry.recipeId,
          portions: syntheticEntry.portions,
          multiplier: syntheticEntry.multiplier,
          ...(hasChoices ? { ingredientChoices: syntheticEntry.ingredientChoices } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          consumeNow
        }
      } else if (syntheticEntry.source === 'inventory') {
        payload = {
          date,
          mealSlot: slot,
          source: 'inventory',
          inventoryItemId: syntheticEntry.inventoryItemId,
          quantity: syntheticEntry.quantity,
          unit: syntheticEntry.unit,
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          consumeNow
        }
      } else {
        return
      }

      const addedTitle = selectedCandidate.title
      await rpcClient.addRegimeEntry(payload)
      await onSaved()
      setSelectedKey(null)
      setQuery('')
      setNotes('')
      setShowNote(false)
      setLastAddedTitle(addedTitle)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (filteredCandidates.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIdx((prev) => (prev + 1) % filteredCandidates.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIdx((prev) => (prev - 1 + filteredCandidates.length) % filteredCandidates.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const chosen = filteredCandidates[activeIdx] ?? filteredCandidates[0]
      if (chosen) selectCandidate(chosen)
    }
  }

  const handleConfigureKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter') return
    if (!formValid || saving) return
    event.preventDefault()
    if (event.shiftKey) {
      void handleSubmit(false)
    } else if (liveEval?.canConsume) {
      void handleSubmit(true)
    } else {
      void handleSubmit(false)
    }
  }

  const stepPortions = (delta: number): void => {
    const current = Number.isFinite(parsedPortions) && parsedPortions > 0 ? parsedPortions : 1
    const next = Math.max(0.5, roundQuantity(current + delta))
    setPortions(String(next))
  }

  const altIngredients = useMemo(
    () => selectedRecipe?.ingredients.filter((ing) => Boolean(ing.alternative)) ?? [],
    [selectedRecipe]
  )

  const inventoryPresets = useMemo(
    () => (selectedInventoryItem ? inventoryPresetsForUnit(unit || selectedInventoryItem.unit) : []),
    [selectedInventoryItem, unit]
  )

  return (
    <div
      ref={composerRef}
      className="diet-inline-composer"
      data-inline-composer={slot}
      aria-label={`Add entry to ${slotLabel}`}
    >
      <datalist id={unitListId}>
        {UNIT_SUGGESTIONS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>

      {!selectedCandidate ? (
        <div className="diet-composer-search-step" onKeyDown={handleSearchKeyDown}>
          <div className="diet-composer-search-bar">
            <div ref={searchWrapperRef} className="diet-composer-search-input">
              <SearchInput
                value={query}
                onValueChange={(next) => {
                  setQuery(next)
                  setLastAddedTitle(null)
                }}
                placeholder={`Add to ${slotLabel} — search batches, recipes, or inventory…`}
                aria-label={`Search items for ${slotLabel}`}
                controlSize="sm"
              />
            </div>

            <div className="diet-composer-filters" role="group" aria-label="Filter item source">
              {SOURCE_FILTERS.map((opt) => (
                <Button
                  key={opt.value}
                  variant="ghost"
                  size="sm"
                  className={`diet-composer-filter-btn${sourceFilter === opt.value ? ' is-active' : ''}`}
                  aria-pressed={sourceFilter === opt.value}
                  onClick={() => setSourceFilter(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>

            <IconButton
              icon="close"
              size="sm"
              aria-label="Close quick add"
              onClick={onClose}
            />
          </div>

          {lastAddedTitle && (
            <div className="diet-composer-added-hint">
              Added &ldquo;{lastAddedTitle}&rdquo; — keep adding or press Esc
            </div>
          )}

          <div className="diet-composer-results" role="listbox" aria-label="Matching items">
            {filteredCandidates.length === 0 ? (
              <div className="diet-composer-empty">
                {allCandidates.length === 0
                  ? 'Add inventory items, recipes, or batches first to log meals here.'
                  : 'No matching items found.'}
              </div>
            ) : (
              filteredCandidates.map((cand, idx) => {
                const badge = SOURCE_BADGE[cand.source]
                const isHighlighted = idx === activeIdx
                return (
                  <button
                    key={cand.key}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    data-candidate-key={cand.key}
                    className={`diet-composer-option${isHighlighted ? ' is-highlighted' : ''}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => selectCandidate(cand)}
                  >
                    <div className="diet-composer-option-main">
                      <span className="diet-composer-option-title">{cand.title}</span>
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                      <span className="diet-composer-option-sub">{cand.subtitle}</span>
                    </div>
                    <div className="diet-composer-option-right">
                      <span
                        className={`diet-composer-option-meta${cand.available ? '' : ' is-short'}`}
                      >
                        {cand.meta}
                      </span>
                      <span className="diet-composer-option-macros">{cand.macrosText}</span>
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </div>
      ) : (
        <div className="diet-composer-config-step" onKeyDown={handleConfigureKeyDown}>
          <div className="diet-composer-config-head">
            <div className="diet-composer-config-title-group">
              <IconButton
                icon="chevronLeft"
                size="sm"
                aria-label="Back to search"
                disabled={saving}
                onClick={() => {
                  setSelectedKey(null)
                  setError(null)
                }}
              />
              <span className="diet-composer-selected-title">{selectedCandidate.title}</span>
              <Badge tone={SOURCE_BADGE[selectedCandidate.source].tone}>
                {SOURCE_BADGE[selectedCandidate.source].label}
              </Badge>
            </div>

            <div className="diet-composer-config-right">
              {liveEval && (
                <span className="diet-composer-live-macros">
                  {liveEval.macrosUnavailable
                    ? 'Macros unavailable for unit'
                    : formatMacroLine(liveEval.macros, liveEval.kcal)}
                </span>
              )}
              <IconButton
                icon="close"
                size="sm"
                aria-label="Close quick add"
                disabled={saving}
                onClick={onClose}
              />
            </div>
          </div>

          <div className="diet-composer-controls-row">
            {selectedCandidate.source === 'inventory' ? (
              <>
                <div className="diet-composer-presets" role="group" aria-label="Quantity presets">
                  {inventoryPresets.map((preset) => {
                    const active = Math.abs(parsedQuantity - preset) <= EPSILON
                    return (
                      <Button
                        key={preset}
                        variant="ghost"
                        size="sm"
                        className={`diet-composer-preset-btn${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => setQuantity(String(preset))}
                      >
                        {preset}
                        {unit ? ` ${unit}` : ''}
                      </Button>
                    )
                  })}
                </div>
                <div className="diet-composer-qty-inputs">
                  <Input
                    name="quantity"
                    aria-label="Quantity"
                    type="number"
                    min="0.001"
                    step="any"
                    controlSize="sm"
                    className="diet-composer-num-input"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  />
                  <Input
                    name="unit"
                    aria-label="Unit"
                    list={unitListId}
                    controlSize="sm"
                    className="diet-composer-unit-input"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="diet-composer-presets" role="group" aria-label="Portion presets">
                  {PORTION_PRESETS.map((preset) => {
                    const active = Math.abs(parsedPortions - preset) <= EPSILON
                    return (
                      <Button
                        key={preset}
                        variant="ghost"
                        size="sm"
                        className={`diet-composer-preset-btn${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => setPortions(String(preset))}
                      >
                        {preset}p
                      </Button>
                    )
                  })}
                </div>

                <div className="diet-portion-stepper">
                  <IconButton
                    icon="minus"
                    size="sm"
                    aria-label="Decrease portions"
                    disabled={saving}
                    onClick={() => stepPortions(-0.5)}
                  />
                  <Input
                    name="portions"
                    aria-label="Portions"
                    type="number"
                    min="0.001"
                    step="any"
                    controlSize="sm"
                    className="diet-portion-input"
                    value={portions}
                    onChange={(e) => setPortions(e.target.value)}
                  />
                  <IconButton
                    icon="plus"
                    size="sm"
                    aria-label="Increase portions"
                    disabled={saving}
                    onClick={() => stepPortions(0.5)}
                  />
                </div>

                {selectedCandidate.source === 'cookbook' && (
                  <div className="diet-multiplier-control">
                    <span className="diet-multiplier-prefix">×</span>
                    <Input
                      name="multiplier"
                      aria-label="Portion multiplier"
                      type="number"
                      min="0.001"
                      step="0.05"
                      controlSize="sm"
                      className="diet-multiplier-input"
                      value={multiplier}
                      onChange={(e) => setMultiplier(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}

            <Button
              variant="ghost"
              size="sm"
              className="diet-composer-note-toggle"
              onClick={() => setShowNote((prev) => !prev)}
            >
              {showNote ? 'Hide Note' : '+ Note'}
            </Button>
          </div>

          {selectedCandidate.source === 'cookbook' && altIngredients.length > 0 && (
            <div className="diet-composer-alts">
              {altIngredients.map((ing) => {
                const activeChoice =
                  ingredientChoices[ing.id] === 'alternative' ? 'alternative' : 'primary'
                return (
                  <div key={ing.id} className="diet-alt-toggle-row">
                    <span className="diet-alt-toggle-label">
                      {ing.primary.label} / {ing.alternative!.label}
                    </span>
                    <div className="diet-alt-toggle-buttons">
                      <Button
                        size="sm"
                        variant={activeChoice === 'primary' ? 'secondary' : 'ghost'}
                        aria-pressed={activeChoice === 'primary'}
                        onClick={() =>
                          setIngredientChoices((prev) => ({ ...prev, [ing.id]: 'primary' }))
                        }
                      >
                        {ing.primary.label} ({roundQuantity(ing.primary.quantity)}{' '}
                        {ing.primary.unit})
                      </Button>
                      <Button
                        size="sm"
                        variant={activeChoice === 'alternative' ? 'secondary' : 'ghost'}
                        aria-pressed={activeChoice === 'alternative'}
                        onClick={() =>
                          setIngredientChoices((prev) => ({ ...prev, [ing.id]: 'alternative' }))
                        }
                      >
                        {ing.alternative!.label} ({roundQuantity(ing.alternative!.quantity)}{' '}
                        {ing.alternative!.unit})
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {showNote && (
            <Input
              name="notes"
              aria-label="Entry notes"
              controlSize="sm"
              value={notes}
              placeholder="Optional note (timing, prep, substitutions)…"
              onChange={(e) => setNotes(e.target.value)}
            />
          )}

          {error && (
            <Banner tone="err" onDismiss={() => setError(null)}>
              {error}
            </Banner>
          )}

          {liveEval && !liveEval.canConsume && liveEval.blockers.length > 0 && (
            <p className="diet-composer-blocker" role="status">
              {liveEval.blockers.join(' ')}
            </p>
          )}

          <div className="diet-composer-footer">
            <span className="diet-composer-hint">
              {liveEval?.canConsume
                ? 'Enter to log · Shift+Enter to plan · Esc to close'
                : 'Enter to plan · Esc to close'}
            </span>
            <div className="diet-row-actions">
              <Button
                variant="ghost"
                size="sm"
                disabled={saving || !formValid}
                onClick={() => void handleSubmit(false)}
              >
                {saving ? 'Saving…' : 'Save as Planned'}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={saving || !formValid || !liveEval?.canConsume}
                onClick={() => void handleSubmit(true)}
              >
                {saving ? 'Logging…' : 'Log Consumed'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
