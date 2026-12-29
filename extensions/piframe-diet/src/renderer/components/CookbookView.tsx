import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type RefObject
} from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Icon,
  LoadingState,
  Menu,
  SearchInput,
  StateCard,
  StatusDot,
  Switch,
  type BadgeTone,
  type MenuItem
} from '@piframe/ui/react'
import type {
  BatchWithRequirements,
  ChatQuote,
  InventoryItem,
  Recipe,
  RecipeIngredientSpec
} from '../../shared/types'
import { canMakeRecipeNow } from '../../shared/batch-calc'
import {
  EPSILON,
  areUnitsCompatible,
  computeKcal,
  formatDisplayQuantity,
  getUnitFamily,
  normalizeLabel,
  roundMacro,
  roundQuantity
} from '../../shared/units'
import type { DietCreateSignal } from '../DietApp'
import type { DietRpcClient } from '../rpc-client'
import { isWorkspaceInert } from './InventoryItemDialog'
import { MarkdownBody } from './MarkdownBody'
import { RecipeEditor } from './RecipeEditor'

type SpecStockStatus = 'in_stock' | 'low' | 'out' | 'unit_mismatch'

interface SpecStockInfo {
  status: SpecStockStatus
  label: string
  tone: BadgeTone
  detail: string | null
}

function getSpecStockInfo(
  spec: RecipeIngredientSpec,
  inventory: InventoryItem[]
): SpecStockInfo {
  const normLabel = normalizeLabel(spec.label)
  const specUnitInfo = getUnitFamily(spec.unit)
  const requiredBase = spec.quantity * specUnitInfo.toBaseFactor

  let totalStockBase = 0
  const incompatibleUnits: string[] = []

  for (const item of inventory) {
    if (normalizeLabel(item.label) !== normLabel) continue
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue
    if (areUnitsCompatible(item.unit, spec.unit)) {
      const info = getUnitFamily(item.unit)
      totalStockBase += item.quantity * info.toBaseFactor
    } else {
      incompatibleUnits.push(`${roundQuantity(item.quantity)} ${item.unit}`)
    }
  }

  if (totalStockBase + EPSILON >= requiredBase) {
    return { status: 'in_stock', label: 'In stock', tone: 'ok', detail: null }
  }

  if (incompatibleUnits.length > 0) {
    const haveText =
      totalStockBase > EPSILON
        ? (() => {
            const disp = formatDisplayQuantity(totalStockBase, specUnitInfo.family, specUnitInfo.baseUnit)
            return `${disp.quantity} ${disp.unit} + ${incompatibleUnits.join(', ')}`
          })()
        : incompatibleUnits.join(', ')
    return {
      status: 'unit_mismatch',
      label: 'Unit mismatch',
      tone: 'warn',
      detail: `In stock as ${haveText}`
    }
  }

  if (totalStockBase > EPSILON) {
    const disp = formatDisplayQuantity(totalStockBase, specUnitInfo.family, specUnitInfo.baseUnit)
    return {
      status: 'low',
      label: 'Low',
      tone: 'warn',
      detail: `Have ${disp.quantity} ${disp.unit}`
    }
  }

  return { status: 'out', label: 'Out', tone: 'err', detail: null }
}

function formatRecipeMacroLine(recipe: Recipe): string {
  const p = roundMacro(recipe.macrosPerPortion.protein)
  const c = roundMacro(recipe.macrosPerPortion.carbs)
  const f = roundMacro(recipe.macrosPerPortion.fat)
  const kcal = computeKcal(recipe.macrosPerPortion)
  return `${p}P · ${c}C · ${f}F · ${kcal} kcal`
}

export interface CookbookViewProps {
  recipes: Recipe[]
  inventory: InventoryItem[]
  batches: BatchWithRequirements[]
  loading: boolean
  selectedRecipeId: string | null
  onSelectRecipe: (id: string | null) => void
  onAddRecipeToBatch: (recipeId: string, existingBatchId?: string) => Promise<void>
  createSignal: DietCreateSignal
  rpcClient: DietRpcClient
  onReload: () => Promise<void>
  onAskAbout: (quote: ChatQuote) => void
  onOpenExternal: (url: string) => Promise<void>
  externalChangeTick: number
  containerRef: RefObject<HTMLDivElement | null>
  isActive?: boolean
}

export function CookbookView({
  recipes,
  inventory,
  batches,
  loading,
  selectedRecipeId,
  onSelectRecipe,
  onAddRecipeToBatch,
  createSignal,
  rpcClient,
  onReload,
  onAskAbout,
  onOpenExternal,
  externalChangeTick,
  containerRef,
  isActive = true
}: CookbookViewProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [canMakeOnly, setCanMakeOnly] = useState(false)
  const [mode, setMode] = useState<'read' | 'edit' | 'create'>('read')
  const [deleteTarget, setDeleteTarget] = useState<Recipe | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyBatchAdd, setBusyBatchAdd] = useState(false)
  const busyBatchAddRef = useRef(false)
  const lastCreateSeqRef = useRef(createSignal.seq)

  useEffect(() => {
    if (!isActive) {
      setDeleteTarget(null)
    }
  }, [isActive])

  useEffect(() => {
    if (createSignal.tab === 'cookbook' && createSignal.seq > lastCreateSeqRef.current) {
      lastCreateSeqRef.current = createSignal.seq
      setActionError(null)
      setMode('create')
    }
  }, [createSignal])

  const allTags = useMemo(() => {
    const map = new Map<string, string>()
    for (const recipe of recipes) {
      for (const tag of recipe.tags) {
        const key = tag.toLowerCase()
        if (!map.has(key)) map.set(key, tag)
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b))
  }, [recipes])

  const canMakeMap = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const recipe of recipes) {
      map.set(recipe.id, canMakeRecipeNow(recipe, inventory, 1))
    }
    return map
  }, [recipes, inventory])

  const filteredRecipes = useMemo(() => {
    const q = query.trim().toLowerCase()
    return recipes.filter((recipe) => {
      if (activeTag && !recipe.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())) {
        return false
      }
      if (canMakeOnly && !canMakeMap.get(recipe.id)) {
        return false
      }
      if (!q) return true
      return (
        recipe.title.toLowerCase().includes(q) ||
        recipe.tags.some((t) => t.toLowerCase().includes(q)) ||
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
    })
  }, [recipes, query, activeTag, canMakeOnly, canMakeMap])

  const activeRecipe = useMemo(() => {
    if (selectedRecipeId) {
      return recipes.find((r) => r.id === selectedRecipeId) ?? null
    }
    return filteredRecipes[0] ?? null
  }, [selectedRecipeId, recipes, filteredRecipes])

  const inProgressBatches = useMemo(
    () => batches.filter((entry) => entry.batch.status === 'in_progress'),
    [batches]
  )

  const blockingBatches = useMemo(() => {
    if (!activeRecipe) return []
    return inProgressBatches.filter((entry) =>
      entry.batch.dishes.some((dish) => dish.recipeId === activeRecipe.id)
    )
  }, [activeRecipe, inProgressBatches])

  const hasAnyAlternative = useMemo(
    () => activeRecipe?.ingredients.some((ing) => Boolean(ing.alternative)) ?? false,
    [activeRecipe]
  )

  const handleSelectRow = (id: string): void => {
    setActionError(null)
    setMode('read')
    onSelectRecipe(id)
  }

  const handleAskPi = (recipe: Recipe | null): void => {
    if (!recipe) {
      onAskAbout({
        text: 'Help me create a new balanced recipe using ingredients in my kitchen inventory.',
        source: 'extension',
        meta: {
          label: 'Diet Cookbook',
          context:
            'Workspace: piframe-diet (Cookbook tab). Use diet_list_inventory, diet_list_recipes, and diet_create_recipe to author recipes.'
        }
      })
      return
    }
    onAskAbout({
      text: `Let's review or adapt the recipe "${recipe.title}".`,
      source: 'extension',
      meta: {
        label: recipe.title,
        context: `Workspace: piframe-diet (Cookbook tab). Recipe ID: ${recipe.id}. Use diet_get_recipe, diet_update_recipe, diet_list_inventory, and diet_create_batch to inspect or adapt this recipe.`
      }
    })
  }

  const handleAddBatch = useCallback(
    async (recipeId: string, existingBatchId?: string): Promise<void> => {
      if (busyBatchAddRef.current) return
      busyBatchAddRef.current = true
      setActionError(null)
      setBusyBatchAdd(true)
      try {
        await onAddRecipeToBatch(recipeId, existingBatchId)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err))
      } finally {
        busyBatchAddRef.current = false
        setBusyBatchAdd(false)
      }
    },
    [onAddRecipeToBatch]
  )

  const handleConfirmDelete = async (confirmed: boolean): Promise<void> => {
    const target = deleteTarget
    if (!confirmed) {
      if (isWorkspaceInert(containerRef.current)) return
      setDeleteTarget(null)
      return
    }
    setDeleteTarget(null)
    if (!target) return
    setActionError(null)
    try {
      await rpcClient.deleteRecipe(target.id)
      if (selectedRecipeId === target.id) {
        onSelectRecipe(null)
      }
      setMode('read')
      await onReload()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const batchMenuItems: MenuItem[] = useMemo(() => {
    if (!activeRecipe) return []
    const items: MenuItem[] = [
      {
        id: 'new-batch',
        label: 'New batch with this recipe',
        icon: <Icon name="plus" size={14} />,
        onSelect: () => {
          void handleAddBatch(activeRecipe.id)
        }
      }
    ]
    inProgressBatches.forEach((entry, idx) => {
      items.push({
        id: entry.batch.id,
        label: entry.batch.title,
        hint: `${entry.batch.dishes.length} dish${entry.batch.dishes.length === 1 ? '' : 'es'}`,
        separatorBefore: idx === 0,
        onSelect: () => {
          void handleAddBatch(activeRecipe.id, entry.batch.id)
        }
      })
    })
    return items
  }, [activeRecipe, inProgressBatches, handleAddBatch])

  const handleEditorSaved = async (saved: Recipe): Promise<void> => {
    onSelectRecipe(saved.id)
    setMode('read')
    await onReload()
  }

  if (loading && recipes.length === 0) {
    return (
      <div className="diet-empty">
        <LoadingState label="Loading cookbook…" />
      </div>
    )
  }

  if (recipes.length === 0 && mode !== 'create') {
    return (
      <div className="diet-empty">
        <StateCard
          centered
          icon="book"
          title="Your cookbook is empty"
          description="Save Markdown recipes with per-portion macros, ingredient alternatives, and photos — or ask Pi to write one from your inventory."
          actions={
            <>
              <Button variant="primary" icon="plus" onClick={() => setMode('create')}>
                New Recipe
              </Button>
              <Button variant="secondary" icon="sparkles" onClick={() => handleAskPi(null)}>
                Ask Pi
              </Button>
            </>
          }
        />
      </div>
    )
  }

  return (
    <div className="diet-split diet-cookbook">
      <aside className="diet-split-sidebar" aria-label="Recipe list">
        <div className="diet-sidebar-controls">
          <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search recipes…"
            aria-label="Search recipes"
          />

          <div className="diet-filter-switch-row">
            <span className="diet-filter-switch-label">Can make now</span>
            <Switch
              checked={canMakeOnly}
              onCheckedChange={setCanMakeOnly}
              aria-label="Can make now"
            />
          </div>

          {allTags.length > 0 && (
            <div className="diet-tag-chips" role="group" aria-label="Filter recipes by tag">
              {allTags.map((tag) => {
                const isActive = activeTag?.toLowerCase() === tag.toLowerCase()
                return (
                  <Badge
                    key={tag}
                    variant="tag"
                    tone={isActive ? 'accent' : 'neutral'}
                    className={`diet-tag-chip${isActive ? ' is-active' : ''}`}
                    onClick={() => setActiveTag((prev) => (prev?.toLowerCase() === tag.toLowerCase() ? null : tag))}
                  >
                    {tag}
                  </Badge>
                )
              })}
            </div>
          )}
        </div>

        <div className="diet-list">
          {filteredRecipes.length === 0 ? (
            <div className="diet-list-empty">
              <span className="diet-muted">No matching recipes.</span>
            </div>
          ) : (
            filteredRecipes.map((recipe) => {
              const isSelected = mode !== 'create' && activeRecipe?.id === recipe.id
              const ready = canMakeMap.get(recipe.id) ?? false
              return (
                <button
                  key={recipe.id}
                  type="button"
                  className={`diet-list-row${isSelected ? ' is-active' : ''}`}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => handleSelectRow(recipe.id)}
                >
                  <div className="diet-recipe-row-top">
                    <span className="diet-recipe-row-title">{recipe.title}</span>
                    <StatusDot
                      tone={ready ? 'ok' : 'muted'}
                      title={ready ? 'Can make now' : 'Missing ingredients'}
                    />
                  </div>
                  <span className="diet-recipe-row-meta">{formatRecipeMacroLine(recipe)}</span>
                  <span className="diet-recipe-row-sub">
                    {recipe.ingredients.length} ingredient{recipe.ingredients.length === 1 ? '' : 's'}
                    {recipe.images.length > 0
                      ? ` · ${recipe.images.length} photo${recipe.images.length === 1 ? '' : 's'}`
                      : ''}
                  </span>
                </button>
              )
            })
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

        {mode === 'create' ? (
          <RecipeEditor
            recipe={null}
            rpcClient={rpcClient}
            containerRef={containerRef}
            onCancel={() => setMode('read')}
            onSaved={handleEditorSaved}
            onImagesChanged={onReload}
          />
        ) : !activeRecipe ? (
          <div className="diet-empty">
            <StateCard
              centered
              icon="book"
              title="Select a recipe"
              description="Choose a recipe from the list to inspect its ingredients, nutrition, and instructions."
            />
          </div>
        ) : mode === 'edit' ? (
          <RecipeEditor
            recipe={activeRecipe}
            rpcClient={rpcClient}
            containerRef={containerRef}
            onCancel={() => setMode('read')}
            onSaved={handleEditorSaved}
            onImagesChanged={onReload}
          />
        ) : (
          <>
            <div className="diet-detail-header diet-recipe-read-header">
              <div className="diet-recipe-title-block">
                <h2 className="diet-recipe-heading">{activeRecipe.title}</h2>
                <div className="diet-recipe-meta-line">
                  {activeRecipe.tags.map((tag) => (
                    <Badge key={tag} variant="tag" tone="neutral">
                      {tag}
                    </Badge>
                  ))}
                  {activeRecipe.prepMinutes !== undefined && (
                    <span className="diet-muted">Prep {activeRecipe.prepMinutes}m</span>
                  )}
                  {activeRecipe.cookMinutes !== undefined && (
                    <span className="diet-muted">Cook {activeRecipe.cookMinutes}m</span>
                  )}
                  {activeRecipe.servingsNote && (
                    <span className="diet-muted">{activeRecipe.servingsNote}</span>
                  )}
                </div>
              </div>

              <div className="diet-recipe-header-actions">
                <Menu
                  label="Add to Batch"
                  className="diet-menu-trigger"
                  disabled={busyBatchAdd}
                  align="right"
                  items={batchMenuItems}
                />
                <Button
                  variant="secondary"
                  icon="sparkles"
                  onClick={() => handleAskPi(activeRecipe)}
                >
                  Ask Pi
                </Button>
                <Button
                  variant="secondary"
                  icon="edit"
                  onClick={() => {
                    setActionError(null)
                    setMode('edit')
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="secondary"
                  icon="trash"
                  disabled={blockingBatches.length > 0}
                  title={
                    blockingBatches.length > 0
                      ? `Used in in-progress batch: ${blockingBatches.map((b) => b.batch.title).join(', ')}`
                      : undefined
                  }
                  onClick={() => setDeleteTarget(activeRecipe)}
                >
                  Delete
                </Button>
              </div>
            </div>

            <div className="diet-detail-body">
              {blockingBatches.length > 0 && (
                <Banner tone="info">
                  Delete disabled while used in in-progress batch
                  {blockingBatches.length === 1 ? '' : 'es'}:{' '}
                  {blockingBatches.map((b) => b.batch.title).join(', ')}.
                </Banner>
              )}

              <section className="diet-section">
                <div className="diet-section-head">
                  <h3 className="diet-section-title">Macros per Portion</h3>
                  <Badge tone={activeRecipe.macrosAutoCalculated ? 'accent' : 'neutral'}>
                    {activeRecipe.macrosAutoCalculated ? 'Auto' : 'Manual'}
                  </Badge>
                </div>
                <div className="diet-macro-strip">
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Protein</span>
                    <span className="diet-macro-cell-value">
                      {roundMacro(activeRecipe.macrosPerPortion.protein)}g
                    </span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Carbs</span>
                    <span className="diet-macro-cell-value">
                      {roundMacro(activeRecipe.macrosPerPortion.carbs)}g
                    </span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Fat</span>
                    <span className="diet-macro-cell-value">
                      {roundMacro(activeRecipe.macrosPerPortion.fat)}g
                    </span>
                  </div>
                  <div className="diet-macro-cell">
                    <span className="diet-macro-cell-label">Energy</span>
                    <span className="diet-macro-cell-value">
                      {computeKcal(activeRecipe.macrosPerPortion)} kcal
                    </span>
                  </div>
                </div>
              </section>

              <section className="diet-section">
                <div className="diet-section-head">
                  <h3 className="diet-section-title">Ingredients (1 portion)</h3>
                </div>
                {activeRecipe.ingredients.length === 0 ? (
                  <p className="diet-muted diet-recipe-empty-copy">No ingredients listed.</p>
                ) : (
                  <div className="diet-recipe-table-wrap">
                    <table className="diet-table">
                      <thead>
                        <tr>
                          <th>Ingredient</th>
                          <th>Amount</th>
                          <th>Stock</th>
                          {hasAnyAlternative && <th>Alternative</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {activeRecipe.ingredients.map((ing) => {
                          const primaryStock = getSpecStockInfo(ing.primary, inventory)
                          const altStock = ing.alternative
                            ? getSpecStockInfo(ing.alternative, inventory)
                            : null
                          return (
                            <tr key={ing.id}>
                              <td>
                                <div className="diet-item-cell">
                                  <div className="diet-item-head">
                                    <span className="diet-item-label">{ing.primary.label}</span>
                                    {ing.primary.brand && (
                                      <span className="diet-item-brand">{ing.primary.brand}</span>
                                    )}
                                  </div>
                                  {ing.notes && <span className="diet-item-notes">{ing.notes}</span>}
                                </div>
                              </td>
                              <td className="diet-tabular">
                                {roundQuantity(ing.primary.quantity)} {ing.primary.unit}
                              </td>
                              <td>
                                <div className="diet-stock-badge-cell">
                                  <Badge tone={primaryStock.tone}>{primaryStock.label}</Badge>
                                  {primaryStock.detail && (
                                    <span className="diet-stock-detail">{primaryStock.detail}</span>
                                  )}
                                </div>
                              </td>
                              {hasAnyAlternative && (
                                <td>
                                  {ing.alternative && altStock ? (
                                    <div className="diet-alt-cell">
                                      <span className="diet-alt-name">
                                        {ing.alternative.label}
                                        {ing.alternative.brand ? ` (${ing.alternative.brand})` : ''}{' '}
                                        <span className="diet-muted diet-tabular">
                                          {roundQuantity(ing.alternative.quantity)}{' '}
                                          {ing.alternative.unit}
                                        </span>
                                      </span>
                                      <div className="diet-stock-badge-cell">
                                        <Badge tone={altStock.tone}>{altStock.label}</Badge>
                                        {altStock.detail && (
                                          <span className="diet-stock-detail">{altStock.detail}</span>
                                        )}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="diet-muted">—</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="diet-section">
                <div className="diet-section-head">
                  <h3 className="diet-section-title">Instructions</h3>
                </div>
                {activeRecipe.instructions.trim().length === 0 ? (
                  <p className="diet-muted diet-recipe-empty-copy">No instructions yet.</p>
                ) : (
                  <MarkdownBody
                    recipeId={activeRecipe.id}
                    markdown={activeRecipe.instructions}
                    rpcClient={rpcClient}
                    onOpenExternal={onOpenExternal}
                    cacheKey={`${activeRecipe.updatedAt}:${externalChangeTick}:${activeRecipe.images.join('|')}`}
                    containerRef={containerRef}
                    isActive={isActive}
                  />
                )}
              </section>
            </div>
          </>
        )}
      </section>

      {isActive && deleteTarget && (
        <ConfirmDialog
          request={{
            title: 'Delete recipe?',
            detail: `Remove "${deleteTarget.title}" and its attached photos from your cookbook?`,
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => void handleConfirmDelete(confirmed)}
        />
      )}
    </div>
  )
}
