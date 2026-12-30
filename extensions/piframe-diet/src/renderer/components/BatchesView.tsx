import {
  useCallback,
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
  ConfirmDialog,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  LoadingState,
  Select,
  StateCard,
  Tabs,
  Textarea,
  type BadgeTone
} from '@piframe/ui/react'
import type {
  BatchDishInput,
  BatchDishPortionUsage,
  BatchRequirement,
  BatchRequirementStatus,
  BatchStatus,
  BatchWithRequirements,
  ChatQuote,
  InventoryItem,
  Macros,
  Recipe,
  RecipeIngredientSpec,
  RestockInventoryItemInput,
  UpdateBatchInput
} from '../../shared/types'
import { batchDishUsageKey } from '../../shared/regime-calc'
import {
  EPSILON,
  areUnitsCompatible,
  computeKcal,
  getUnitFamily,
  normalizeLabel,
  roundMacro,
  roundQuantity
} from '../../shared/units'
import type { DietCreateSignal } from '../DietApp'
import type { DietRpcClient } from '../rpc-client'
import { BatchRestockDialog } from './BatchRestockDialog'
import { isWorkspaceInert } from './InventoryItemDialog'

type BatchFilter = 'all' | BatchStatus
type RequirementFilter = 'all' | 'to_buy' | 'available' | 'unit_mismatch'

const STATUS_META: Record<BatchStatus, { label: string; tone: BadgeTone }> = {
  in_progress: { label: 'In Progress', tone: 'accent' },
  done: { label: 'Done', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'neutral' }
}

const REQ_STATUS_META: Record<BatchRequirementStatus, { label: string; tone: BadgeTone }> = {
  available: { label: 'Available', tone: 'ok' },
  partial: { label: 'Partial', tone: 'warn' },
  missing: { label: 'Missing', tone: 'err' },
  unit_mismatch: { label: 'Unit Mismatch', tone: 'warn' }
}

const STATUS_GROUPS: ReadonlyArray<{ status: BatchStatus; label: string }> = [
  { status: 'in_progress', label: 'In Progress' },
  { status: 'done', label: 'Done' },
  { status: 'cancelled', label: 'Cancelled' }
]

const ZERO_MACROS: Macros = { protein: 0, carbs: 0, fat: 0 }

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

function formatMacroLine(macros: Macros): string {
  return `${roundMacro(macros.protein)}g P · ${roundMacro(macros.carbs)}g C · ${roundMacro(macros.fat)}g F · ${computeKcal(macros)} kcal`
}

function isSpecCovered(spec: RecipeIngredientSpec, portions: number, inventory: InventoryItem[]): boolean {
  const normLabel = normalizeLabel(spec.label)
  const unitInfo = getUnitFamily(spec.unit)
  const requiredBase = spec.quantity * portions * unitInfo.toBaseFactor
  let totalBase = 0
  for (const item of inventory) {
    if (normalizeLabel(item.label) !== normLabel) continue
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue
    if (!areUnitsCompatible(item.unit, spec.unit)) continue
    totalBase += item.quantity * getUnitFamily(item.unit).toBaseFactor
  }
  return totalBase + EPSILON >= requiredBase
}

function buildDeductionSummary(entry: BatchWithRequirements): string {
  const reqs = entry.requirements?.requirements ?? []
  const lines: string[] = []
  for (const req of reqs) {
    for (const d of req.plannedDeductions) {
      const brandPart = d.brand ? ` (${d.brand})` : ''
      lines.push(
        `${d.label}${brandPart}: ${roundQuantity(d.deductedQuantity)} ${d.unit} (${roundQuantity(d.remainingQuantity)} ${d.unit} remaining)`
      )
    }
  }
  if (lines.length === 0) {
    return 'Mark this batch as done? Its preparation date and contents will be locked.'
  }
  return `Deduct from inventory: ${lines.join('; ')}. Once marked done, the preparation date and batch contents are locked.`
}

function buildShortfallMessage(entry: BatchWithRequirements): {
  tone: 'info' | 'warn' | 'err'
  text: string
} | null {
  const reqs = entry.requirements
  if (!reqs || reqs.canComplete) return null
  if (entry.batch.dishes.length === 0) {
    return {
      tone: 'info',
      text: 'Add at least one recipe to calculate requirements and complete this batch.'
    }
  }
  if (reqs.missingRecipeIds.length > 0) {
    return {
      tone: 'err',
      text: `Cannot mark done: references missing recipe(s): ${reqs.missingRecipeIds.join(', ')}.`
    }
  }
  const shortItems = reqs.requirements.filter(
    (r) => r.status === 'missing' || r.status === 'partial'
  )
  const mismatchItems = reqs.requirements.filter((r) => r.status === 'unit_mismatch')
  const parts: string[] = []
  if (shortItems.length > 0) {
    parts.push(
      `${shortItems.length} missing/short item${shortItems.length === 1 ? '' : 's'} (${shortItems.map((r) => r.label).join(', ')})`
    )
  }
  if (mismatchItems.length > 0) {
    parts.push(
      `${mismatchItems.length} unit mismatch${mismatchItems.length === 1 ? '' : 'es'} (${mismatchItems.map((r) => r.label).join(', ')})`
    )
  }
  return {
    tone: 'warn',
    text: `Cannot mark done yet: ${parts.join(' and ')}. Restock or resolve items below to continue.`
  }
}

interface NewBatchDishDraft {
  key: string
  recipeId: string
  portions: string
  multiplier: string
}

interface NewBatchDialogProps {
  open: boolean
  recipes: Recipe[]
  containerRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onCreate: (title: string, dishes: BatchDishInput[], notes?: string) => Promise<void>
}

function NewBatchDialog({
  open,
  recipes,
  containerRef,
  onClose,
  onCreate
}: NewBatchDialogProps): JSX.Element | null {
  const titleId = useId()
  const rowCounterRef = useRef(0)
  const wasOpenRef = useRef(false)
  const [title, setTitle] = useState('')
  const [dishes, setDishes] = useState<NewBatchDishDraft[]>([])
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setTitle('')
    setNotes('')
    setError(null)
    setSaving(false)
    if (recipes.length > 0) {
      rowCounterRef.current += 1
      setDishes([
        {
          key: `nbd-${rowCounterRef.current}`,
          recipeId: recipes[0].id,
          portions: '1',
          multiplier: '1'
        }
      ])
    } else {
      setDishes([])
    }
  }, [open, recipes])

  if (!open) return null

  const handleClose = (): void => {
    if (saving) return
    if (isWorkspaceInert(containerRef.current)) return
    onClose()
  }

  const handleAddDishRow = (): void => {
    if (recipes.length === 0) return
    const usedIds = new Set(dishes.map((d) => d.recipeId))
    const nextRecipe = recipes.find((r) => !usedIds.has(r.id)) ?? recipes[0]
    rowCounterRef.current += 1
    setDishes((prev) => [
      ...prev,
      {
        key: `nbd-${rowCounterRef.current}`,
        recipeId: nextRecipe.id,
        portions: '1',
        multiplier: '1'
      }
    ])
  }

  const handleUpdateDishRow = (
    key: string,
    patch: Partial<Omit<NewBatchDishDraft, 'key'>>
  ): void => {
    setDishes((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const handleRemoveDishRow = (key: string): void => {
    setDishes((prev) => prev.filter((row) => row.key !== key))
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    const trimmed = title.trim()
    if (!trimmed) {
      setError('Batch title is required.')
      return
    }
    const parsedDishes: BatchDishInput[] = []
    for (let i = 0; i < dishes.length; i += 1) {
      const row = dishes[i]
      if (!row.recipeId) {
        setError(`Select a recipe for dish ${i + 1}.`)
        return
      }
      const portions = roundQuantity(Number(row.portions))
      if (!Number.isFinite(portions) || portions < 0.001) {
        setError(`Enter portions of at least 0.001 for dish ${i + 1}.`)
        return
      }
      const multiplier = roundQuantity(Number(row.multiplier))
      if (!Number.isFinite(multiplier) || multiplier < 0.001) {
        setError(`Enter a multiplier of at least 0.001 for dish ${i + 1}.`)
        return
      }
      parsedDishes.push({
        recipeId: row.recipeId,
        portions,
        ...(Math.abs(multiplier - 1) > EPSILON ? { multiplier } : {})
      })
    }
    setError(null)
    setSaving(true)
    try {
      await onCreate(trimmed, parsedDishes, notes.trim() || undefined)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      size="md"
      ariaLabelledBy={titleId}
      className="diet-dialog"
      onClose={handleClose}
    >
      <div className="diet-dialog-header">
        <h2 id={titleId} className="diet-dialog-title">
          New Batch
        </h2>
      </div>
      <form className="diet-dialog-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {error && <Banner tone="err">{error}</Banner>}
        <Field label="Title" htmlFor={`${titleId}-title`}>
          <Input
            id={`${titleId}-title`}
            name="title"
            value={title}
            placeholder="e.g. Week 52 Meal Prep"
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <div className="diet-new-batch-dishes">
          <div className="diet-new-batch-dishes-head">
            <span className="diet-new-batch-dishes-label">Recipes</span>
            {recipes.length > 0 && (
              <Button variant="secondary" size="sm" icon="plus" onClick={handleAddDishRow}>
                Add Recipe
              </Button>
            )}
          </div>
          {recipes.length === 0 ? (
            <p className="diet-muted diet-recipe-empty-copy">
              No recipes in Cookbook yet. You can create an empty batch now and add recipes later.
            </p>
          ) : dishes.length === 0 ? (
            <p className="diet-muted diet-recipe-empty-copy">
              No recipes selected yet. Click Add Recipe or create an empty batch.
            </p>
          ) : (
            <div className="diet-new-batch-dish-list">
              {dishes.map((row, idx) => (
                <div key={row.key} className="diet-new-batch-dish-row">
                  <Select
                    aria-label={`Recipe ${idx + 1}`}
                    name={`batchDishRecipe-${idx}`}
                    value={row.recipeId}
                    onChange={(e) => handleUpdateDishRow(row.key, { recipeId: e.target.value })}
                  >
                    {recipes.map((recipe) => (
                      <option key={recipe.id} value={recipe.id}>
                        {recipe.title}
                      </option>
                    ))}
                  </Select>
                  <Input
                    type="number"
                    min="0.001"
                    step="1"
                    aria-label={`Portions ${idx + 1}`}
                    name={`batchDishPortions-${idx}`}
                    value={row.portions}
                    title="Portions"
                    onChange={(e) => handleUpdateDishRow(row.key, { portions: e.target.value })}
                  />
                  <div className="diet-multiplier-input-wrap">
                    <span className="diet-multiplier-prefix" aria-hidden="true">
                      ×
                    </span>
                    <Input
                      type="number"
                      min="0.001"
                      step="0.1"
                      aria-label={`Multiplier ${idx + 1}`}
                      name={`batchDishMultiplier-${idx}`}
                      value={row.multiplier}
                      title="Portion multiplier"
                      onChange={(e) =>
                        handleUpdateDishRow(row.key, { multiplier: e.target.value })
                      }
                    />
                  </div>
                  <IconButton
                    icon="trash"
                    variant="danger"
                    size="sm"
                    aria-label={`Remove dish ${idx + 1}`}
                    tooltip="Remove"
                    onClick={() => handleRemoveDishRow(row.key)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        <Field label="Notes (optional)" htmlFor={`${titleId}-notes`}>
          <Textarea
            id={`${titleId}-notes`}
            name="notes"
            rows={2}
            value={notes}
            placeholder="Container plan or prep notes"
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        <div className="diet-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Creating…' : 'Create Batch'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

interface AddRecipeDialogProps {
  open: boolean
  recipes: Recipe[]
  containerRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onAdd: (recipeId: string, portions: number, multiplier: number) => Promise<void>
}

function AddRecipeDialog({
  open,
  recipes,
  containerRef,
  onClose,
  onAdd
}: AddRecipeDialogProps): JSX.Element | null {
  const titleId = useId()
  const [recipeId, setRecipeId] = useState('')
  const [portions, setPortions] = useState('1')
  const [multiplier, setMultiplier] = useState('1')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setRecipeId(recipes[0]?.id ?? '')
    setPortions('1')
    setMultiplier('1')
    setError(null)
    setSaving(false)
  }, [open, recipes])

  if (!open) return null

  const parsedPreviewPortions = Number(portions)
  const parsedPreviewMultiplier = Number(multiplier)
  const roundedPreviewPortions =
    Number.isFinite(parsedPreviewPortions) && parsedPreviewPortions > 0
      ? roundQuantity(parsedPreviewPortions)
      : null
  const roundedPreviewMultiplier =
    Number.isFinite(parsedPreviewMultiplier) && parsedPreviewMultiplier > 0
      ? roundQuantity(parsedPreviewMultiplier)
      : null
  const effectivePreview =
    roundedPreviewPortions !== null &&
    roundedPreviewPortions > 0 &&
    roundedPreviewMultiplier !== null &&
    roundedPreviewMultiplier >= 0.001 &&
    Math.abs(roundedPreviewMultiplier - 1) > EPSILON
      ? roundQuantity(roundedPreviewPortions * roundedPreviewMultiplier)
      : null

  const handleClose = (): void => {
    if (saving) return
    if (isWorkspaceInert(containerRef.current)) return
    onClose()
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    if (!recipeId) {
      setError('Select a recipe.')
      return
    }
    const parsedPortions = Number(portions)
    const roundedPortions = roundQuantity(parsedPortions)
    if (!Number.isFinite(parsedPortions) || parsedPortions <= 0 || roundedPortions <= 0) {
      setError('Enter portions greater than 0.')
      return
    }
    const parsedMultiplier = Number(multiplier)
    const roundedMultiplier = roundQuantity(parsedMultiplier)
    if (
      !Number.isFinite(parsedMultiplier) ||
      parsedMultiplier <= 0 ||
      roundedMultiplier < 0.001
    ) {
      setError('Enter a multiplier of at least 0.001.')
      return
    }
    setError(null)
    setSaving(true)
    try {
      await onAdd(recipeId, roundedPortions, roundedMultiplier)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      size="sm"
      ariaLabelledBy={titleId}
      className="diet-dialog"
      onClose={handleClose}
    >
      <div className="diet-dialog-header">
        <h2 id={titleId} className="diet-dialog-title">
          Add Recipe to Batch
        </h2>
      </div>
      <form className="diet-dialog-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {error && <Banner tone="err">{error}</Banner>}
        {recipes.length === 0 ? (
          <p className="diet-muted diet-recipe-empty-copy">
            Your cookbook is empty. Create a recipe first to add it to this batch.
          </p>
        ) : (
          <>
            <Field label="Recipe" htmlFor={`${titleId}-recipe`}>
              <Select
                id={`${titleId}-recipe`}
                name="recipeId"
                value={recipeId}
                onChange={(e) => setRecipeId(e.target.value)}
              >
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="diet-form-row-2">
              <Field label="Portions" htmlFor={`${titleId}-portions`}>
                <Input
                  id={`${titleId}-portions`}
                  name="portions"
                  type="number"
                  min="0.01"
                  step="any"
                  value={portions}
                  onChange={(e) => setPortions(e.target.value)}
                />
              </Field>
              <Field label="Multiplier" htmlFor={`${titleId}-multiplier`}>
                <Input
                  id={`${titleId}-multiplier`}
                  name="dishMultiplier"
                  type="number"
                  min="0.001"
                  step="0.1"
                  value={multiplier}
                  onChange={(e) => setMultiplier(e.target.value)}
                />
              </Field>
            </div>
            {effectivePreview !== null && (
              <p className="diet-muted diet-multiplier-preview">
                Effective: {roundedPreviewPortions} × {roundedPreviewMultiplier} ={' '}
                {effectivePreview} base {effectivePreview === 1 ? 'portion' : 'portions'}
              </p>
            )}
          </>
        )}
        <div className="diet-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={handleClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || recipes.length === 0}
          >
            {saving ? 'Adding…' : 'Add to Batch'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export interface BatchesViewProps {
  batches: BatchWithRequirements[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage?: Record<string, BatchDishPortionUsage>
  loading: boolean
  selectedBatchId: string | null
  onSelectBatch: (id: string | null) => void
  onOpenRecipe: (recipeId: string) => void
  createSignal: DietCreateSignal
  rpcClient: DietRpcClient
  onReload: () => Promise<void>
  onAskAbout?: (quote: ChatQuote) => void
  containerRef: RefObject<HTMLDivElement | null>
  isActive?: boolean
}

export function BatchesView({
  batches,
  recipes,
  inventory,
  batchPortionUsage,
  loading,
  selectedBatchId,
  onSelectBatch,
  onOpenRecipe,
  createSignal,
  rpcClient,
  onReload,
  onAskAbout,
  containerRef,
  isActive = true
}: BatchesViewProps): JSX.Element {
  const [statusFilter, setStatusFilter] = useState<BatchFilter>('all')
  const [reqFilter, setReqFilter] = useState<RequirementFilter>('all')
  const [newBatchOpen, setNewBatchOpen] = useState(false)
  const [addRecipeOpen, setAddRecipeOpen] = useState(false)
  const [restockTarget, setRestockTarget] = useState<BatchRequirement | null>(null)
  const [confirmKind, setConfirmKind] = useState<'complete' | 'cancel' | 'delete' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [portionDrafts, setPortionDrafts] = useState<Record<string, string>>({})
  const [multiplierDrafts, setMultiplierDrafts] = useState<Record<string, string>>({})
  const [duplicating, setDuplicating] = useState(false)
  const [pendingOps, setPendingOps] = useState<Record<string, number>>({})

  const mountedRef = useRef(true)
  const lastCreateSeqRef = useRef(createSignal.seq)
  const batchQueueRef = useRef(new Map<string, Promise<void>>())

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!isActive) {
      setConfirmKind(null)
    }
  }, [isActive])

  useEffect(() => {
    if (createSignal.tab === 'batches' && createSignal.seq > lastCreateSeqRef.current) {
      lastCreateSeqRef.current = createSignal.seq
      setActionError(null)
      setNewBatchOpen(true)
    }
  }, [createSignal])

  const recipeMap = useMemo(() => {
    const map = new Map<string, Recipe>()
    for (const r of recipes) map.set(r.id, r)
    return map
  }, [recipes])

  const filteredBatches = useMemo(() => {
    if (statusFilter === 'all') return batches
    return batches.filter((entry) => entry.batch.status === statusFilter)
  }, [batches, statusFilter])

  const groupedBatches = useMemo(() => {
    if (statusFilter !== 'all') {
      const meta = STATUS_META[statusFilter]
      return [{ status: statusFilter, label: meta.label, items: filteredBatches }]
    }
    return STATUS_GROUPS.map((group) => ({
      ...group,
      items: filteredBatches.filter((entry) => entry.batch.status === group.status)
    })).filter((group) => group.items.length > 0)
  }, [filteredBatches, statusFilter])

  const activeEntry = useMemo(() => {
    if (selectedBatchId) {
      return batches.find((entry) => entry.batch.id === selectedBatchId) ?? null
    }
    return filteredBatches[0] ?? null
  }, [selectedBatchId, batches, filteredBatches])

  const activeBatch = activeEntry?.batch ?? null

  useEffect(() => {
    setEditingTitle(false)
    setTitleDraft(activeBatch?.title ?? '')
    setConfirmKind(null)
    setRestockTarget(null)
    setAddRecipeOpen(false)
    setActionError(null)
    setReqFilter('all')
    setPortionDrafts({})
    setMultiplierDrafts({})
  }, [activeBatch?.id])

  const enqueueBatchMutation = useCallback(
    (
      batchId: string,
      opKey: string,
      task: () => Promise<void>,
      opts?: { rethrow?: boolean }
    ): Promise<void> => {
      const prev = batchQueueRef.current.get(batchId) ?? Promise.resolve()
      setPendingOps((current) => ({ ...current, [opKey]: (current[opKey] ?? 0) + 1 }))

      let capturedError: unknown
      let hasError = false

      const next = prev
        .catch(() => {})
        .then(async () => {
          try {
            await task()
          } catch (err) {
            capturedError = err
            hasError = true
            if (!opts?.rethrow && mountedRef.current) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          } finally {
            if (mountedRef.current) {
              setPendingOps((current) => {
                const count = (current[opKey] ?? 1) - 1
                if (count <= 0) {
                  const copy = { ...current }
                  delete copy[opKey]
                  return copy
                }
                return { ...current, [opKey]: count }
              })
            }
          }
        })

      batchQueueRef.current.set(batchId, next)
      return next.then(() => {
        if (hasError && opts?.rethrow) {
          throw capturedError
        }
      })
    },
    []
  )

  const handleUpdateBatch = useCallback(
    async (batchId: string, patch: UpdateBatchInput, opKey = batchId): Promise<void> => {
      setActionError(null)
      await enqueueBatchMutation(batchId, opKey, async () => {
        await rpcClient.updateBatch(batchId, patch)
        await onReload()
      })
    },
    [enqueueBatchMutation, rpcClient, onReload]
  )

  const handleCreateBatch = async (
    title: string,
    dishes: BatchDishInput[],
    notes?: string
  ): Promise<void> => {
    const created = await rpcClient.createBatch({
      title,
      ...(dishes.length > 0 ? { dishes } : {}),
      ...(notes ? { notes } : {})
    })
    onSelectBatch(created.batch.id)
    await onReload()
  }

  const handleAddRecipe = async (
    recipeId: string,
    portions: number,
    multiplier: number
  ): Promise<void> => {
    if (!activeBatch) return
    const batchId = activeBatch.id
    await enqueueBatchMutation(
      batchId,
      `${batchId}:add-recipe`,
      async () => {
        await rpcClient.updateBatch(batchId, {
          addDishes: [
            {
              recipeId,
              portions,
              ...(Math.abs(multiplier - 1) > EPSILON ? { multiplier } : {})
            }
          ]
        })
        await onReload()
      },
      { rethrow: true }
    )
  }

  const handleRestockSubmit = async (input: RestockInventoryItemInput): Promise<void> => {
    await rpcClient.restockInventoryItem(input)
    await onReload()
  }

  const handleSaveTitle = async (): Promise<void> => {
    if (!activeBatch) return
    const trimmed = titleDraft.trim()
    if (!trimmed) {
      setActionError('Batch title cannot be empty.')
      return
    }
    setEditingTitle(false)
    if (trimmed === activeBatch.title) return
    await handleUpdateBatch(activeBatch.id, { title: trimmed }, `${activeBatch.id}:title`)
  }

  const handleDuplicate = async (): Promise<void> => {
    if (!activeBatch || duplicating) return
    setDuplicating(true)
    setActionError(null)
    try {
      const created = await rpcClient.duplicateBatch(activeBatch.id)
      onSelectBatch(created.batch.id)
      await onReload()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setDuplicating(false)
    }
  }

  const handleConfirmResult = async (confirmed: boolean): Promise<void> => {
    const kind = confirmKind
    if (!confirmed) {
      if (isWorkspaceInert(containerRef.current)) return
      setConfirmKind(null)
      return
    }
    setConfirmKind(null)
    if (!activeBatch || !kind) return
    const batchId = activeBatch.id
    const shouldClearSelection = selectedBatchId === batchId
    setActionError(null)
    await enqueueBatchMutation(batchId, `${batchId}:${kind}`, async () => {
      if (kind === 'complete') {
        await rpcClient.completeBatch(batchId)
        await onReload()
      } else if (kind === 'cancel') {
        await rpcClient.cancelBatch(batchId)
        await onReload()
      } else if (kind === 'delete') {
        await rpcClient.deleteBatch(batchId)
        if (shouldClearSelection) {
          onSelectBatch(null)
        }
        await onReload()
      }
    })
  }

  const handleAskPi = (entry: BatchWithRequirements | null): void => {
    if (!entry) {
      onAskAbout?.({
        text: 'Help me plan a new meal-prep batch using recipes from my cookbook and current inventory.',
        source: 'extension',
        meta: {
          label: 'Diet Batches',
          context:
            'Workspace: piframe-diet (Batches tab). Use diet_list_batches, diet_list_recipes, diet_list_inventory, and diet_create_batch to plan batches.'
        }
      })
      return
    }
    onAskAbout?.({
      text: `Let's review the batch "${entry.batch.title}" (${STATUS_META[entry.batch.status].label}).`,
      source: 'extension',
      meta: {
        label: entry.batch.title,
        context: `Workspace: piframe-diet (Batches tab). Batch ID: ${entry.batch.id}. Status: ${entry.batch.status}. Use diet_get_batch, diet_update_batch, diet_restock_inventory_item, diet_complete_batch, and diet_list_inventory to inspect or manage this batch.`
      }
    })
  }

  const reqs = activeEntry?.requirements?.requirements ?? []
  const reqCounts = useMemo(() => {
    let toBuy = 0
    let available = 0
    let unitMismatch = 0
    for (const r of reqs) {
      if (r.status === 'available') available++
      else if (r.status === 'unit_mismatch') unitMismatch++
      else toBuy++
    }
    return { all: reqs.length, toBuy, available, unitMismatch }
  }, [reqs])

  const visibleRequirements = useMemo(() => {
    if (reqFilter === 'all') return reqs
    if (reqFilter === 'available') return reqs.filter((r) => r.status === 'available')
    if (reqFilter === 'unit_mismatch') return reqs.filter((r) => r.status === 'unit_mismatch')
    return reqs.filter((r) => r.status === 'missing' || r.status === 'partial')
  }, [reqs, reqFilter])

  const summaryPortions =
    activeBatch?.status === 'done' && activeBatch.completedSnapshot
      ? activeBatch.completedSnapshot.totalPortions
      : activeEntry?.requirements
        ? activeEntry.requirements.totalPortions
        : activeBatch
          ? roundQuantity(activeBatch.dishes.reduce((sum, d) => sum + d.portions, 0))
          : 0

  const summaryMacros =
    activeBatch?.status === 'done' && activeBatch.completedSnapshot
      ? activeBatch.completedSnapshot.totalMacros
      : activeEntry?.requirements
        ? activeEntry.requirements.totalMacros
        : ZERO_MACROS

  const shortfallBanner =
    activeEntry && activeBatch?.status === 'in_progress'
      ? buildShortfallMessage(activeEntry)
      : null

  const getBatchRowMeta = (entry: BatchWithRequirements): { portions: number; dateLabel: string } => {
    if (entry.batch.status === 'done') {
      return {
        portions:
          entry.batch.completedSnapshot?.totalPortions ??
          roundQuantity(entry.batch.dishes.reduce((sum, d) => sum + d.portions, 0)),
        dateLabel: `Prepared ${formatDate(entry.batch.preparedAt)}`
      }
    }
    if (entry.batch.status === 'cancelled') {
      return {
        portions: roundQuantity(entry.batch.dishes.reduce((sum, d) => sum + d.portions, 0)),
        dateLabel: `Cancelled ${formatDate(entry.batch.cancelledAt ?? entry.batch.updatedAt)}`
      }
    }
    return {
      portions:
        entry.requirements?.totalPortions ??
        roundQuantity(entry.batch.dishes.reduce((sum, d) => sum + d.portions, 0)),
      dateLabel: `Updated ${formatDate(entry.batch.updatedAt)}`
    }
  }

  if (loading && batches.length === 0) {
    return (
      <div className="diet-empty">
        <LoadingState label="Loading batches…" />
      </div>
    )
  }

  if (batches.length === 0) {
    return (
      <div className="diet-empty">
        <StateCard
          centered
          icon="clipboard"
          title="No cooking batches yet"
          description="Plan a batch from your cookbook to calculate exact grocery requirements, swap alternatives, and deduct stock when cooked."
          actions={
            <>
              <Button variant="primary" icon="plus" onClick={() => setNewBatchOpen(true)}>
                New Batch
              </Button>
              <Button variant="secondary" icon="sparkles" onClick={() => handleAskPi(null)}>
                Ask Pi
              </Button>
            </>
          }
        />
        <NewBatchDialog
          open={isActive && newBatchOpen}
          recipes={recipes}
          containerRef={containerRef}
          onClose={() => setNewBatchOpen(false)}
          onCreate={handleCreateBatch}
        />
      </div>
    )
  }

  const commitPortionInput = (dishId: string, currentPortions: number): void => {
    if (!activeBatch) return
    const raw = portionDrafts[dishId]
    if (raw === undefined) return
    setPortionDrafts((prev) => {
      const next = { ...prev }
      delete next[dishId]
      return next
    })
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return
    const rounded = roundQuantity(parsed)
    if (Math.abs(rounded - currentPortions) <= EPSILON) return
    void handleUpdateBatch(
      activeBatch.id,
      { updateDishes: [{ dishId, portions: rounded }] },
      `${activeBatch.id}:${dishId}`
    )
  }

  const commitMultiplierInput = (dishId: string, currentMultiplier: number): void => {
    if (!activeBatch) return
    const raw = multiplierDrafts[dishId]
    if (raw === undefined) return
    setMultiplierDrafts((prev) => {
      const next = { ...prev }
      delete next[dishId]
      return next
    })
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return
    const rounded = roundQuantity(parsed)
    if (rounded < 0.001 || Math.abs(rounded - currentMultiplier) <= EPSILON) return
    void handleUpdateBatch(
      activeBatch.id,
      { updateDishes: [{ dishId, multiplier: rounded }] },
      `${activeBatch.id}:${dishId}`
    )
  }

  return (
    <div className="diet-split diet-batches">
      <aside className="diet-split-sidebar" aria-label="Batch list">
        <div className="diet-sidebar-controls">
          <div
            className="diet-batch-status-filters"
            role="group"
            aria-label="Filter batches by status"
          >
            {(
              [
                { value: 'all', label: 'All' },
                { value: 'in_progress', label: 'In Progress' },
                { value: 'done', label: 'Done' },
                { value: 'cancelled', label: 'Cancelled' }
              ] as const
            ).map((opt) => {
              const selected = statusFilter === opt.value
              return (
                <Button
                  key={opt.value}
                  size="sm"
                  variant={selected ? 'primary' : 'secondary'}
                  aria-pressed={selected}
                  onClick={() => setStatusFilter(opt.value)}
                >
                  {opt.label}
                </Button>
              )
            })}
          </div>
        </div>

        <div className="diet-list">
          {groupedBatches.length === 0 ? (
            <div className="diet-list-empty">
              <span className="diet-muted">No matching batches.</span>
            </div>
          ) : (
            groupedBatches.map((group) => (
              <div key={group.status} className="diet-batch-group">
                <div className="diet-batch-group-label">{group.label}</div>
                {group.items.map((entry) => {
                  const isSelected = activeBatch?.id === entry.batch.id
                  const meta = STATUS_META[entry.batch.status]
                  const info = getBatchRowMeta(entry)
                  return (
                    <button
                      key={entry.batch.id}
                      type="button"
                      className={`diet-list-row${isSelected ? ' is-active' : ''}`}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => onSelectBatch(entry.batch.id)}
                    >
                      <div className="diet-recipe-row-top">
                        <span className="diet-recipe-row-title">{entry.batch.title}</span>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </div>
                      <span className="diet-recipe-row-meta">
                        {entry.batch.dishes.length} dish
                        {entry.batch.dishes.length === 1 ? '' : 'es'} · {info.portions} portion
                        {info.portions === 1 ? '' : 's'}
                      </span>
                      <span className="diet-recipe-row-sub">{info.dateLabel}</span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </aside>

      <section className="diet-split-detail">
        {actionError && (
          <div className="diet-banner-wrap">
            <Banner tone="err" onDismiss={() => setActionError(null)}>
              {actionError}
            </Banner>
          </div>
        )}

        {!activeEntry || !activeBatch ? (
          <div className="diet-empty">
            <StateCard
              centered
              icon="clipboard"
              title="Select a batch"
              description="Choose a cooking batch from the list to review dishes, requirements, and deductions."
            />
          </div>
        ) : (
          <>
            <div className="diet-detail-header diet-recipe-read-header">
              <div className="diet-recipe-title-block">
                {activeBatch.status === 'in_progress' && editingTitle ? (
                  <form
                    className="diet-batch-title-edit"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleSaveTitle()
                    }}
                  >
                    <Input
                      aria-label="Batch title"
                      value={titleDraft}
                      autoFocus
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          if (isWorkspaceInert(containerRef.current)) return
                          e.stopPropagation()
                          setTitleDraft(activeBatch.title)
                          setEditingTitle(false)
                        }
                      }}
                    />
                    <Button type="submit" size="sm" variant="primary">
                      Save
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setTitleDraft(activeBatch.title)
                        setEditingTitle(false)
                      }}
                    >
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <div className="diet-batch-heading-row">
                    <h2 className="diet-recipe-heading">{activeBatch.title}</h2>
                    {activeBatch.status === 'in_progress' && (
                      <IconButton
                        icon="edit"
                        size="sm"
                        aria-label="Edit batch title"
                        tooltip="Edit title"
                        onClick={() => {
                          setTitleDraft(activeBatch.title)
                          setEditingTitle(true)
                        }}
                      />
                    )}
                    <Badge tone={STATUS_META[activeBatch.status].tone}>
                      {STATUS_META[activeBatch.status].label}
                    </Badge>
                  </div>
                )}

                <div className="diet-recipe-meta-line">
                  {activeBatch.status === 'done' && (
                    <span className="diet-batch-locked-label">
                      <Icon name="lock" size={12} />
                      <span>
                        Prepared on {formatDate(activeBatch.preparedAt)} · Locked
                      </span>
                    </span>
                  )}
                  {activeBatch.status === 'cancelled' && (
                    <span className="diet-muted">
                      Cancelled on {formatDate(activeBatch.cancelledAt ?? activeBatch.updatedAt)} ·
                      Read-only
                    </span>
                  )}
                  {activeBatch.status === 'in_progress' && (
                    <span className="diet-muted">
                      Updated {formatDate(activeBatch.updatedAt)}
                    </span>
                  )}
                  {activeBatch.notes && <span className="diet-muted">· {activeBatch.notes}</span>}
                </div>
              </div>

              <div className="diet-recipe-header-actions">
                <Button
                  variant="secondary"
                  icon="sparkles"
                  onClick={() => handleAskPi(activeEntry)}
                >
                  Ask Pi
                </Button>

                {activeBatch.status === 'in_progress' && (
                  <>
                    <Button
                      variant="primary"
                      icon="check"
                      disabled={!activeEntry.requirements?.canComplete}
                      onClick={() => setConfirmKind('complete')}
                    >
                      Mark Done
                    </Button>
                    <Button
                      variant="secondary"
                      icon="close"
                      onClick={() => setConfirmKind('cancel')}
                    >
                      Cancel Batch
                    </Button>
                    <Button
                      variant="secondary"
                      icon="trash"
                      onClick={() => setConfirmKind('delete')}
                    >
                      Delete
                    </Button>
                  </>
                )}

                {activeBatch.status === 'done' && (
                  <Button
                    variant="secondary"
                    icon="copy"
                    disabled={duplicating}
                    onClick={() => void handleDuplicate()}
                  >
                    Duplicate as New Batch
                  </Button>
                )}

                {activeBatch.status === 'cancelled' && (
                  <>
                    <Button
                      variant="secondary"
                      icon="copy"
                      disabled={duplicating}
                      onClick={() => void handleDuplicate()}
                    >
                      Duplicate as New Batch
                    </Button>
                    <Button
                      variant="secondary"
                      icon="trash"
                      onClick={() => setConfirmKind('delete')}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="diet-detail-body">
              {shortfallBanner && (
                <Banner tone={shortfallBanner.tone}>{shortfallBanner.text}</Banner>
              )}

              <section className="diet-section">
                <div className="diet-section-head">
                  <h3 className="diet-section-title">Batch Macros</h3>
                  <Badge tone="neutral">
                    {summaryPortions} portion{summaryPortions === 1 ? '' : 's'}
                  </Badge>
                </div>
                <div className="diet-macro-strip">
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Protein</span>
                    <span className="diet-macro-cell-value">
                      {roundMacro(summaryMacros.protein)}g
                    </span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Carbs</span>
                    <span className="diet-macro-cell-value">
                      {roundMacro(summaryMacros.carbs)}g
                    </span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Fat</span>
                    <span className="diet-macro-cell-value">{roundMacro(summaryMacros.fat)}g</span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Energy</span>
                    <span className="diet-macro-cell-value">
                      {computeKcal(summaryMacros)} kcal
                    </span>
                  </div>
                </div>
              </section>

              <section className="diet-section">
                <div className="diet-section-head">
                  <h3 className="diet-section-title">Dishes</h3>
                  {activeBatch.status === 'in_progress' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="plus"
                      onClick={() => setAddRecipeOpen(true)}
                    >
                      Add Recipe
                    </Button>
                  )}
                </div>

                {activeBatch.status === 'done' && activeBatch.completedSnapshot ? (
                  <div className="diet-dish-list">
                    {activeBatch.completedSnapshot.dishes.map((snap) => {
                      const liveExists = recipeMap.has(snap.recipeId)
                      const snapMultiplier = roundQuantity(snap.multiplier ?? 1)
                      const hasMultiplier = Math.abs(snapMultiplier - 1) > EPSILON
                      const usage =
                        batchPortionUsage?.[batchDishUsageKey(activeBatch.id, snap.dishId)]
                      const remainingLabel = usage
                        ? `${roundQuantity(usage.remainingForConsumption)} / ${roundQuantity(usage.totalPortions)} left${usage.plannedPortions > EPSILON ? ` · ${roundQuantity(usage.plannedPortions)} planned` : ''}`
                        : null
                      return (
                        <div key={snap.dishId} className="diet-dish-card">
                          <div className="diet-dish-head">
                            <div className="diet-dish-title-block">
                              <div className="diet-dish-title-row">
                                {liveExists ? (
                                  <button
                                    type="button"
                                    className="diet-dish-link"
                                    onClick={() => onOpenRecipe(snap.recipeId)}
                                  >
                                    {snap.recipeTitle}
                                  </button>
                                ) : (
                                  <span className="diet-dish-title-static">{snap.recipeTitle}</span>
                                )}
                                {hasMultiplier && (
                                  <Badge tone="neutral">×{snapMultiplier}</Badge>
                                )}
                              </div>
                              <span className="diet-muted diet-dish-macros">
                                {formatMacroLine(snap.totalMacros)}
                              </span>
                            </div>
                            <div className="diet-dish-badges">
                              <Badge tone="neutral">
                                {snap.portions} portion{snap.portions === 1 ? '' : 's'}
                              </Badge>
                              {remainingLabel && (
                                <Badge
                                  tone={usage!.remainingForConsumption > EPSILON ? 'ok' : 'neutral'}
                                >
                                  {remainingLabel}
                                </Badge>
                              )}
                            </div>
                          </div>

                          {snap.resolvedIngredients.length > 0 && (
                            <div className="diet-dish-resolved-list">
                              {snap.resolvedIngredients.map((ing) => (
                                <div key={ing.ingredientId} className="diet-dish-resolved-row">
                                  <span>
                                    {ing.label}
                                    {ing.brand ? ` (${ing.brand})` : ''}
                                  </span>
                                  <span className="diet-tabular diet-muted">
                                    {roundQuantity(ing.totalQuantity)} {ing.unit}
                                    {ing.choice === 'alternative' ? ' · Alt' : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : activeBatch.dishes.length === 0 ? (
                  <p className="diet-muted diet-recipe-empty-copy">
                    No dishes added yet.
                  </p>
                ) : (
                  <div className="diet-dish-list">
                    {activeBatch.dishes.map((dish) => {
                      const recipe = recipeMap.get(dish.recipeId)
                      const dishTotal = activeEntry.requirements?.dishTotals.find(
                        (t) => t.dishId === dish.dishId
                      )
                      const title = recipe?.title ?? `Deleted recipe (${dish.recipeId})`
                      const altIngredients =
                        recipe?.ingredients.filter((ing) => ing.alternative !== undefined) ?? []
                      const isEditable = activeBatch.status === 'in_progress'
                      const isPending = Boolean(pendingOps[`${activeBatch.id}:${dish.dishId}`])
                      const displayPortion =
                        portionDrafts[dish.dishId] ?? String(dish.portions)
                      const currentMultiplier = roundQuantity(dish.multiplier ?? 1)
                      const hasMultiplier = Math.abs(currentMultiplier - 1) > EPSILON
                      const displayMultiplier =
                        multiplierDrafts[dish.dishId] ?? String(currentMultiplier)
                      const effectivePortions = dish.portions * currentMultiplier

                      return (
                        <div key={dish.dishId} className="diet-dish-card">
                          <div className="diet-dish-head">
                            <div className="diet-dish-title-block">
                              <div className="diet-dish-title-row">
                                {recipe ? (
                                  <button
                                    type="button"
                                    className="diet-dish-link"
                                    onClick={() => onOpenRecipe(recipe.id)}
                                  >
                                    {title}
                                  </button>
                                ) : (
                                  <span className="diet-dish-title-static">{title}</span>
                                )}
                                {hasMultiplier && (
                                  <Badge tone="neutral">×{currentMultiplier}</Badge>
                                )}
                              </div>
                              {dishTotal && (
                                <span className="diet-muted diet-dish-macros">
                                  {formatMacroLine(dishTotal.totalMacros)}
                                </span>
                              )}
                            </div>

                            <div className="diet-dish-controls">
                              {isEditable ? (
                                <>
                                  <div className="diet-portion-stepper">
                                    <IconButton
                                      icon="minus"
                                      size="sm"
                                      variant="secondary"
                                      disabled={dish.portions <= 1}
                                      aria-label={`Decrease portions for ${title}`}
                                      onClick={() =>
                                        void handleUpdateBatch(
                                          activeBatch.id,
                                          {
                                            updateDishes: [
                                              {
                                                dishId: dish.dishId,
                                                portions: roundQuantity(dish.portions - 1)
                                              }
                                            ]
                                          },
                                          `${activeBatch.id}:${dish.dishId}`
                                        )
                                      }
                                    />
                                    <Input
                                      type="number"
                                      min="0.01"
                                      step="any"
                                      controlSize="sm"
                                      className="diet-portion-input"
                                      aria-label={`Portions for ${title}`}
                                      value={displayPortion}
                                      onChange={(e) =>
                                        setPortionDrafts((prev) => ({
                                          ...prev,
                                          [dish.dishId]: e.target.value
                                        }))
                                      }
                                      onBlur={() => commitPortionInput(dish.dishId, dish.portions)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.currentTarget.blur()
                                        }
                                      }}
                                    />
                                    <IconButton
                                      icon="plus"
                                      size="sm"
                                      variant="secondary"
                                      aria-label={`Increase portions for ${title}`}
                                      onClick={() =>
                                        void handleUpdateBatch(
                                          activeBatch.id,
                                          {
                                            updateDishes: [
                                              {
                                                dishId: dish.dishId,
                                                portions: roundQuantity(dish.portions + 1)
                                              }
                                            ]
                                          },
                                          `${activeBatch.id}:${dish.dishId}`
                                        )
                                      }
                                    />
                                  </div>
                                  <div className="diet-multiplier-control">
                                    <span className="diet-multiplier-prefix" aria-hidden="true">
                                      ×
                                    </span>
                                    <Input
                                      type="number"
                                      min="0.001"
                                      step="0.1"
                                      controlSize="sm"
                                      className="diet-multiplier-input"
                                      aria-label={`Multiplier for ${title}`}
                                      value={displayMultiplier}
                                      onChange={(e) =>
                                        setMultiplierDrafts((prev) => ({
                                          ...prev,
                                          [dish.dishId]: e.target.value
                                        }))
                                      }
                                      onBlur={() =>
                                        commitMultiplierInput(dish.dishId, currentMultiplier)
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.currentTarget.blur()
                                        }
                                      }}
                                    />
                                  </div>
                                  <IconButton
                                    icon="trash"
                                    variant="danger"
                                    size="sm"
                                    disabled={isPending}
                                    aria-label={`Remove ${title}`}
                                    tooltip="Remove dish"
                                    onClick={() =>
                                      void handleUpdateBatch(
                                        activeBatch.id,
                                        { removeDishIds: [dish.dishId] },
                                        `${activeBatch.id}:${dish.dishId}`
                                      )
                                    }
                                  />
                                </>
                              ) : (
                                <Badge tone="neutral">
                                  {dish.portions} portion{dish.portions === 1 ? '' : 's'}
                                </Badge>
                              )}
                            </div>
                          </div>

                          {altIngredients.length > 0 && (
                            <div className="diet-dish-alts">
                              {altIngredients.map((ing) => {
                                const alt = ing.alternative!
                                const choice =
                                  dish.ingredientChoices[ing.id] === 'alternative'
                                    ? 'alternative'
                                    : 'primary'
                                const primaryTotal = roundQuantity(
                                  ing.primary.quantity * effectivePortions
                                )
                                const altTotal = roundQuantity(alt.quantity * effectivePortions)
                                const primaryCovered = isSpecCovered(
                                  ing.primary,
                                  effectivePortions,
                                  inventory
                                )
                                const altCovered = isSpecCovered(alt, effectivePortions, inventory)

                                return (
                                  <div key={ing.id} className="diet-alt-toggle-row">
                                    <span className="diet-alt-toggle-label">Ingredient choice:</span>
                                    <div className="diet-alt-toggle-buttons">
                                      <Button
                                        size="sm"
                                        variant={choice === 'primary' ? 'primary' : 'secondary'}
                                        disabled={!isEditable}
                                        aria-pressed={choice === 'primary'}
                                        onClick={() => {
                                          if (choice === 'primary' || !isEditable) return
                                          void handleUpdateBatch(
                                            activeBatch.id,
                                            {
                                              updateDishes: [
                                                {
                                                  dishId: dish.dishId,
                                                  ingredientChoices: { [ing.id]: 'primary' }
                                                }
                                              ]
                                            },
                                            `${activeBatch.id}:${dish.dishId}`
                                          )
                                        }}
                                      >
                                        Primary: {ing.primary.label} ({primaryTotal}{' '}
                                        {ing.primary.unit})
                                      </Button>
                                      <Badge tone={primaryCovered ? 'ok' : 'err'}>
                                        {primaryCovered ? 'In stock' : 'Short'}
                                      </Badge>
                                      <Button
                                        size="sm"
                                        variant={
                                          choice === 'alternative' ? 'primary' : 'secondary'
                                        }
                                        disabled={!isEditable}
                                        aria-pressed={choice === 'alternative'}
                                        onClick={() => {
                                          if (choice === 'alternative' || !isEditable) return
                                          void handleUpdateBatch(
                                            activeBatch.id,
                                            {
                                              updateDishes: [
                                                {
                                                  dishId: dish.dishId,
                                                  ingredientChoices: { [ing.id]: 'alternative' }
                                                }
                                              ]
                                            },
                                            `${activeBatch.id}:${dish.dishId}`
                                          )
                                        }}
                                      >
                                        Alternative: {alt.label} ({altTotal} {alt.unit})
                                      </Button>
                                      <Badge tone={altCovered ? 'ok' : 'err'}>
                                        {altCovered ? 'In stock' : 'Short'}
                                      </Badge>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {activeBatch.status === 'in_progress' && (
                <section className="diet-section">
                  <div className="diet-section-head">
                    <h3 className="diet-section-title">Requirements &amp; Grocery List</h3>
                  </div>

                  <Tabs
                    value={reqFilter}
                    onChange={setReqFilter}
                    ariaLabel="Filter requirements"
                    items={[
                      { id: 'all', label: 'All', count: reqCounts.all },
                      { id: 'to_buy', label: 'To Buy', count: reqCounts.toBuy },
                      { id: 'available', label: 'Available', count: reqCounts.available },
                      {
                        id: 'unit_mismatch',
                        label: 'Unit Mismatch',
                        count: reqCounts.unitMismatch
                      }
                    ]}
                  />

                  {visibleRequirements.length === 0 ? (
                    <p className="diet-muted diet-recipe-empty-copy">
                      No ingredients match this filter.
                    </p>
                  ) : (
                    <div className="diet-recipe-table-wrap">
                      <table className="diet-table diet-req-table">
                        <thead>
                          <tr>
                            <th>Ingredient</th>
                            <th>Required</th>
                            <th>In Stock</th>
                            <th>To Buy</th>
                            <th>Status</th>
                            <th className="diet-table-col-actions">Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleRequirements.map((req) => {
                            const statusMeta = REQ_STATUS_META[req.status]
                            const sourceSummary = req.sources
                              .map(
                                (s) =>
                                  `${s.recipeTitle} (${s.portions}p) · ${roundQuantity(s.quantity)} ${s.unit}`
                              )
                              .join(', ')
                            const mismatchSummary =
                              req.status === 'unit_mismatch'
                                ? req.incompatibleItems
                                    .map(
                                      (item) =>
                                        `${item.brand ? `${item.brand} ` : ''}${roundQuantity(item.quantity)} ${item.unit}`
                                    )
                                    .join(', ')
                                : null
                            return (
                              <tr key={req.key}>
                                <td>
                                  <div className="diet-item-cell">
                                    <span className="diet-item-label">{req.label}</span>
                                    <span className="diet-item-notes">{sourceSummary}</span>
                                    {mismatchSummary && (
                                      <span className="diet-mismatch-note">
                                        In stock as {mismatchSummary} — incompatible with{' '}
                                        {req.requiredUnit}. Update Inventory or restock in a
                                        compatible unit.
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="diet-tabular">
                                  {roundQuantity(req.requiredQuantity)} {req.requiredUnit}
                                </td>
                                <td className="diet-tabular">
                                  {roundQuantity(req.availableQuantity)} {req.availableUnit}
                                </td>
                                <td className="diet-tabular">
                                  {req.missingBase > EPSILON
                                    ? `${roundQuantity(req.missingQuantity)} ${req.missingUnit}`
                                    : '—'}
                                </td>
                                <td>
                                  <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                                </td>
                                <td className="diet-table-col-actions">
                                  {(req.status === 'missing' || req.status === 'partial') && (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      aria-label={`Restock ${req.label}`}
                                      onClick={() => setRestockTarget(req)}
                                    >
                                      Restock
                                    </Button>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}

              {activeBatch.status === 'done' && activeBatch.completedSnapshot && (
                <section className="diet-section">
                  <div className="diet-section-head">
                    <h3 className="diet-section-title">Consumed Inventory</h3>
                    <Badge tone="ok">Frozen snapshot</Badge>
                  </div>
                  <div className="diet-recipe-table-wrap">
                    <table className="diet-table">
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th>Brand</th>
                          <th>Deducted</th>
                          <th>Remaining at Completion</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeBatch.completedSnapshot.deductions.map((d) => (
                          <tr key={`${d.inventoryItemId}-${d.unit}`}>
                            <td className="diet-item-label">{d.label}</td>
                            <td className="diet-muted">{d.brand || '—'}</td>
                            <td className="diet-tabular">
                              {roundQuantity(d.deductedQuantity)} {d.unit}
                            </td>
                            <td className="diet-tabular">
                              {roundQuantity(d.remainingQuantity)} {d.unit}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {activeBatch.status === 'cancelled' && (
                <Banner tone="info">
                  This batch was cancelled. No inventory items were deducted.
                </Banner>
              )}
            </div>
          </>
        )}
      </section>

      <NewBatchDialog
        open={isActive && newBatchOpen}
        recipes={recipes}
        containerRef={containerRef}
        onClose={() => setNewBatchOpen(false)}
        onCreate={handleCreateBatch}
      />

      <AddRecipeDialog
        open={isActive && addRecipeOpen}
        recipes={recipes}
        containerRef={containerRef}
        onClose={() => setAddRecipeOpen(false)}
        onAdd={handleAddRecipe}
      />

      <BatchRestockDialog
        open={isActive && Boolean(restockTarget)}
        requirement={restockTarget}
        inventory={inventory}
        containerRef={containerRef}
        onClose={() => setRestockTarget(null)}
        onSubmit={handleRestockSubmit}
      />

      {isActive && confirmKind === 'complete' && activeEntry && (
        <ConfirmDialog
          request={{
            title: `Complete "${activeEntry.batch.title}"?`,
            detail: buildDeductionSummary(activeEntry),
            confirmLabel: 'Mark Done',
            cancelLabel: 'Cancel'
          }}
          onResult={(confirmed) => void handleConfirmResult(confirmed)}
        />
      )}

      {isActive && confirmKind === 'cancel' && activeBatch && (
        <ConfirmDialog
          request={{
            title: 'Cancel batch?',
            detail: `Cancel "${activeBatch.title}"? No inventory items will be deducted.`,
            confirmLabel: 'Cancel Batch',
            cancelLabel: 'Keep Batch',
            danger: true
          }}
          onResult={(confirmed) => void handleConfirmResult(confirmed)}
        />
      )}

      {isActive && confirmKind === 'delete' && activeBatch && (
        <ConfirmDialog
          request={{
            title: 'Delete batch?',
            detail: `Permanently delete "${activeBatch.title}"?`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => void handleConfirmResult(confirmed)}
        />
      )}
    </div>
  )
}
