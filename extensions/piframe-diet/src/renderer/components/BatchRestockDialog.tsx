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
  Dialog,
  Field,
  Input,
  SegmentedControl,
  Select,
  Textarea
} from '@piframe/ui/react'
import type {
  BatchRequirement,
  InventoryItem,
  RestockInventoryItemInput
} from '../../shared/types'
import {
  areUnitsCompatible,
  computeKcal,
  defaultMacroBasis,
  normalizeBrand,
  normalizeLabel,
  normalizeUnit,
  roundMacro,
  roundQuantity
} from '../../shared/units'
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

type RestockMode = 'existing' | 'new'

interface FieldErrors {
  existingItemId?: string
  label?: string
  quantity?: string
  unit?: string
  basisAmount?: string
  basisUnit?: string
  protein?: string
  carbs?: string
  fat?: string
}

function parseNonNegative(raw: string): number | null {
  if (raw.trim() === '') return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0) return null
  return num
}

function parsePositive(raw: string): number | null {
  if (raw.trim() === '') return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0) return null
  return num
}

function formatItemSummary(item: InventoryItem): string {
  const brandPart = item.brand ? ` (${item.brand})` : ''
  return `${item.label}${brandPart} — ${roundQuantity(item.quantity)} ${item.unit} in stock`
}

export interface BatchRestockDialogProps {
  open: boolean
  requirement: BatchRequirement | null
  inventory: InventoryItem[]
  containerRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onSubmit: (input: RestockInventoryItemInput) => Promise<void>
}

export function BatchRestockDialog({
  open,
  requirement,
  inventory,
  containerRef,
  onClose,
  onSubmit
}: BatchRestockDialogProps): JSX.Element | null {
  const titleId = useId()
  const unitListId = useId()
  const initializedKeyRef = useRef<string | null>(null)

  const compatibleItems = useMemo(() => {
    if (!requirement) return []
    const targetUnit = requirement.missingUnit || requirement.requiredUnit
    const normLabel = normalizeLabel(requirement.label)
    const prefSet = new Set(requirement.preferredBrands.map((b) => normalizeBrand(b)))

    return inventory
      .filter(
        (item) =>
          normalizeLabel(item.label) === normLabel &&
          areUnitsCompatible(item.unit, targetUnit)
      )
      .sort((a, b) => {
        const aPref = prefSet.has(normalizeBrand(a.brand)) ? 0 : 1
        const bPref = prefSet.has(normalizeBrand(b.brand)) ? 0 : 1
        if (aPref !== bPref) return aPref - bPref
        const updatedCmp = b.updatedAt.localeCompare(a.updatedAt)
        if (updatedCmp !== 0) return updatedCmp
        return a.id.localeCompare(b.id)
      })
  }, [requirement, inventory])

  const [mode, setMode] = useState<RestockMode>('new')
  const [selectedItemId, setSelectedItemId] = useState('')
  const [label, setLabel] = useState('')
  const [brand, setBrand] = useState('')
  const [quantity, setQuantity] = useState('')
  const [unit, setUnit] = useState('g')
  const [basisAmount, setBasisAmount] = useState('100')
  const [basisUnit, setBasisUnit] = useState('g')
  const [basisCustomized, setBasisCustomized] = useState(false)
  const [protein, setProtein] = useState('0')
  const [carbs, setCarbs] = useState('0')
  const [fat, setFat] = useState('0')
  const [notes, setNotes] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || !requirement) {
      initializedKeyRef.current = null
      return
    }
    if (initializedKeyRef.current === requirement.key) return
    initializedKeyRef.current = requirement.key

    const targetUnit = requirement.missingUnit || requirement.requiredUnit
    const targetQty =
      requirement.missingQuantity > 0
        ? requirement.missingQuantity
        : requirement.requiredQuantity
    const initialBasis = defaultMacroBasis(targetUnit)

    if (compatibleItems.length > 0) {
      setMode('existing')
      setSelectedItemId(compatibleItems[0].id)
    } else {
      setMode('new')
      setSelectedItemId('')
    }

    setLabel(requirement.label)
    setBrand('')
    setQuantity(String(roundQuantity(targetQty)))
    setUnit(targetUnit)
    setBasisAmount(String(initialBasis.amount))
    setBasisUnit(initialBasis.unit)
    setBasisCustomized(false)
    setProtein('0')
    setCarbs('0')
    setFat('0')
    setNotes('')
    setErrors({})
    setSubmitError(null)
    setSaving(false)
  }, [open, requirement, compatibleItems])

  if (!open || !requirement) return null

  const effectiveMode: RestockMode = compatibleItems.length === 0 ? 'new' : mode
  const effectiveSelectedItemId = compatibleItems.some((item) => item.id === selectedItemId)
    ? selectedItemId
    : (compatibleItems[0]?.id ?? '')

  const selectedItem =
    effectiveMode === 'existing'
      ? compatibleItems.find((item) => item.id === effectiveSelectedItemId) ?? null
      : null

  const handleUnitChange = (nextUnit: string): void => {
    setUnit(nextUnit)
    if (!basisCustomized && nextUnit.trim().length > 0) {
      const derived = defaultMacroBasis(nextUnit)
      setBasisAmount(String(derived.amount))
      setBasisUnit(derived.unit)
    }
  }

  const handleGuardedClose = (): void => {
    if (saving) return
    if (isWorkspaceInert(containerRef.current)) return
    onClose()
  }

  const previewKcal = computeKcal({
    protein: parseNonNegative(protein) ?? 0,
    carbs: parseNonNegative(carbs) ?? 0,
    fat: parseNonNegative(fat) ?? 0
  })

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return

    const nextErrors: FieldErrors = {}
    const parsedQty = parsePositive(quantity)
    const trimmedUnit = unit.trim()

    if (parsedQty === null) nextErrors.quantity = 'Enter a quantity greater than 0.'
    if (!trimmedUnit) nextErrors.unit = 'Unit is required.'

    if (effectiveMode === 'existing') {
      if (!effectiveSelectedItemId) {
        nextErrors.existingItemId = 'Select an inventory item to top up.'
      }
      setErrors(nextErrors)
      setSubmitError(null)
      if (Object.keys(nextErrors).length > 0) return

      setSaving(true)
      try {
        await onSubmit({
          id: effectiveSelectedItemId,
          quantity: roundQuantity(parsedQty!),
          unit: normalizeUnit(trimmedUnit)
        })
        onClose()
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : String(err))
      } finally {
        setSaving(false)
      }
      return
    }

    const trimmedLabel = label.trim()
    const trimmedBrand = brand.trim()
    const trimmedBasisUnit = basisUnit.trim()
    const trimmedNotes = notes.trim()

    if (!trimmedLabel) nextErrors.label = 'Label is required.'
    const parsedBasisAmount = parsePositive(basisAmount)
    if (parsedBasisAmount === null) nextErrors.basisAmount = 'Basis amount must be > 0.'
    if (!trimmedBasisUnit) nextErrors.basisUnit = 'Basis unit is required.'
    const parsedProtein = parseNonNegative(protein)
    if (parsedProtein === null) nextErrors.protein = 'Enter 0 or more.'
    const parsedCarbs = parseNonNegative(carbs)
    if (parsedCarbs === null) nextErrors.carbs = 'Enter 0 or more.'
    const parsedFat = parseNonNegative(fat)
    if (parsedFat === null) nextErrors.fat = 'Enter 0 or more.'

    setErrors(nextErrors)
    setSubmitError(null)
    if (Object.keys(nextErrors).length > 0) return

    setSaving(true)
    try {
      const payload: RestockInventoryItemInput = {
        label: trimmedLabel,
        brand: trimmedBrand,
        quantity: roundQuantity(parsedQty!),
        unit: normalizeUnit(trimmedUnit),
        macros: {
          protein: parsedProtein!,
          carbs: parsedCarbs!,
          fat: parsedFat!
        },
        macroBasis: {
          amount: roundQuantity(parsedBasisAmount!),
          unit: normalizeUnit(trimmedBasisUnit)
        },
        ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {})
      }
      await onSubmit(payload)
      onClose()
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err))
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
      onClose={handleGuardedClose}
    >
      <div className="diet-dialog-header">
        <div>
          <h2 id={titleId} className="diet-dialog-title">
            Restock {requirement.label}
          </h2>
          <p className="diet-popover-sub">
            Shortfall: {roundQuantity(requirement.missingQuantity)} {requirement.missingUnit}{' '}
            (need {roundQuantity(requirement.requiredQuantity)} {requirement.requiredUnit}, have{' '}
            {roundQuantity(requirement.availableQuantity)} {requirement.availableUnit})
          </p>
        </div>
      </div>

      <form className="diet-dialog-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {submitError && <Banner tone="err">{submitError}</Banner>}

        {compatibleItems.length > 0 && (
          <SegmentedControl
            value={effectiveMode}
            options={[
              { value: 'existing', label: 'Top up existing' },
              { value: 'new', label: 'Create new item' }
            ]}
            onChange={(next) => {
              setMode(next)
              setErrors({})
              setSubmitError(null)
            }}
            ariaLabel="Restock mode"
          />
        )}

        {effectiveMode === 'existing' ? (
          <>
            <Field
              label="Inventory item"
              error={errors.existingItemId}
              htmlFor={`${titleId}-existing`}
            >
              <Select
                id={`${titleId}-existing`}
                name="existingItemId"
                value={effectiveSelectedItemId}
                invalid={Boolean(errors.existingItemId)}
                onChange={(e) => setSelectedItemId(e.target.value)}
              >
                {compatibleItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {formatItemSummary(item)}
                  </option>
                ))}
              </Select>
            </Field>

            {selectedItem && (
              <div className="diet-macro-preview-row">
                <span>
                  {roundMacro(selectedItem.macros.protein)}g P ·{' '}
                  {roundMacro(selectedItem.macros.carbs)}g C ·{' '}
                  {roundMacro(selectedItem.macros.fat)}g F / {selectedItem.macroBasis.amount}{' '}
                  {selectedItem.macroBasis.unit}
                </span>
                <Badge tone="neutral">{computeKcal(selectedItem.macros)} kcal</Badge>
              </div>
            )}
          </>
        ) : (
          <div className="diet-form-row-2">
            <Field label="Label" error={errors.label} htmlFor={`${titleId}-label`}>
              <Input
                id={`${titleId}-label`}
                name="label"
                value={label}
                invalid={Boolean(errors.label)}
                onChange={(e) => setLabel(e.target.value)}
              />
            </Field>

            <Field label="Brand (optional)" htmlFor={`${titleId}-brand`}>
              <Input
                id={`${titleId}-brand`}
                name="brand"
                value={brand}
                placeholder="Generic or brand name"
                onChange={(e) => setBrand(e.target.value)}
              />
            </Field>
          </div>
        )}

        <div className="diet-form-row-2">
          <Field label="Add quantity" error={errors.quantity} htmlFor={`${titleId}-qty`}>
            <Input
              id={`${titleId}-qty`}
              name="quantity"
              type="number"
              min="0.001"
              step="any"
              value={quantity}
              invalid={Boolean(errors.quantity)}
              autoFocus
              onChange={(e) => setQuantity(e.target.value)}
            />
          </Field>

          <Field label="Unit" error={errors.unit} htmlFor={`${titleId}-unit`}>
            <Input
              id={`${titleId}-unit`}
              name="unit"
              list={unitListId}
              value={unit}
              invalid={Boolean(errors.unit)}
              onChange={(e) => handleUnitChange(e.target.value)}
            />
            <datalist id={unitListId}>
              {UNIT_SUGGESTIONS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </Field>
        </div>

        {effectiveMode === 'new' && (
          <>
            <div className="diet-form-row-2">
              <Field
                label="Macro basis amount"
                error={errors.basisAmount}
                htmlFor={`${titleId}-basis-amount`}
              >
                <Input
                  id={`${titleId}-basis-amount`}
                  name="macroBasisAmount"
                  type="number"
                  min="0.001"
                  step="any"
                  value={basisAmount}
                  invalid={Boolean(errors.basisAmount)}
                  onChange={(e) => {
                    setBasisCustomized(true)
                    setBasisAmount(e.target.value)
                  }}
                />
              </Field>

              <Field
                label="Macro basis unit"
                error={errors.basisUnit}
                htmlFor={`${titleId}-basis-unit`}
              >
                <Input
                  id={`${titleId}-basis-unit`}
                  name="macroBasisUnit"
                  list={unitListId}
                  value={basisUnit}
                  invalid={Boolean(errors.basisUnit)}
                  onChange={(e) => {
                    setBasisCustomized(true)
                    setBasisUnit(e.target.value)
                  }}
                />
              </Field>
            </div>

            <div className="diet-form-row-3">
              <Field label="Protein (g)" error={errors.protein} htmlFor={`${titleId}-protein`}>
                <Input
                  id={`${titleId}-protein`}
                  name="protein"
                  type="number"
                  min="0"
                  step="any"
                  value={protein}
                  invalid={Boolean(errors.protein)}
                  onChange={(e) => setProtein(e.target.value)}
                />
              </Field>

              <Field label="Carbs (g)" error={errors.carbs} htmlFor={`${titleId}-carbs`}>
                <Input
                  id={`${titleId}-carbs`}
                  name="carbs"
                  type="number"
                  min="0"
                  step="any"
                  value={carbs}
                  invalid={Boolean(errors.carbs)}
                  onChange={(e) => setCarbs(e.target.value)}
                />
              </Field>

              <Field label="Fat (g)" error={errors.fat} htmlFor={`${titleId}-fat`}>
                <Input
                  id={`${titleId}-fat`}
                  name="fat"
                  type="number"
                  min="0"
                  step="any"
                  value={fat}
                  invalid={Boolean(errors.fat)}
                  onChange={(e) => setFat(e.target.value)}
                />
              </Field>
            </div>

            <div className="diet-macro-preview-row">
              <span>Derived energy per reference basis</span>
              <Badge tone="neutral">
                {previewKcal} kcal / {basisAmount.trim() || '?'} {basisUnit.trim() || '?'}
              </Badge>
            </div>

            <Field label="Notes (optional)" htmlFor={`${titleId}-notes`}>
              <Textarea
                id={`${titleId}-notes`}
                name="notes"
                rows={2}
                value={notes}
                placeholder="Package details or macro estimate note"
                onChange={(e) => setNotes(e.target.value)}
              />
            </Field>
          </>
        )}

        <div className="diet-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={handleGuardedClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving
              ? 'Saving…'
              : effectiveMode === 'existing'
                ? 'Restock Item'
                : 'Add & Restock'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
