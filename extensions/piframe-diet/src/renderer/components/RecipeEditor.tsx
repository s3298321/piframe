import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type JSX,
  type RefObject
} from 'react'
import {
  Badge,
  Banner,
  Button,
  Field,
  IconButton,
  Input,
  Textarea
} from '@piframe/ui/react'
import {
  ALLOWED_IMAGE_EXTENSIONS,
  MAX_RECIPE_IMAGE_BYTES,
  type CreateRecipeInput,
  type Macros,
  type Recipe,
  type RecipeIngredient,
  type RecipeIngredientSpec,
  type UpdateRecipeInput
} from '../../shared/types'
import {
  computeKcal,
  defaultMacroBasis,
  normalizeUnit,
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

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i
const ALLOWED_EXT_SET = new Set<string>(ALLOWED_IMAGE_EXTENSIONS)

interface IngredientSpecDraft {
  label: string
  brand: string
  quantity: string
  unit: string
  showMacros: boolean
  protein: string
  carbs: string
  fat: string
  basisAmount: string
  basisUnit: string
}

interface IngredientRowDraft {
  id: string
  primary: IngredientSpecDraft
  alternative: IngredientSpecDraft | null
  notes: string
}

function makeIngredientId(): string {
  const bytes = new Uint8Array(4)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `ing-${hex}`
}

function emptySpecDraft(seed?: Pick<IngredientSpecDraft, 'quantity' | 'unit'>): IngredientSpecDraft {
  const basis = seed?.unit ? defaultMacroBasis(seed.unit) : { amount: 100, unit: 'g' }
  return {
    label: '',
    brand: '',
    quantity: seed?.quantity ?? '',
    unit: seed?.unit ?? 'g',
    showMacros: false,
    protein: '',
    carbs: '',
    fat: '',
    basisAmount: String(basis.amount),
    basisUnit: basis.unit
  }
}

function specToDraft(spec: RecipeIngredientSpec): IngredientSpecDraft {
  const basis = spec.macroBasis ?? defaultMacroBasis(spec.unit)
  return {
    label: spec.label,
    brand: spec.brand ?? '',
    quantity: String(spec.quantity),
    unit: spec.unit,
    showMacros: spec.macros !== undefined,
    protein: spec.macros ? String(spec.macros.protein) : '',
    carbs: spec.macros ? String(spec.macros.carbs) : '',
    fat: spec.macros ? String(spec.macros.fat) : '',
    basisAmount: String(basis.amount),
    basisUnit: basis.unit
  }
}

function recipeToRows(recipe: Recipe | null): IngredientRowDraft[] {
  if (!recipe || recipe.ingredients.length === 0) {
    return [
      {
        id: makeIngredientId(),
        primary: emptySpecDraft(),
        alternative: null,
        notes: ''
      }
    ]
  }
  return recipe.ingredients.map((ing) => ({
    id: ing.id,
    primary: specToDraft(ing.primary),
    alternative: ing.alternative ? specToDraft(ing.alternative) : null,
    notes: ing.notes ?? ''
  }))
}

function parseNonNegative(raw: string): number | null {
  if (raw.trim() === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

function parsePositive(raw: string): number | null {
  if (raw.trim() === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  return n
}

function parseTags(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function hasInlineMacroValues(draft: IngredientSpecDraft): boolean {
  return draft.protein.trim() !== '' || draft.carbs.trim() !== '' || draft.fat.trim() !== ''
}

function buildSpec(
  draft: IngredientSpecDraft,
  contextLabel: string
): { spec: RecipeIngredientSpec | null; error: string | null } {
  const label = draft.label.trim()
  if (!label) return { spec: null, error: `${contextLabel}: ingredient label is required.` }
  const qty = parsePositive(draft.quantity)
  if (qty === null) return { spec: null, error: `${contextLabel}: quantity must be greater than 0.` }
  const unitRaw = draft.unit.trim()
  if (!unitRaw) return { spec: null, error: `${contextLabel}: unit is required.` }

  const spec: RecipeIngredientSpec = {
    label,
    quantity: roundQuantity(qty),
    unit: normalizeUnit(unitRaw)
  }
  const brand = draft.brand.trim()
  if (brand) spec.brand = brand

  if (hasInlineMacroValues(draft)) {
    const p = parseNonNegative(draft.protein || '0')
    const c = parseNonNegative(draft.carbs || '0')
    const f = parseNonNegative(draft.fat || '0')
    if (p === null || c === null || f === null) {
      return { spec: null, error: `${contextLabel}: inline macros must be 0 or greater.` }
    }
    const basisAmount = parsePositive(draft.basisAmount)
    const basisUnitRaw = draft.basisUnit.trim()
    if (basisAmount === null || !basisUnitRaw) {
      return { spec: null, error: `${contextLabel}: macro basis requires amount > 0 and unit.` }
    }
    spec.macros = { protein: p, carbs: c, fat: f }
    spec.macroBasis = { amount: roundQuantity(basisAmount), unit: normalizeUnit(basisUnitRaw) }
  }

  return { spec, error: null }
}

function buildIngredients(
  rows: IngredientRowDraft[]
): { ingredients: RecipeIngredient[]; error: string | null } {
  const ingredients: RecipeIngredient[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const primaryRes = buildSpec(row.primary, `Ingredient ${i + 1}`)
    if (primaryRes.error || !primaryRes.spec) {
      return { ingredients: [], error: primaryRes.error }
    }
    const built: RecipeIngredient = {
      id: row.id,
      primary: primaryRes.spec
    }
    if (row.alternative) {
      const altRes = buildSpec(row.alternative, `Ingredient ${i + 1} alternative`)
      if (altRes.error || !altRes.spec) {
        return { ingredients: [], error: altRes.error }
      }
      built.alternative = altRes.spec
    }
    const notes = row.notes.trim()
    if (notes) built.notes = notes
    ingredients.push(built)
  }
  return { ingredients, error: null }
}

function imageAltFromPath(imagePath: string): string {
  const filename = imagePath.split('/').pop() ?? imagePath
  const stem = filename.replace(/\.[^.]+$/, '')
  return stem.replace(/[-_]+/g, ' ').trim() || 'image'
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read image file.'))
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Unexpected image read result.'))
      }
    }
    reader.readAsDataURL(file)
  })
}

function resolveUploadFilename(file: File): string | null {
  const rawName = (file.name ?? '').trim()
  const dotIdx = rawName.lastIndexOf('.')
  if (dotIdx > 0) {
    const ext = rawName.slice(dotIdx).toLowerCase()
    if (ALLOWED_EXT_SET.has(ext)) return rawName
  }
  const mappedExt = MIME_TO_EXT[file.type.toLowerCase()]
  if (!mappedExt) return null
  return `image-${Date.now()}${mappedExt}`
}

export interface RecipeEditorProps {
  recipe: Recipe | null
  rpcClient: DietRpcClient
  containerRef: RefObject<HTMLDivElement | null>
  onCancel: () => void
  onSaved: (saved: Recipe) => Promise<void>
  onImagesChanged: () => Promise<void>
}

export function RecipeEditor({
  recipe,
  rpcClient,
  containerRef,
  onCancel,
  onSaved,
  onImagesChanged
}: RecipeEditorProps): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const instructionsRef = useRef<HTMLTextAreaElement | null>(null)
  const loadedRecipeIdRef = useRef<string | null | undefined>(recipe?.id ?? null)
  const loadedThumbsRef = useRef<Set<string>>(new Set())
  const savingRef = useRef(false)
  const submitRef = useRef<() => Promise<void>>(async () => {})

  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(recipe?.updatedAt ?? null)
  const [title, setTitle] = useState(recipe?.title ?? '')
  const [tagsText, setTagsText] = useState(recipe ? recipe.tags.join(', ') : '')
  const [servingsNote, setServingsNote] = useState(recipe?.servingsNote ?? '')
  const [prepMinutes, setPrepMinutes] = useState(
    recipe?.prepMinutes !== undefined ? String(recipe.prepMinutes) : ''
  )
  const [cookMinutes, setCookMinutes] = useState(
    recipe?.cookMinutes !== undefined ? String(recipe.cookMinutes) : ''
  )
  const [rows, setRows] = useState<IngredientRowDraft[]>(() => recipeToRows(recipe))
  const [protein, setProtein] = useState(recipe ? String(recipe.macrosPerPortion.protein) : '0')
  const [carbs, setCarbs] = useState(recipe ? String(recipe.macrosPerPortion.carbs) : '0')
  const [fat, setFat] = useState(recipe ? String(recipe.macrosPerPortion.fat) : '0')
  const [macrosAutoCalculated, setMacrosAutoCalculated] = useState(
    recipe ? recipe.macrosAutoCalculated : false
  )
  const [recalculateOnSave, setRecalculateOnSave] = useState(false)
  const [instructions, setInstructions] = useState(recipe?.instructions ?? '')
  const [localImages, setLocalImages] = useState<string[]>(recipe ? [...recipe.images] : [])
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({})
  const [unmatchedIngredients, setUnmatchedIngredients] = useState<string[]>([])
  const [imageNotice, setImageNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [calculating, setCalculating] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)

  const hydrateFromRecipe = useCallback((next: Recipe | null): void => {
    setBaseUpdatedAt(next?.updatedAt ?? null)
    setTitle(next?.title ?? '')
    setTagsText(next ? next.tags.join(', ') : '')
    setServingsNote(next?.servingsNote ?? '')
    setPrepMinutes(next?.prepMinutes !== undefined ? String(next.prepMinutes) : '')
    setCookMinutes(next?.cookMinutes !== undefined ? String(next.cookMinutes) : '')
    setRows(recipeToRows(next))
    setProtein(next ? String(next.macrosPerPortion.protein) : '0')
    setCarbs(next ? String(next.macrosPerPortion.carbs) : '0')
    setFat(next ? String(next.macrosPerPortion.fat) : '0')
    setMacrosAutoCalculated(next ? next.macrosAutoCalculated : false)
    setRecalculateOnSave(false)
    setInstructions(next?.instructions ?? '')
    setLocalImages(next ? [...next.images] : [])
    loadedThumbsRef.current.clear()
    setThumbnails({})
    setUnmatchedIngredients([])
    setImageNotice(null)
    setError(null)
  }, [])

  // Only re-hydrate when switching to a different recipe ID (or create <-> edit).
  // External updates to the SAME recipe MUST NOT clobber unsaved edits.
  useEffect(() => {
    const nextId = recipe?.id ?? null
    if (loadedRecipeIdRef.current !== nextId) {
      loadedRecipeIdRef.current = nextId
      hydrateFromRecipe(recipe)
    }
  }, [recipe, hydrateFromRecipe])

  // Load thumbnail previews once per recipe + imagePath (without refetch loops).
  const recipeId = recipe?.id ?? null
  useEffect(() => {
    if (!recipeId || localImages.length === 0) return
    let active = true
    for (const imagePath of localImages) {
      const key = `${recipeId}::${imagePath}`
      if (loadedThumbsRef.current.has(key)) continue
      loadedThumbsRef.current.add(key)
      void rpcClient
        .readRecipeImage(recipeId, imagePath)
        .then((res) => {
          if (!active || !SAFE_DATA_IMAGE_RE.test(res.dataUrl)) return
          setThumbnails((prev) =>
            prev[imagePath] === res.dataUrl ? prev : { ...prev, [imagePath]: res.dataUrl }
          )
        })
        .catch(() => {
          loadedThumbsRef.current.delete(key)
        })
    }
    return () => {
      active = false
    }
  }, [recipeId, localImages, rpcClient])

  const hasExternalUpdate = Boolean(recipe && baseUpdatedAt && recipe.updatedAt !== baseUpdatedAt)

  const handleUpdateRow = (
    index: number,
    updater: (row: IngredientRowDraft) => IngredientRowDraft
  ): void => {
    setRows((prev) => prev.map((row, idx) => (idx === index ? updater(row) : row)))
  }

  const handleAddIngredient = (): void => {
    setRows((prev) => [
      ...prev,
      { id: makeIngredientId(), primary: emptySpecDraft(), alternative: null, notes: '' }
    ])
  }

  const handleRemoveIngredient = (index: number): void => {
    setRows((prev) => prev.filter((_, idx) => idx !== index))
  }

  const handleAutoCalculate = async (): Promise<void> => {
    if (calculating) return
    const built = buildIngredients(rows)
    if (built.error) {
      setError(built.error)
      return
    }
    setError(null)
    setCalculating(true)
    try {
      const result = await rpcClient.calculateRecipeMacros(built.ingredients)
      setProtein(String(result.macrosPerPortion.protein))
      setCarbs(String(result.macrosPerPortion.carbs))
      setFat(String(result.macrosPerPortion.fat))
      setMacrosAutoCalculated(true)
      setRecalculateOnSave(true)
      setUnmatchedIngredients(result.unmatchedIngredients)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCalculating(false)
    }
  }

  const insertAtCursor = (snippet: string, explicitRange?: { start: number; end: number }): void => {
    const textarea = instructionsRef.current
    const range =
      explicitRange ??
      (textarea
        ? {
            start: textarea.selectionStart ?? textarea.value.length,
            end: textarea.selectionEnd ?? textarea.value.length
          }
        : null)
    setInstructions((prev) => {
      if (!range) {
        return prev ? `${prev}\n${snippet}` : snippet
      }
      const start = Math.max(0, Math.min(range.start, prev.length))
      const end = Math.max(start, Math.min(range.end, prev.length))
      const before = prev.slice(0, start)
      const after = prev.slice(end)
      const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
      const suffix = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
      return `${before}${prefix}${snippet}${suffix}${after}`
    })
  }

  const handleUploadFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    if (!recipe) {
      setImageNotice('Save the recipe first to attach images.')
      return
    }
    const textarea = instructionsRef.current
    const insertRange = textarea
      ? {
          start: textarea.selectionStart ?? textarea.value.length,
          end: textarea.selectionEnd ?? textarea.value.length
        }
      : undefined
    const insertedSnippets: string[] = []
    setImageNotice(null)
    setError(null)
    setUploadingImage(true)
    try {
      for (const file of files) {
        if (file.type === 'image/svg+xml') {
          setError('SVG images are not supported. Use PNG, JPEG, WebP, or GIF.')
          continue
        }
        const filename = resolveUploadFilename(file)
        if (!filename) {
          setError(`Unsupported image format for "${file.name}". Allowed: PNG, JPEG, WebP, GIF.`)
          continue
        }
        if (file.size > MAX_RECIPE_IMAGE_BYTES) {
          setError(`"${file.name}" exceeds the 10 MB image limit.`)
          continue
        }
        const base64 = await readFileAsBase64(file)
        const added = await rpcClient.addRecipeImage(recipe.id, { filename, base64 })
        loadedThumbsRef.current.add(`${recipe.id}::${added.imagePath}`)
        setLocalImages((prev) => (prev.includes(added.imagePath) ? prev : [...prev, added.imagePath]))
        insertedSnippets.push(added.markdown)
        if (SAFE_DATA_IMAGE_RE.test(base64)) {
          setThumbnails((prev) => ({ ...prev, [added.imagePath]: base64 }))
        }
      }
      await onImagesChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (insertedSnippets.length > 0) {
        insertAtCursor(insertedSnippets.join('\n'), insertRange)
      }
      setUploadingImage(false)
    }
  }

  const handleDeleteImage = async (imagePath: string): Promise<void> => {
    if (!recipe) return
    setError(null)
    try {
      await rpcClient.deleteRecipeImage(recipe.id, imagePath)
      loadedThumbsRef.current.delete(`${recipe.id}::${imagePath}`)
      setLocalImages((prev) => prev.filter((p) => p !== imagePath))
      setThumbnails((prev) => {
        const next = { ...prev }
        delete next[imagePath]
        return next
      })
      await onImagesChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = Array.from(event.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith('image/')
    )
    if (items.length === 0) return
    event.preventDefault()
    void handleUploadFiles(items)
  }

  const handleDrop = (event: DragEvent<HTMLTextAreaElement>): void => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith('image/')
    )
    if (files.length === 0) return
    event.preventDefault()
    void handleUploadFiles(files)
  }

  const handleSubmit = useCallback(async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    if (savingRef.current) return

    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setError('Recipe title is required.')
      return
    }

    const built = buildIngredients(rows)
    if (built.error) {
      setError(built.error)
      return
    }

    const parsedProtein = parseNonNegative(protein || '0')
    const parsedCarbs = parseNonNegative(carbs || '0')
    const parsedFat = parseNonNegative(fat || '0')
    if (parsedProtein === null || parsedCarbs === null || parsedFat === null) {
      setError('Macros per portion must be 0 or greater.')
      return
    }

    let parsedPrep: number | undefined
    if (prepMinutes.trim() !== '') {
      const n = parseNonNegative(prepMinutes)
      if (n === null) {
        setError('Prep minutes must be 0 or greater.')
        return
      }
      parsedPrep = n
    }

    let parsedCook: number | undefined
    if (cookMinutes.trim() !== '') {
      const n = parseNonNegative(cookMinutes)
      if (n === null) {
        setError('Cook minutes must be 0 or greater.')
        return
      }
      parsedCook = n
    }

    const macrosPerPortion: Macros = {
      protein: parsedProtein,
      carbs: parsedCarbs,
      fat: parsedFat
    }
    const tags = parseTags(tagsText)
    const trimmedServings = servingsNote.trim()

    setError(null)
    savingRef.current = true
    setSaving(true)
    try {
      let saved: Recipe
      if (recipe) {
        const patch: UpdateRecipeInput = {
          title: trimmedTitle,
          tags,
          servingsNote: trimmedServings.length > 0 ? trimmedServings : null,
          prepMinutes: parsedPrep ?? null,
          cookMinutes: parsedCook ?? null,
          ingredients: built.ingredients,
          macrosPerPortion,
          ...(recalculateOnSave
            ? { autoCalculateMacros: true }
            : { macrosAutoCalculated }),
          instructions
        }
        saved = await rpcClient.updateRecipe(recipe.id, patch)
      } else {
        const input: CreateRecipeInput = {
          title: trimmedTitle,
          tags,
          ingredients: built.ingredients,
          macrosPerPortion,
          autoCalculateMacros: recalculateOnSave,
          instructions,
          ...(trimmedServings.length > 0 ? { servingsNote: trimmedServings } : {}),
          ...(parsedPrep !== undefined ? { prepMinutes: parsedPrep } : {}),
          ...(parsedCook !== undefined ? { cookMinutes: parsedCook } : {})
        }
        saved = await rpcClient.createRecipe(input)
      }
      await onSaved(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [
    title,
    rows,
    protein,
    carbs,
    fat,
    prepMinutes,
    cookMinutes,
    tagsText,
    servingsNote,
    macrosAutoCalculated,
    recalculateOnSave,
    instructions,
    recipe,
    rpcClient,
    onSaved
  ])

  submitRef.current = () => handleSubmit()

  // Cmd/Ctrl+S saves when active and bails out cleanly when parked ([inert]) or behind a modal.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return
      if (isWorkspaceInert(containerRef.current)) return
      const modals = document.body.querySelectorAll('[role="dialog"], [role="alertdialog"]')
      for (let i = 0; i < modals.length; i += 1) {
        const modal = modals[i]
        if (!modal || modal.closest('[inert]')) continue
        if (containerRef.current && modal.contains(containerRef.current)) continue
        return
      }
      event.preventDefault()
      void submitRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [containerRef])

  const previewKcal = computeKcal({
    protein: parseNonNegative(protein) ?? 0,
    carbs: parseNonNegative(carbs) ?? 0,
    fat: parseNonNegative(fat) ?? 0
  })

  const renderSpecFields = (
    spec: IngredientSpecDraft,
    prefix: string,
    index: number,
    onChange: (next: IngredientSpecDraft) => void
  ): JSX.Element => (
    <div className="diet-ing-spec">
      <div className="diet-ing-grid">
        <Input
          name={`${prefix}-label-${index}`}
          value={spec.label}
          placeholder="Ingredient label"
          aria-label={`${prefix === 'ing' ? 'Primary' : 'Alternative'} ingredient ${index + 1} label`}
          onChange={(e) => onChange({ ...spec, label: e.target.value })}
        />
        <Input
          name={`${prefix}-brand-${index}`}
          value={spec.brand}
          placeholder="Brand (opt.)"
          aria-label={`${prefix === 'ing' ? 'Primary' : 'Alternative'} ingredient ${index + 1} brand`}
          onChange={(e) => onChange({ ...spec, brand: e.target.value })}
        />
        <Input
          name={`${prefix}-qty-${index}`}
          type="number"
          min="0.001"
          step="any"
          value={spec.quantity}
          placeholder="Qty"
          aria-label={`${prefix === 'ing' ? 'Primary' : 'Alternative'} ingredient ${index + 1} quantity`}
          onChange={(e) => onChange({ ...spec, quantity: e.target.value })}
        />
        <Input
          name={`${prefix}-unit-${index}`}
          list="diet-recipe-unit-suggestions"
          value={spec.unit}
          placeholder="Unit"
          aria-label={`${prefix === 'ing' ? 'Primary' : 'Alternative'} ingredient ${index + 1} unit`}
          onChange={(e) => {
            const nextUnit = e.target.value
            const nextBasis =
              !hasInlineMacroValues(spec) && nextUnit.trim() ? defaultMacroBasis(nextUnit) : null
            onChange({
              ...spec,
              unit: nextUnit,
              ...(nextBasis
                ? { basisAmount: String(nextBasis.amount), basisUnit: nextBasis.unit }
                : {})
            })
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange({ ...spec, showMacros: !spec.showMacros })}
        >
          {spec.showMacros
            ? 'Hide Macros'
            : hasInlineMacroValues(spec)
              ? 'Macros (set)'
              : 'Macros'}
        </Button>
      </div>

      {spec.showMacros && (
        <div className="diet-ing-macros-panel">
          <div className="diet-ing-macros-grid">
            <Field label="Protein (g)">
              <Input
                name={`${prefix}-protein-${index}`}
                type="number"
                min="0"
                step="any"
                controlSize="sm"
                value={spec.protein}
                placeholder="0"
                onChange={(e) => onChange({ ...spec, protein: e.target.value })}
              />
            </Field>
            <Field label="Carbs (g)">
              <Input
                name={`${prefix}-carbs-${index}`}
                type="number"
                min="0"
                step="any"
                controlSize="sm"
                value={spec.carbs}
                placeholder="0"
                onChange={(e) => onChange({ ...spec, carbs: e.target.value })}
              />
            </Field>
            <Field label="Fat (g)">
              <Input
                name={`${prefix}-fat-${index}`}
                type="number"
                min="0"
                step="any"
                controlSize="sm"
                value={spec.fat}
                placeholder="0"
                onChange={(e) => onChange({ ...spec, fat: e.target.value })}
              />
            </Field>
            <Field label="Per amt">
              <Input
                name={`${prefix}-basis-amt-${index}`}
                type="number"
                min="0.001"
                step="any"
                controlSize="sm"
                value={spec.basisAmount}
                onChange={(e) => onChange({ ...spec, basisAmount: e.target.value })}
              />
            </Field>
            <Field label="Basis unit">
              <Input
                name={`${prefix}-basis-unit-${index}`}
                list="diet-recipe-unit-suggestions"
                controlSize="sm"
                value={spec.basisUnit}
                onChange={(e) => onChange({ ...spec, basisUnit: e.target.value })}
              />
            </Field>
          </div>
          {hasInlineMacroValues(spec) && (
            <div className="diet-ing-macros-actions">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Clear ${prefix === 'ing' ? 'primary' : 'alternative'} ingredient ${index + 1} macros`}
                onClick={() => {
                  const basis = spec.unit.trim()
                    ? defaultMacroBasis(spec.unit)
                    : { amount: 100, unit: 'g' }
                  onChange({
                    ...spec,
                    showMacros: false,
                    protein: '',
                    carbs: '',
                    fat: '',
                    basisAmount: String(basis.amount),
                    basisUnit: basis.unit
                  })
                }}
              >
                Clear
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )

  return (
    <form className="diet-recipe-editor" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <datalist id="diet-recipe-unit-suggestions">
        {UNIT_SUGGESTIONS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>

      <div className="diet-detail-header">
        <h2 className="diet-recipe-heading">{recipe ? 'Edit Recipe' : 'New Recipe'}</h2>
        <div className="diet-recipe-header-actions">
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving…' : recipe ? 'Save Recipe' : 'Create Recipe'}
          </Button>
        </div>
      </div>

      <div className="diet-detail-body diet-recipe-editor-body">
        {hasExternalUpdate && recipe && (
          <Banner
            tone="warn"
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => hydrateFromRecipe(recipe)}
              >
                Reload
              </Button>
            }
          >
            This recipe was updated externally. Your unsaved edits are preserved until you reload.
          </Banner>
        )}

        {error && (
          <Banner tone="err" onDismiss={() => setError(null)}>
            {error}
          </Banner>
        )}

        <section className="diet-section">
          <div className="diet-form-row-2">
            <Field label="Title">
              <Input
                name="recipeTitle"
                value={title}
                placeholder="Herb Chicken Bowl"
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            <Field label="Tags (comma-separated)">
              <Input
                name="recipeTags"
                value={tagsText}
                placeholder="high-protein, meal-prep"
                onChange={(e) => setTagsText(e.target.value)}
              />
            </Field>
          </div>

          <div className="diet-form-row-3">
            <Field label="Portion note (optional)">
              <Input
                name="recipeServingsNote"
                value={servingsNote}
                placeholder="1 bowl (~450 g)"
                onChange={(e) => setServingsNote(e.target.value)}
              />
            </Field>
            <Field label="Prep minutes">
              <Input
                name="recipePrepMinutes"
                type="number"
                min="0"
                step="1"
                value={prepMinutes}
                placeholder="15"
                onChange={(e) => setPrepMinutes(e.target.value)}
              />
            </Field>
            <Field label="Cook minutes">
              <Input
                name="recipeCookMinutes"
                type="number"
                min="0"
                step="1"
                value={cookMinutes}
                placeholder="20"
                onChange={(e) => setCookMinutes(e.target.value)}
              />
            </Field>
          </div>
        </section>

        <section className="diet-section">
          <div className="diet-section-head">
            <h3 className="diet-section-title">Ingredients (per 1 portion)</h3>
            <Button type="button" variant="ghost" size="sm" icon="plus" onClick={handleAddIngredient}>
              Add Ingredient
            </Button>
          </div>

          <div className="diet-ing-editor-list">
            {rows.map((row, idx) => (
              <div key={row.id} className="diet-ing-editor-row">
                <div className="diet-ing-row-head">
                  <span className="diet-ing-row-label">Primary #{idx + 1}</span>
                  <div className="diet-ing-row-actions">
                    {!row.alternative ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        icon="plus"
                        onClick={() =>
                          handleUpdateRow(idx, (prev) => ({
                            ...prev,
                            alternative: emptySpecDraft(prev.primary)
                          }))
                        }
                      >
                        Add Alternative
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          handleUpdateRow(idx, (prev) => ({
                            ...prev,
                            alternative: null
                          }))
                        }
                      >
                        Remove Alternative
                      </Button>
                    )}
                    <IconButton
                      icon="trash"
                      variant="danger"
                      size="sm"
                      aria-label={`Remove ingredient ${idx + 1}`}
                      tooltip="Remove"
                      onClick={() => handleRemoveIngredient(idx)}
                    />
                  </div>
                </div>

                {renderSpecFields(row.primary, 'ing', idx, (next) =>
                  handleUpdateRow(idx, (prev) => ({ ...prev, primary: next }))
                )}

                <Input
                  name={`ing-notes-${idx}`}
                  value={row.notes}
                  placeholder="Prep note (optional, e.g. finely diced)"
                  controlSize="sm"
                  onChange={(e) =>
                    handleUpdateRow(idx, (prev) => ({ ...prev, notes: e.target.value }))
                  }
                />

                {row.alternative && (
                  <div className="diet-ing-alt-box">
                    <span className="diet-ing-row-label">Alternative #{idx + 1}</span>
                    {renderSpecFields(row.alternative, 'ing-alt', idx, (next) =>
                      handleUpdateRow(idx, (prev) => ({ ...prev, alternative: next }))
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="diet-section">
          <div className="diet-section-head">
            <div className="diet-section-title-group">
              <h3 className="diet-section-title">Macros per Portion</h3>
              <Badge tone={macrosAutoCalculated ? 'accent' : 'neutral'}>
                {macrosAutoCalculated ? 'Auto' : 'Manual'}
              </Badge>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon="sparkles"
              disabled={calculating}
              onClick={() => void handleAutoCalculate()}
            >
              {calculating ? 'Calculating…' : 'Auto-calculate from ingredients'}
            </Button>
          </div>

          {unmatchedIngredients.length > 0 && (
            <Banner tone="warn" onDismiss={() => setUnmatchedIngredients([])}>
              Could not find macros for: {unmatchedIngredients.join(', ')}. Add inline macros or
              inventory nutrition labels, then recalculate.
            </Banner>
          )}

          <div className="diet-form-row-3">
            <Field label="Protein (g)">
              <Input
                name="recipeProtein"
                type="number"
                min="0"
                step="any"
                value={protein}
                onChange={(e) => {
                  setMacrosAutoCalculated(false)
                  setRecalculateOnSave(false)
                  setProtein(e.target.value)
                }}
              />
            </Field>
            <Field label="Carbs (g)">
              <Input
                name="recipeCarbs"
                type="number"
                min="0"
                step="any"
                value={carbs}
                onChange={(e) => {
                  setMacrosAutoCalculated(false)
                  setRecalculateOnSave(false)
                  setCarbs(e.target.value)
                }}
              />
            </Field>
            <Field label="Fat (g)">
              <Input
                name="recipeFat"
                type="number"
                min="0"
                step="any"
                value={fat}
                onChange={(e) => {
                  setMacrosAutoCalculated(false)
                  setRecalculateOnSave(false)
                  setFat(e.target.value)
                }}
              />
            </Field>
          </div>

          <div className="diet-macro-preview-row">
            <span>Derived energy per portion</span>
            <Badge tone="neutral">{previewKcal} kcal</Badge>
          </div>
        </section>

        <section className="diet-section">
          <div className="diet-section-head">
            <h3 className="diet-section-title">Instructions (Markdown)</h3>
            <div className="diet-recipe-header-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="diet-visually-hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  void handleUploadFiles(files)
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon="upload"
                disabled={!recipe || uploadingImage}
                title={!recipe ? 'Save the recipe first to attach images.' : undefined}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadingImage ? 'Uploading…' : 'Upload Image'}
              </Button>
            </div>
          </div>

          {!recipe && (
            <p className="diet-editor-hint">
              Save the recipe first to upload, paste, or drop images.
            </p>
          )}

          {imageNotice && (
            <Banner tone="warn" onDismiss={() => setImageNotice(null)}>
              {imageNotice}
            </Banner>
          )}

          <Textarea
            ref={instructionsRef}
            name="recipeInstructions"
            rows={10}
            mono
            value={instructions}
            placeholder="Write step-by-step instructions in Markdown. Paste or drop images here once saved."
            onChange={(e) => setInstructions(e.target.value)}
            onPaste={handlePaste}
            onDragOver={(e) => {
              if (e.dataTransfer?.types?.includes('Files')) {
                e.preventDefault()
              }
            }}
            onDrop={handleDrop}
          />

          {localImages.length > 0 && (
            <div className="diet-thumb-strip">
              {localImages.map((imagePath) => {
                const filename = imagePath.split('/').pop() ?? imagePath
                const alt = imageAltFromPath(imagePath)
                const thumbUrl = thumbnails[imagePath]
                return (
                  <div key={imagePath} className="diet-thumb-card">
                    <div className="diet-thumb-preview">
                      {thumbUrl ? (
                        <img src={thumbUrl} alt={alt} className="diet-thumb-img" />
                      ) : (
                        <span className="diet-muted diet-thumb-placeholder">Loading…</span>
                      )}
                    </div>
                    <span className="diet-thumb-name" title={imagePath}>
                      {filename}
                    </span>
                    <div className="diet-thumb-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Insert ${imagePath}`}
                        onClick={() => insertAtCursor(`![${alt}](${imagePath})`)}
                      >
                        Insert
                      </Button>
                      <Button
                        type="button"
                        variant="danger-subtle"
                        size="sm"
                        aria-label={`Remove ${imagePath}`}
                        onClick={() => void handleDeleteImage(imagePath)}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>

      <footer className="diet-editor-footer">
        <span className="diet-muted diet-editor-shortcut">Cmd/Ctrl+S to save</span>
        <div className="diet-recipe-header-actions">
          <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving…' : recipe ? 'Save Recipe' : 'Create Recipe'}
          </Button>
        </div>
      </footer>
    </form>
  )
}
