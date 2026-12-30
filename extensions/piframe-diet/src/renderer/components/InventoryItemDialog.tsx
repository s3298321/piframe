import {
  useEffect,
  useId,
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
  Textarea
} from '@piframe/ui/react'
import type {
  AddInventoryItemInput,
  InventoryItem,
  UpdateInventoryItemInput
} from '../../shared/types'
import {
  computeKcal,
  defaultMacroBasis,
  normalizeUnit,
  roundQuantity
} from '../../shared/units'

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

export function isWorkspaceInert(el: HTMLElement | null): boolean {
  return !el || Boolean(el.closest('[inert]'))
}

export interface InventoryItemDialogProps {
  open: boolean
  item: InventoryItem | null
  containerRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onSaveCreate: (input: AddInventoryItemInput) => Promise<void>
  onSaveUpdate: (id: string, patch: UpdateInventoryItemInput) => Promise<void>
}

interface FieldErrors {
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

export function InventoryItemDialog({
  open,
  item,
  containerRef,
  onClose,
  onSaveCreate,
  onSaveUpdate
}: InventoryItemDialogProps): JSX.Element | null {
  const titleId = useId()
  const unitListId = useId()

  const [label, setLabel] = useState('')
  const [brand, setBrand] = useState('')
  const [quantity, setQuantity] = useState('0')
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
    if (!open) return
    if (item) {
      setLabel(item.label)
      setBrand(item.brand)
      setQuantity(String(item.quantity))
      setUnit(item.unit)
      setBasisAmount(String(item.macroBasis.amount))
      setBasisUnit(item.macroBasis.unit)
      setBasisCustomized(true)
      setProtein(String(item.macros.protein))
      setCarbs(String(item.macros.carbs))
      setFat(String(item.macros.fat))
      setNotes(item.notes ?? '')
    } else {
      const initialUnit = 'g'
      const initialBasis = defaultMacroBasis(initialUnit)
      setLabel('')
      setBrand('')
      setQuantity('0')
      setUnit(initialUnit)
      setBasisAmount(String(initialBasis.amount))
      setBasisUnit(initialBasis.unit)
      setBasisCustomized(false)
      setProtein('0')
      setCarbs('0')
      setFat('0')
      setNotes('')
    }
    setErrors({})
    setSubmitError(null)
    setSaving(false)
  }, [open, item])

  if (!open) return null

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
    const trimmedLabel = label.trim()
    const trimmedBrand = brand.trim()
    const trimmedUnit = unit.trim()
    const trimmedBasisUnit = basisUnit.trim()
    const trimmedNotes = notes.trim()

    if (!trimmedLabel) nextErrors.label = 'Label is required.'
    const parsedQty = parseNonNegative(quantity)
    if (parsedQty === null) nextErrors.quantity = 'Enter a quantity of 0 or more.'
    if (!trimmedUnit) nextErrors.unit = 'Unit is required.'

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

    const normalizedUnit = normalizeUnit(trimmedUnit)
    const normalizedBasisUnit = normalizeUnit(trimmedBasisUnit)
    const macros = {
      protein: parsedProtein!,
      carbs: parsedCarbs!,
      fat: parsedFat!
    }
    const macroBasis = {
      amount: roundQuantity(parsedBasisAmount!),
      unit: normalizedBasisUnit
    }

    setSaving(true)
    try {
      if (item) {
        await onSaveUpdate(item.id, {
          label: trimmedLabel,
          brand: trimmedBrand,
          quantity: roundQuantity(parsedQty!),
          unit: normalizedUnit,
          macros,
          macroBasis,
          notes: trimmedNotes.length > 0 ? trimmedNotes : null
        })
      } else {
        const input: AddInventoryItemInput = {
          label: trimmedLabel,
          brand: trimmedBrand,
          quantity: roundQuantity(parsedQty!),
          unit: normalizedUnit,
          macros,
          macroBasis,
          ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {})
        }
        await onSaveCreate(input)
      }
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
        <h2 id={titleId} className="diet-dialog-title">
          {item ? 'Edit Inventory Item' : 'Add Inventory Item'}
        </h2>
      </div>

      <form className="diet-dialog-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {submitError && <Banner tone="err">{submitError}</Banner>}

        <div className="diet-form-row-2">
          <Field label="Label" error={errors.label} htmlFor={`${titleId}-label`}>
            <Input
              id={`${titleId}-label`}
              name="label"
              value={label}
              invalid={Boolean(errors.label)}
              placeholder="Chicken Breast"
              autoFocus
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

        <div className="diet-form-row-2">
          <Field label="Quantity" error={errors.quantity} htmlFor={`${titleId}-quantity`}>
            <Input
              id={`${titleId}-quantity`}
              name="quantity"
              type="number"
              min="0"
              step="any"
              value={quantity}
              invalid={Boolean(errors.quantity)}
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
              placeholder="g, ml, pcs…"
              onChange={(e) => handleUnitChange(e.target.value)}
            />
            <datalist id={unitListId}>
              {UNIT_SUGGESTIONS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </Field>
        </div>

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
            placeholder="Storage location, package details, or estimate note"
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>

        <div className="diet-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={handleGuardedClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving…' : item ? 'Save Changes' : 'Add Item'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
