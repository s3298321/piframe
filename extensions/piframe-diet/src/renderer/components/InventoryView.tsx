import {
  useEffect,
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
  Field,
  IconButton,
  Input,
  LoadingState,
  Popover,
  SearchInput,
  SegmentedControl,
  Select,
  StateCard
} from '@piframe/ui/react'
import type {
  AddInventoryItemInput,
  InventoryItem,
  UpdateInventoryItemInput
} from '../../shared/types'
import {
  computeKcal,
  getUnitFamily,
  normalizeUnit,
  roundMacro,
  roundQuantity,
  scaleMacros
} from '../../shared/units'
import type { DietRpcClient } from '../rpc-client'
import { InventoryItemDialog, isWorkspaceInert } from './InventoryItemDialog'

type StockFilter = 'all' | 'in_stock' | 'out_of_stock'
type InventorySort = 'label' | 'updated' | 'protein'

const STOCK_FILTER_OPTIONS = [
  { value: 'all' as const, label: 'All' },
  { value: 'in_stock' as const, label: 'In Stock' },
  { value: 'out_of_stock' as const, label: 'Out of Stock' }
]

function getQuickStep(unit: string): number {
  const norm = normalizeUnit(unit)
  if (norm === 'g' || norm === 'ml' || norm === 'mg') return 100
  if (norm === 'kg' || norm === 'l') return 0.5
  return 1
}

function getProteinSortValue(item: InventoryItem): number {
  const info = getUnitFamily(item.macroBasis.unit)
  if (info.family === 'mass') {
    const scaled = scaleMacros(100, 'g', item.macros, item.macroBasis)
    if (scaled) return scaled.protein
  }
  if (info.family === 'volume') {
    const scaled = scaleMacros(100, 'ml', item.macros, item.macroBasis)
    if (scaled) return scaled.protein
  }
  return item.macroBasis.amount > 0 ? item.macros.protein / item.macroBasis.amount : 0
}

function formatMacroSummary(item: InventoryItem): string {
  const p = roundMacro(item.macros.protein)
  const c = roundMacro(item.macros.carbs)
  const f = roundMacro(item.macros.fat)
  const kcal = computeKcal(item.macros)
  return `${p}g P · ${c}g C · ${f}g F · ${kcal} kcal`
}

interface RestockPopoverProps {
  item: InventoryItem
  anchorRef: RefObject<HTMLButtonElement | null>
  containerRef: RefObject<HTMLDivElement | null>
  rpcClient: DietRpcClient
  onClose: () => void
  onMutated: () => Promise<void>
}

function RestockPopover({
  item,
  anchorRef,
  containerRef,
  rpcClient,
  onClose,
  onMutated
}: RestockPopoverProps): JSX.Element {
  const [qty, setQty] = useState(String(getQuickStep(item.unit)))
  const [unit, setUnit] = useState(item.unit)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const handleClose = (): void => {
    if (saving) return
    if (isWorkspaceInert(containerRef.current)) return
    onClose()
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    const parsedQty = Number(qty)
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setError('Enter a quantity greater than 0.')
      return
    }
    const trimmedUnit = unit.trim()
    if (!trimmedUnit) {
      setError('Unit is required.')
      return
    }

    setError(null)
    setSaving(true)
    try {
      await rpcClient.restockInventoryItem({
        id: item.id,
        quantity: roundQuantity(parsedQty),
        unit: normalizeUnit(trimmedUnit)
      })
      onClose()
      await onMutated()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Popover
      open
      anchorRef={anchorRef}
      align="right"
      ariaLabel="Restock item"
      className="diet-popover"
      onClose={handleClose}
    >
      <h3 className="diet-popover-title">Restock {item.label}</h3>
      <p className="diet-popover-sub">
        Current: {roundQuantity(item.quantity)} {item.unit}
      </p>
      {error && <Banner tone="err">{error}</Banner>}
      <form className="diet-popover-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="diet-popover-fields">
          <Field label="Add qty">
            <Input
              name="restockQuantity"
              type="number"
              min="0.001"
              step="any"
              controlSize="sm"
              value={qty}
              autoFocus
              onChange={(e) => setQty(e.target.value)}
            />
          </Field>
          <Field label="Unit">
            <Input
              name="restockUnit"
              controlSize="sm"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
            />
          </Field>
        </div>
        <div className="diet-popover-actions">
          <Button variant="secondary" size="sm" disabled={saving} onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={saving}>
            {saving ? 'Adding…' : 'Restock'}
          </Button>
        </div>
      </form>
    </Popover>
  )
}

export interface InventoryViewProps {
  items: InventoryItem[]
  loading: boolean
  addOpen: boolean
  onAddOpenChange: (open: boolean) => void
  rpcClient: DietRpcClient
  onMutated: () => Promise<void>
  onAskPi: () => void
  containerRef: RefObject<HTMLDivElement | null>
  isActive?: boolean
}

export function InventoryView({
  items,
  loading,
  addOpen,
  onAddOpenChange,
  rpcClient,
  onMutated,
  onAskPi,
  containerRef,
  isActive = true
}: InventoryViewProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [stockFilter, setStockFilter] = useState<StockFilter>('all')
  const [sort, setSort] = useState<InventorySort>('label')
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null)
  const [restockItemId, setRestockItemId] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const busyIdsRef = useRef<Set<string>>(new Set())
  const [actionError, setActionError] = useState<string | null>(null)
  const restockAnchorRefs = useRef(new Map<string, HTMLButtonElement | null>())
  const activeRestockAnchorRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!isActive) {
      setRestockItemId(null)
      setDeleteTarget(null)
    }
  }, [isActive])

  const markBusy = (id: string): boolean => {
    if (busyIdsRef.current.has(id)) return false
    busyIdsRef.current.add(id)
    setBusyIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    return true
  }

  const clearBusy = (id: string): void => {
    busyIdsRef.current.delete(id)
    setBusyIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = items.filter((item) => {
      if (stockFilter === 'in_stock' && item.quantity <= 0) return false
      if (stockFilter === 'out_of_stock' && item.quantity > 0) return false
      if (!q) return true
      return (
        item.label.toLowerCase().includes(q) ||
        item.brand.toLowerCase().includes(q) ||
        (item.notes ?? '').toLowerCase().includes(q)
      )
    })

    const sorted = [...matches]
    sorted.sort((a, b) => {
      if (sort === 'updated') {
        const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        if (diff !== 0) return diff
        return a.label.localeCompare(b.label)
      }
      if (sort === 'protein') {
        const diff = getProteinSortValue(b) - getProteinSortValue(a)
        if (Math.abs(diff) > 1e-6) return diff
        return a.label.localeCompare(b.label)
      }
      return a.label.localeCompare(b.label) || a.brand.localeCompare(b.brand)
    })
    return sorted
  }, [items, query, stockFilter, sort])

  const activeRestockItem = restockItemId
    ? items.find((item) => item.id === restockItemId) ?? null
    : null

  const dialogOpen = addOpen || editingItem !== null

  const handleCloseDialog = (): void => {
    onAddOpenChange(false)
    setEditingItem(null)
  }

  const handleSaveCreate = async (input: AddInventoryItemInput): Promise<void> => {
    await rpcClient.addInventoryItem(input)
    await onMutated()
  }

  const handleSaveUpdate = async (id: string, patch: UpdateInventoryItemInput): Promise<void> => {
    await rpcClient.updateInventoryItem(id, patch)
    await onMutated()
  }

  const handleAdjustQuantity = async (item: InventoryItem, delta: number): Promise<void> => {
    const nextQty = roundQuantity(Math.max(0, item.quantity + delta))
    if (nextQty === item.quantity) return
    if (!markBusy(item.id)) return
    setActionError(null)
    try {
      await rpcClient.updateInventoryItem(item.id, { quantity: nextQty })
      await onMutated()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      clearBusy(item.id)
    }
  }

  const handleConfirmDelete = async (confirmed: boolean): Promise<void> => {
    const target = deleteTarget
    if (!confirmed) {
      if (isWorkspaceInert(containerRef.current)) return
      setDeleteTarget(null)
      return
    }
    setDeleteTarget(null)
    if (!target) return
    if (!markBusy(target.id)) return
    setActionError(null)
    try {
      await rpcClient.deleteInventoryItem(target.id)
      await onMutated()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      clearBusy(target.id)
    }
  }

  return (
    <div className="diet-inventory">
      <div className="diet-toolbar">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          placeholder="Search inventory…"
          aria-label="Search inventory"
          wrapperClassName="diet-toolbar-search"
        />

        <SegmentedControl
          value={stockFilter}
          options={STOCK_FILTER_OPTIONS}
          onChange={setStockFilter}
          ariaLabel="Filter inventory by stock"
          className="diet-toolbar-filter"
        />

        <Select
          value={sort}
          aria-label="Sort inventory"
          className="diet-toolbar-sort"
          onChange={(e) => setSort(e.target.value as InventorySort)}
        >
          <option value="label">Label A–Z</option>
          <option value="updated">Recently Updated</option>
          <option value="protein">Highest Protein</option>
        </Select>
      </div>

      {actionError && (
        <div className="diet-banner-wrap">
          <Banner tone="err" onDismiss={() => setActionError(null)}>
            {actionError}
          </Banner>
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="diet-empty">
          <LoadingState label="Loading inventory…" />
        </div>
      ) : items.length === 0 ? (
        <div className="diet-empty">
          <StateCard
            centered
            icon="table"
            title="Your kitchen inventory is empty"
            description="Track ingredients with stock quantities and nutrition per reference basis, or ask Pi to populate what you have on hand."
            actions={
              <>
                <Button variant="primary" icon="plus" onClick={() => onAddOpenChange(true)}>
                  Add Item
                </Button>
                <Button variant="secondary" icon="sparkles" onClick={onAskPi}>
                  Ask Pi
                </Button>
              </>
            }
          />
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="diet-empty">
          <StateCard
            centered
            icon="search"
            title="No matching inventory items"
            description="Try a different search query or clear the stock filter."
            actions={
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery('')
                  setStockFilter('all')
                }}
              >
                Clear Filters
              </Button>
            }
          />
        </div>
      ) : (
        <div className="diet-inventory-scroll">
          <table className="diet-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Stock</th>
                <th>Macros</th>
                <th className="diet-table-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const isZero = item.quantity <= 0
                const step = getQuickStep(item.unit)
                const isBusy = busyIds.has(item.id)
                return (
                  <tr key={item.id} className={isZero ? 'is-out-of-stock' : undefined}>
                    <td>
                      <div className="diet-item-cell">
                        <div className="diet-item-head">
                          <span className="diet-item-label">{item.label}</span>
                          {item.brand && <span className="diet-item-brand">{item.brand}</span>}
                        </div>
                        {item.notes && <span className="diet-item-notes">{item.notes}</span>}
                      </div>
                    </td>
                    <td>
                      <div className="diet-stock-cell">
                        <div className="diet-stock-stepper">
                          <IconButton
                            icon="minus"
                            variant="secondary"
                            size="sm"
                            aria-label={`Decrease ${item.label}`}
                            disabled={isBusy || isZero}
                            onClick={() => void handleAdjustQuantity(item, -step)}
                          />
                          <span className="diet-stock-value">
                            {isZero ? (
                              <Badge tone="neutral" className="diet-stock-zero-badge">
                                0 {item.unit}
                              </Badge>
                            ) : (
                              <span>
                                {roundQuantity(item.quantity)} {item.unit}
                              </span>
                            )}
                          </span>
                          <IconButton
                            icon="plus"
                            variant="secondary"
                            size="sm"
                            aria-label={`Increase ${item.label}`}
                            disabled={isBusy}
                            onClick={() => void handleAdjustQuantity(item, step)}
                          />
                        </div>
                        {isZero && (
                          <Badge tone="warn" className="diet-stock-zero-badge">
                            Out of stock
                          </Badge>
                        )}
                        <Button
                          ref={(el) => {
                            restockAnchorRefs.current.set(item.id, el)
                          }}
                          variant="secondary"
                          size="sm"
                          aria-label={`Restock ${item.label}`}
                          disabled={isBusy}
                          onClick={() => {
                            activeRestockAnchorRef.current =
                              restockAnchorRefs.current.get(item.id) ?? null
                            setRestockItemId((prev) => (prev === item.id ? null : item.id))
                          }}
                        >
                          Restock
                        </Button>
                      </div>
                    </td>
                    <td>
                      <div className="diet-macros-summary">
                        {formatMacroSummary(item)}{' '}
                        <span className="diet-macros-basis">
                          / {roundQuantity(item.macroBasis.amount)} {item.macroBasis.unit}
                        </span>
                      </div>
                    </td>
                    <td className="diet-table-col-actions">
                      <div className="diet-row-actions">
                        <IconButton
                          icon="edit"
                          size="sm"
                          aria-label={`Edit ${item.label}`}
                          tooltip="Edit"
                          disabled={isBusy}
                          onClick={() => {
                            onAddOpenChange(false)
                            setEditingItem(item)
                          }}
                        />
                        <IconButton
                          icon="trash"
                          size="sm"
                          aria-label={`Delete ${item.label}`}
                          tooltip="Delete"
                          disabled={isBusy}
                          onClick={() => setDeleteTarget(item)}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {isActive && activeRestockItem && (
        <RestockPopover
          key={activeRestockItem.id}
          item={activeRestockItem}
          anchorRef={activeRestockAnchorRef}
          containerRef={containerRef}
          rpcClient={rpcClient}
          onClose={() => setRestockItemId(null)}
          onMutated={onMutated}
        />
      )}

      <InventoryItemDialog
        open={isActive && dialogOpen}
        item={editingItem}
        containerRef={containerRef}
        onClose={handleCloseDialog}
        onSaveCreate={handleSaveCreate}
        onSaveUpdate={handleSaveUpdate}
      />

      {isActive && deleteTarget && (
        <ConfirmDialog
          request={{
            title: 'Delete inventory item?',
            detail: `Remove "${deleteTarget.label}"${deleteTarget.brand ? ` (${deleteTarget.brand})` : ''} from your inventory?`,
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
