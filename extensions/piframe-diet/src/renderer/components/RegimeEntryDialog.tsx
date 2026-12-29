import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type JSX,
  type RefObject
} from 'react'
import {
  Badge,
  Banner,
  Button,
  DatePicker,
  Dialog,
  Field,
  Input,
  SegmentedControl,
  Select,
  Textarea
} from '@piframe/ui/react'
import { resolveSmartIngredientChoices } from '../../shared/batch-calc'
import {
  batchDishUsageKey,
  evaluateRegimeEntry,
  isValidCalendarDate
} from '../../shared/regime-calc'
import type {
  AddRegimeEntryInput,
  BatchDishPortionUsage,
  BatchWithRequirements,
  InventoryItem,
  Macros,
  Recipe,
  RegimeEntry,
  RegimeEntrySource,
  RegimeMealSlot,
  UpdateRegimeEntryInput
} from '../../shared/types'
import {
  EPSILON,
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
  'egg',
  'can',
  'pack',
  'scoop'
]

const MEAL_SLOT_OPTIONS: ReadonlyArray<{ value: RegimeMealSlot; label: string }> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'other', label: 'Other' }
]

const SOURCE_OPTIONS: ReadonlyArray<{ value: RegimeEntrySource; label: string }> = [
  { value: 'batch', label: 'From Batch' },
  { value: 'cookbook', label: 'From Cookbook' },
  { value: 'inventory', label: 'From Inventory' }
]

function formatMacroLine(macros: Macros, kcal: number): string {
  return `${roundMacro(macros.protein)}g P · ${roundMacro(macros.carbs)}g C · ${roundMacro(macros.fat)}g F · ${kcal} kcal`
}

function parsePositive(raw: string): number | null {
  if (raw.trim() === '') return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0) return null
  return num
}

function getAvailableForAllocation(
  usage: BatchDishPortionUsage,
  editingEntry: RegimeEntry | null
): number {
  const isEditingSameDish =
    editingEntry !== null &&
    editingEntry.status === 'planned' &&
    editingEntry.source === 'batch' &&
    editingEntry.batchId === usage.batchId &&
    editingEntry.dishId === usage.dishId
  const raw = roundQuantity(
    usage.remainingUnallocated + (isEditingSameDish ? editingEntry.portions : 0)
  )
  return isEditingSameDish ? Math.min(usage.remainingForConsumption, raw) : raw
}

function formatBatchOptionLabel(
  usage: BatchDishPortionUsage,
  editingEntry: RegimeEntry | null
): string {
  const available = getAvailableForAllocation(usage, editingEntry)
  const multSuffix =
    Math.abs(usage.multiplier - 1) > EPSILON ? ` · ×${roundQuantity(usage.multiplier)}` : ''
  return `${usage.recipeTitle} — ${usage.batchTitle} (${available} / ${roundQuantity(usage.totalPortions)} available${multSuffix})`
}

export interface RegimeEntryDialogProps {
  open: boolean
  entry: RegimeEntry | null
  defaultDate: string
  defaultSlot: RegimeMealSlot
  batches: BatchWithRequirements[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
  containerRef: RefObject<HTMLDivElement | null>
  rpcClient: DietRpcClient
  onClose: () => void
  onSaved: (savedDate: string) => Promise<void>
}

export function RegimeEntryDialog({
  open,
  entry,
  defaultDate,
  defaultSlot,
  batches,
  recipes,
  inventory,
  batchPortionUsage,
  containerRef,
  rpcClient,
  onClose,
  onSaved
}: RegimeEntryDialogProps): JSX.Element | null {
  const titleId = useId()
  const unitListId = useId()
  const sessionKeyRef = useRef<string | null>(null)

  const latestRef = useRef({
    entry,
    defaultDate,
    defaultSlot,
    recipes,
    inventory,
    batchPortionUsage
  })
  latestRef.current = {
    entry,
    defaultDate,
    defaultSlot,
    recipes,
    inventory,
    batchPortionUsage
  }

  const [date, setDate] = useState(defaultDate)
  const [mealSlot, setMealSlot] = useState<RegimeMealSlot>(defaultSlot)
  const [source, setSource] = useState<RegimeEntrySource>('batch')
  const [batchDishKey, setBatchDishKey] = useState('')
  const [recipeId, setRecipeId] = useState('')
  const [ingredientChoices, setIngredientChoices] = useState<
    Record<string, 'primary' | 'alternative'>
  >({})
  const [inventoryItemId, setInventoryItemId] = useState('')
  const [portions, setPortions] = useState('1')
  const [multiplier, setMultiplier] = useState('1')
  const [quantity, setQuantity] = useState('1')
  const [unit, setUnit] = useState('g')
  const [notes, setNotes] = useState('')
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) {
      sessionKeyRef.current = null
      return
    }
    const {
      entry: currentEntry,
      defaultDate: initDate,
      defaultSlot: initSlot,
      recipes: initRecipes,
      inventory: initInventory,
      batchPortionUsage: initUsage
    } = latestRef.current

    const nextKey = currentEntry ? `edit:${currentEntry.id}` : 'create'
    if (sessionKeyRef.current === nextKey) return
    sessionKeyRef.current = nextKey

    setSubmitError(null)
    setSaving(false)

    const safeUsage = initUsage ?? {}
    const usageList = Object.values(safeUsage)
    const availableDone = usageList.filter(
      (u) => u.batchStatus === 'done' && u.remainingUnallocated > EPSILON
    )
    const availableInProgress = usageList.filter(
      (u) => u.batchStatus === 'in_progress' && u.remainingUnallocated > EPSILON
    )
    const firstBatchKey =
      availableDone[0] !== undefined
        ? batchDishUsageKey(availableDone[0].batchId, availableDone[0].dishId)
        : availableInProgress[0] !== undefined
          ? batchDishUsageKey(availableInProgress[0].batchId, availableInProgress[0].dishId)
          : ''
    const firstRecipe = initRecipes[0] ?? null
    const firstItem = initInventory[0] ?? null

    if (currentEntry) {
      setDate(currentEntry.date)
      setMealSlot(currentEntry.mealSlot)
      setSource(currentEntry.source)
      setNotes(currentEntry.notes ?? '')

      if (currentEntry.source === 'batch') {
        setBatchDishKey(batchDishUsageKey(currentEntry.batchId, currentEntry.dishId))
        setPortions(String(currentEntry.portions))
        setMultiplier('1')
        setRecipeId(firstRecipe?.id ?? '')
        setIngredientChoices(
          firstRecipe ? resolveSmartIngredientChoices(firstRecipe, 1, initInventory) : {}
        )
        setInventoryItemId(firstItem?.id ?? '')
        setQuantity('1')
        setUnit(firstItem?.unit ?? 'g')
      } else if (currentEntry.source === 'cookbook') {
        setRecipeId(currentEntry.recipeId)
        setPortions(String(currentEntry.portions))
        setMultiplier(String(currentEntry.multiplier ?? 1))
        setIngredientChoices({ ...currentEntry.ingredientChoices })
        setBatchDishKey(firstBatchKey)
        setInventoryItemId(firstItem?.id ?? '')
        setQuantity('1')
        setUnit(firstItem?.unit ?? 'g')
      } else {
        setInventoryItemId(currentEntry.inventoryItemId)
        setQuantity(String(currentEntry.quantity))
        setUnit(currentEntry.unit)
        setBatchDishKey(firstBatchKey)
        setPortions('1')
        setMultiplier('1')
        setRecipeId(firstRecipe?.id ?? '')
        setIngredientChoices(
          firstRecipe ? resolveSmartIngredientChoices(firstRecipe, 1, initInventory) : {}
        )
      }
      return
    }

    const defaultSource: RegimeEntrySource = firstBatchKey
      ? 'batch'
      : firstRecipe
        ? 'cookbook'
        : firstItem
          ? 'inventory'
          : 'batch'

    setDate(initDate)
    setMealSlot(initSlot)
    setSource(defaultSource)
    setBatchDishKey(firstBatchKey)
    setRecipeId(firstRecipe?.id ?? '')
    setIngredientChoices(
      firstRecipe ? resolveSmartIngredientChoices(firstRecipe, 1, initInventory) : {}
    )
    setInventoryItemId(firstItem?.id ?? '')
    setPortions('1')
    setMultiplier('1')
    setQuantity('1')
    setUnit(firstItem?.unit ?? 'g')
    setNotes('')
  }, [open, entry])

  const rawBatches = useMemo(() => batches.map((bw) => bw.batch), [batches])

  const editingBatchKey =
    entry && entry.source === 'batch' ? batchDishUsageKey(entry.batchId, entry.dishId) : null

  const batchGroups = useMemo(() => {
    const done: BatchDishPortionUsage[] = []
    const inProgress: BatchDishPortionUsage[] = []
    for (const usage of Object.values(batchPortionUsage ?? {})) {
      const key = batchDishUsageKey(usage.batchId, usage.dishId)
      const isEditingCurrent = editingBatchKey === key
      if (!isEditingCurrent && usage.remainingUnallocated <= EPSILON) continue
      if (usage.batchStatus === 'done') done.push(usage)
      else if (usage.batchStatus === 'in_progress') inProgress.push(usage)
    }
    return { done, inProgress }
  }, [batchPortionUsage, editingBatchKey])

  const selectedBatchUsage = useMemo(() => {
    if (!batchDishKey) return null
    return (
      Object.values(batchPortionUsage ?? {}).find(
        (u) => batchDishUsageKey(u.batchId, u.dishId) === batchDishKey
      ) ?? null
    )
  }, [batchPortionUsage, batchDishKey])

  const fallbackEditingBatch = useMemo(() => {
    if (!entry || entry.source !== 'batch' || !editingBatchKey) return null
    if (selectedBatchUsage) return null
    if (batchDishKey !== editingBatchKey) return null
    const batch = rawBatches.find((b) => b.id === entry.batchId)
    return {
      batchId: entry.batchId,
      dishId: entry.dishId,
      label: batch ? `${batch.title} (unavailable)` : 'Deleted batch dish'
    }
  }, [entry, editingBatchKey, selectedBatchUsage, batchDishKey, rawBatches])

  const selectedRecipe = useMemo(
    () => recipes.find((r) => r.id === recipeId) ?? null,
    [recipes, recipeId]
  )

  const selectedItem = useMemo(
    () => inventory.find((item) => item.id === inventoryItemId) ?? null,
    [inventory, inventoryItemId]
  )

  const parsedPortions = parsePositive(portions)
  const parsedMultiplier = parsePositive(multiplier)
  const parsedQuantity = parsePositive(quantity)
  const trimmedUnit = unit.trim()

  const liveEval = useMemo(() => {
    if (!open || !isValidCalendarDate(date)) return null
    const nowIso = '2026-01-01T00:00:00.000Z'
    let synthetic: RegimeEntry | null = null

    if (source === 'batch') {
      const targetBatchId =
        selectedBatchUsage?.batchId ?? fallbackEditingBatch?.batchId ?? null
      const targetDishId =
        selectedBatchUsage?.dishId ?? fallbackEditingBatch?.dishId ?? null
      if (!targetBatchId || !targetDishId || parsedPortions === null) return null
      synthetic = {
        id: entry?.id ?? 'preview',
        date,
        mealSlot,
        source: 'batch',
        batchId: targetBatchId,
        dishId: targetDishId,
        portions: roundQuantity(parsedPortions),
        status: 'planned',
        createdAt: nowIso,
        updatedAt: nowIso,
        consumedAt: null
      }
    } else if (source === 'cookbook') {
      if (!recipeId || parsedPortions === null || parsedMultiplier === null) return null
      const roundedMult = roundQuantity(parsedMultiplier)
      if (roundedMult < 0.001) return null
      synthetic = {
        id: entry?.id ?? 'preview',
        date,
        mealSlot,
        source: 'cookbook',
        recipeId,
        portions: roundQuantity(parsedPortions),
        multiplier: roundedMult,
        ingredientChoices,
        status: 'planned',
        createdAt: nowIso,
        updatedAt: nowIso,
        consumedAt: null
      }
    } else {
      if (!inventoryItemId || parsedQuantity === null || !trimmedUnit) return null
      synthetic = {
        id: entry?.id ?? 'preview',
        date,
        mealSlot,
        source: 'inventory',
        inventoryItemId,
        quantity: roundQuantity(parsedQuantity),
        unit: normalizeUnit(trimmedUnit),
        status: 'planned',
        createdAt: nowIso,
        updatedAt: nowIso,
        consumedAt: null
      }
    }

    const baseEval = evaluateRegimeEntry(synthetic, {
      batches: rawBatches,
      recipes,
      inventory,
      batchPortionUsage: batchPortionUsage ?? {}
    })

    if (source === 'batch' && selectedBatchUsage && parsedPortions !== null) {
      const isEditingSameDish =
        entry !== null &&
        entry.status === 'planned' &&
        entry.source === 'batch' &&
        entry.batchId === selectedBatchUsage.batchId &&
        entry.dishId === selectedBatchUsage.dishId
      const roundedPortions = roundQuantity(parsedPortions)
      const needsAllocationCheck =
        !isEditingSameDish || roundedPortions > entry.portions + EPSILON
      if (needsAllocationCheck) {
        const availableForAllocation = getAvailableForAllocation(selectedBatchUsage, entry)
        if (roundedPortions > availableForAllocation + EPSILON) {
          const blocker = `Only ${availableForAllocation} unallocated portion(s) remain for this batch dish.`
          return {
            ...baseEval,
            canConsume: false,
            blockers: baseEval.blockers.includes(blocker)
              ? baseEval.blockers
              : [...baseEval.blockers, blocker]
          }
        }
      }
    }

    return baseEval
  }, [
    open,
    date,
    mealSlot,
    source,
    selectedBatchUsage,
    fallbackEditingBatch,
    parsedPortions,
    recipeId,
    parsedMultiplier,
    ingredientChoices,
    inventoryItemId,
    parsedQuantity,
    trimmedUnit,
    entry,
    rawBatches,
    recipes,
    inventory,
    batchPortionUsage
  ])

  const sourceOptions = useMemo(
    () =>
      SOURCE_OPTIONS.map((opt) => ({
        ...opt,
        disabled: entry !== null && opt.value !== entry.source
      })),
    [entry]
  )

  const formValid = useMemo(() => {
    if (!isValidCalendarDate(date)) return false
    if (source === 'batch') {
      const hasTarget = Boolean(selectedBatchUsage || fallbackEditingBatch)
      return hasTarget && parsedPortions !== null && roundQuantity(parsedPortions) > 0
    }
    if (source === 'cookbook') {
      return (
        Boolean(recipeId) &&
        parsedPortions !== null &&
        roundQuantity(parsedPortions) > 0 &&
        parsedMultiplier !== null &&
        roundQuantity(parsedMultiplier) >= 0.001
      )
    }
    return (
      Boolean(inventoryItemId) &&
      parsedQuantity !== null &&
      roundQuantity(parsedQuantity) > 0 &&
      trimmedUnit.length > 0
    )
  }, [
    date,
    source,
    selectedBatchUsage,
    fallbackEditingBatch,
    parsedPortions,
    recipeId,
    parsedMultiplier,
    inventoryItemId,
    parsedQuantity,
    trimmedUnit
  ])

  if (!open) return null

  const handleGuardedClose = (): void => {
    if (saving) return
    if (isWorkspaceInert(containerRef.current)) return
    onClose()
  }

  const handleRecipeChange = (nextId: string): void => {
    setRecipeId(nextId)
    const nextRecipe = recipes.find((r) => r.id === nextId)
    if (!nextRecipe) {
      setIngredientChoices({})
      return
    }
    const effPortions =
      (parsedPortions ?? 1) * (parsedMultiplier ?? 1)
    setIngredientChoices(resolveSmartIngredientChoices(nextRecipe, effPortions, inventory))
  }

  const handleInventoryItemChange = (nextId: string): void => {
    setInventoryItemId(nextId)
    const nextItem = inventory.find((item) => item.id === nextId)
    if (nextItem && !entry) {
      setUnit(nextItem.unit)
    }
  }

  const handleSubmit = async (consumeNow: boolean): Promise<void> => {
    if (saving) return
    if (!isValidCalendarDate(date)) {
      setSubmitError('Select a valid calendar date.')
      return
    }
    if (!formValid) {
      setSubmitError('Complete all required fields with values greater than 0.')
      return
    }
    if (consumeNow && !liveEval?.canConsume) {
      setSubmitError(
        liveEval?.blockers[0] ?? 'This entry cannot be logged as consumed right now.'
      )
      return
    }

    const trimmedNotes = notes.trim()
    setSubmitError(null)
    setSaving(true)

    try {
      if (entry) {
        const patch: UpdateRegimeEntryInput = {
          mealSlot,
          ...(date !== entry.date ? { newDate: date } : {}),
          ...(trimmedNotes.length > 0
            ? { notes: trimmedNotes }
            : entry.notes
              ? { notes: null }
              : {})
        }
        if (entry.source === 'batch') {
          const targetBatchId =
            selectedBatchUsage?.batchId ?? fallbackEditingBatch?.batchId ?? entry.batchId
          const targetDishId =
            selectedBatchUsage?.dishId ?? fallbackEditingBatch?.dishId ?? entry.dishId
          patch.batchId = targetBatchId
          patch.dishId = targetDishId
          patch.portions = roundQuantity(parsedPortions!)
        } else if (entry.source === 'cookbook') {
          patch.recipeId = recipeId
          patch.portions = roundQuantity(parsedPortions!)
          patch.multiplier = roundQuantity(parsedMultiplier!)
          patch.ingredientChoices = { ...ingredientChoices }
        } else {
          patch.inventoryItemId = inventoryItemId
          patch.quantity = roundQuantity(parsedQuantity!)
          patch.unit = normalizeUnit(trimmedUnit)
        }
        await rpcClient.updateRegimeEntry(entry.date, entry.id, patch)
      } else {
        let input: AddRegimeEntryInput
        if (source === 'batch') {
          input = {
            source: 'batch',
            date,
            mealSlot,
            batchId: selectedBatchUsage!.batchId,
            dishId: selectedBatchUsage!.dishId,
            portions: roundQuantity(parsedPortions!),
            ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
            consumeNow
          }
        } else if (source === 'cookbook') {
          input = {
            source: 'cookbook',
            date,
            mealSlot,
            recipeId,
            portions: roundQuantity(parsedPortions!),
            multiplier: roundQuantity(parsedMultiplier!),
            ingredientChoices: { ...ingredientChoices },
            ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
            consumeNow
          }
        } else {
          input = {
            source: 'inventory',
            date,
            mealSlot,
            inventoryItemId,
            quantity: roundQuantity(parsedQuantity!),
            unit: normalizeUnit(trimmedUnit),
            ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
            consumeNow
          }
        }
        await rpcClient.addRegimeEntry(input)
      }

      onClose()
      await onSaved(date)
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const altIngredients = selectedRecipe
    ? selectedRecipe.ingredients.filter((ing) => Boolean(ing.alternative))
    : []

  const hasBatchOptions =
    batchGroups.done.length > 0 ||
    batchGroups.inProgress.length > 0 ||
    fallbackEditingBatch !== null

  return (
    <Dialog
      open={open}
      size="md"
      ariaLabelledBy={titleId}
      className="diet-dialog diet-regime-dialog"
      onClose={handleGuardedClose}
    >
      <div className="diet-dialog-header">
        <h2 id={titleId} className="diet-dialog-title">
          {entry ? 'Edit Regime Entry' : 'Add Regime Entry'}
        </h2>
      </div>

      <form
        className="diet-dialog-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void handleSubmit(false)
        }}
        noValidate
      >
        {submitError && <Banner tone="err">{submitError}</Banner>}

        <div className="diet-form-row-2">
          <Field label="Date">
            <DatePicker
              ariaLabel="Entry date"
              value={date}
              onChange={(next) => {
                if (next && isValidCalendarDate(next)) setDate(next)
              }}
            />
          </Field>

          <Field label="Meal Slot" htmlFor={`${titleId}-slot`}>
            <Select
              id={`${titleId}-slot`}
              name="mealSlot"
              value={mealSlot}
              onChange={(e) => setMealSlot(e.target.value as RegimeMealSlot)}
            >
              {MEAL_SLOT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Source">
          <SegmentedControl
            value={source}
            options={sourceOptions}
            onChange={setSource}
            ariaLabel="Entry source"
          />
        </Field>

        {source === 'batch' && (
          <>
            {!hasBatchOptions ? (
              <p className="diet-muted diet-recipe-empty-copy">
                No batch dishes with available portions. Create or finish a batch, or pick From Cookbook or From Inventory.
              </p>
            ) : (
              <div className="diet-regime-source-fields">
                <Field label="Batch Dish" htmlFor={`${titleId}-batch-dish`}>
                  <Select
                    id={`${titleId}-batch-dish`}
                    name="batchDishKey"
                    value={batchDishKey}
                    onChange={(e) => setBatchDishKey(e.target.value)}
                  >
                    {batchGroups.done.length > 0 && (
                      <optgroup label="Ready (Done)">
                        {batchGroups.done.map((usage) => {
                          const key = batchDishUsageKey(usage.batchId, usage.dishId)
                          return (
                            <option key={key} value={key}>
                              {formatBatchOptionLabel(usage, entry)}
                            </option>
                          )
                        })}
                      </optgroup>
                    )}
                    {batchGroups.inProgress.length > 0 && (
                      <optgroup label="In Progress (Plan Ahead)">
                        {batchGroups.inProgress.map((usage) => {
                          const key = batchDishUsageKey(usage.batchId, usage.dishId)
                          return (
                            <option key={key} value={key}>
                              {formatBatchOptionLabel(usage, entry)}
                            </option>
                          )
                        })}
                      </optgroup>
                    )}
                    {fallbackEditingBatch && (
                      <option value={editingBatchKey!}>{fallbackEditingBatch.label}</option>
                    )}
                  </Select>
                </Field>

                <Field label="Portions" htmlFor={`${titleId}-batch-portions`}>
                  <Input
                    id={`${titleId}-batch-portions`}
                    name="portions"
                    type="number"
                    min="0.001"
                    step="any"
                    value={portions}
                    onChange={(e) => setPortions(e.target.value)}
                  />
                </Field>
              </div>
            )}
          </>
        )}

        {source === 'cookbook' && (
          <>
            {recipes.length === 0 ? (
              <p className="diet-muted diet-recipe-empty-copy">
                Your cookbook is empty. Add a recipe first to log it here.
              </p>
            ) : (
              <div className="diet-regime-source-fields">
                <Field label="Recipe" htmlFor={`${titleId}-recipe`}>
                  <Select
                    id={`${titleId}-recipe`}
                    name="recipeId"
                    value={recipeId}
                    onChange={(e) => handleRecipeChange(e.target.value)}
                  >
                    {!selectedRecipe && entry?.source === 'cookbook' && (
                      <option value={entry.recipeId}>Deleted recipe</option>
                    )}
                    {recipes.map((recipe) => (
                      <option key={recipe.id} value={recipe.id}>
                        {recipe.title}
                      </option>
                    ))}
                  </Select>
                </Field>

                <div className="diet-form-row-2">
                  <Field label="Portions" htmlFor={`${titleId}-cook-portions`}>
                    <Input
                      id={`${titleId}-cook-portions`}
                      name="portions"
                      type="number"
                      min="0.001"
                      step="any"
                      value={portions}
                      onChange={(e) => setPortions(e.target.value)}
                    />
                  </Field>

                  <Field label="Multiplier" htmlFor={`${titleId}-multiplier`}>
                    <Input
                      id={`${titleId}-multiplier`}
                      name="multiplier"
                      type="number"
                      min="0.001"
                      step="0.1"
                      value={multiplier}
                      onChange={(e) => setMultiplier(e.target.value)}
                    />
                  </Field>
                </div>

                {altIngredients.length > 0 && (
                  <div className="diet-dish-alts">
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
                              variant={activeChoice === 'primary' ? 'primary' : 'secondary'}
                              aria-pressed={activeChoice === 'primary'}
                              onClick={() =>
                                setIngredientChoices((prev) => ({
                                  ...prev,
                                  [ing.id]: 'primary'
                                }))
                              }
                            >
                              {ing.primary.label} ({roundQuantity(ing.primary.quantity)}{' '}
                              {ing.primary.unit})
                            </Button>
                            <Button
                              size="sm"
                              variant={activeChoice === 'alternative' ? 'primary' : 'secondary'}
                              aria-pressed={activeChoice === 'alternative'}
                              onClick={() =>
                                setIngredientChoices((prev) => ({
                                  ...prev,
                                  [ing.id]: 'alternative'
                                }))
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
              </div>
            )}
          </>
        )}

        {source === 'inventory' && (
          <>
            {inventory.length === 0 ? (
              <p className="diet-muted diet-recipe-empty-copy">
                Your inventory is empty. Add an item first to log it here.
              </p>
            ) : (
              <div className="diet-regime-source-fields">
                <Field label="Inventory Item" htmlFor={`${titleId}-inv-item`}>
                  <Select
                    id={`${titleId}-inv-item`}
                    name="inventoryItemId"
                    value={inventoryItemId}
                    onChange={(e) => handleInventoryItemChange(e.target.value)}
                  >
                    {!selectedItem && entry?.source === 'inventory' && (
                      <option value={entry.inventoryItemId}>Deleted inventory item</option>
                    )}
                    {inventory.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                        {item.brand ? ` (${item.brand})` : ''} — {roundQuantity(item.quantity)}{' '}
                        {item.unit}
                      </option>
                    ))}
                  </Select>
                </Field>

                <div className="diet-form-row-2">
                  <Field label="Quantity" htmlFor={`${titleId}-quantity`}>
                    <Input
                      id={`${titleId}-quantity`}
                      name="quantity"
                      type="number"
                      min="0.001"
                      step="any"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                    />
                  </Field>

                  <Field label="Unit" htmlFor={`${titleId}-unit`}>
                    <Input
                      id={`${titleId}-unit`}
                      name="unit"
                      list={unitListId}
                      value={unit}
                      onChange={(e) => setUnit(e.target.value)}
                    />
                    <datalist id={unitListId}>
                      {UNIT_SUGGESTIONS.map((u) => (
                        <option key={u} value={u} />
                      ))}
                    </datalist>
                  </Field>
                </div>
              </div>
            )}
          </>
        )}

        {liveEval && (
          <div className="diet-regime-eval">
            <div className="diet-macro-preview-row">
              <span>Estimated macros</span>
              {liveEval.macrosUnavailable ? (
                <Badge tone="neutral">Macros unavailable for unit</Badge>
              ) : (
                <Badge tone="neutral">{formatMacroLine(liveEval.macros, liveEval.kcal)}</Badge>
              )}
            </div>
            {liveEval.canConsume ? (
              <p className="diet-regime-eval-ok">Ready to log as consumed.</p>
            ) : (
              <Banner tone="warn">
                {liveEval.blockers.join(' ')}
              </Banner>
            )}
          </div>
        )}

        <Field label="Notes (optional)" htmlFor={`${titleId}-notes`}>
          <Textarea
            id={`${titleId}-notes`}
            name="notes"
            rows={2}
            value={notes}
            placeholder="Timing, prep reminders, or substitutions"
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>

        <div className="diet-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={handleGuardedClose}>
            Cancel
          </Button>
          {entry ? (
            <Button type="submit" variant="primary" disabled={saving || !formValid}>
              {saving ? 'Saving…' : 'Save Changes'}
            </Button>
          ) : (
            <>
              <Button type="submit" variant="secondary" disabled={saving || !formValid}>
                {saving ? 'Saving…' : 'Save as Planned'}
              </Button>
              <Button
                variant="primary"
                disabled={saving || !formValid || !liveEval?.canConsume}
                onClick={() => void handleSubmit(true)}
              >
                {saving ? 'Logging…' : 'Log Consumed'}
              </Button>
            </>
          )}
        </div>
      </form>
    </Dialog>
  )
}
