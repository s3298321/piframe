import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import {
  Banner,
  Button,
  SegmentedControl
} from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import type {
  DietNavigationPayload,
  DietSnapshot,
  DietTab,
  WorkspaceExtensionContext
} from '../shared/types'
import { formatLocalDate, isValidCalendarDate } from '../shared/regime-calc'
import { BatchesView } from './components/BatchesView'
import { CookbookView } from './components/CookbookView'
import { InventoryView } from './components/InventoryView'
import { RegimeView } from './components/RegimeView'
import { createDietRpcClient } from './rpc-client'

const EMPTY_USAGE = {}
const EMPTY_DATES: string[] = []
const EMPTY_SNAPSHOT: DietSnapshot = {
  inventory: [],
  recipes: [],
  batches: [],
  batchPortionUsage: EMPTY_USAGE,
  regimeDates: EMPTY_DATES
}

const VALID_TABS = new Set<DietTab>(['inventory', 'cookbook', 'batches', 'regime'])

export interface DietCreateSignal {
  tab: DietTab
  seq: number
}

export interface DietAppProps {
  ctx: WorkspaceExtensionContext
}

export function DietApp({ ctx }: DietAppProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const inventoryPaneRef = useRef<HTMLDivElement | null>(null)
  const cookbookPaneRef = useRef<HTMLDivElement | null>(null)
  const batchesPaneRef = useRef<HTMLDivElement | null>(null)
  const regimePaneRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const reloadSeqRef = useRef(0)

  const rpcClient = useMemo(() => createDietRpcClient(ctx.rpc), [ctx.rpc])

  const [tab, setTab] = useState<DietTab>('inventory')
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null)
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
  const [selectedRegimeDate, setSelectedRegimeDate] = useState<string>(() => formatLocalDate())
  const [snapshot, setSnapshot] = useState<DietSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [externalChangeTick, setExternalChangeTick] = useState(0)
  const [inventoryAddOpen, setInventoryAddOpen] = useState(false)
  const [createSignal, setCreateSignal] = useState<DietCreateSignal>({
    tab: 'inventory',
    seq: 0
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reloadSnapshot = useCallback(async (): Promise<void> => {
    const seq = ++reloadSeqRef.current
    try {
      const next = await rpcClient.getSnapshot()
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setSnapshot(next)
      setLoadError(null)
      setLoading(false)
    } catch (err) {
      if (!mountedRef.current || seq !== reloadSeqRef.current) return
      setLoadError(err instanceof Error ? err.message : String(err))
      setLoading(false)
    }
  }, [rpcClient])

  useEffect(() => {
    void reloadSnapshot()
  }, [reloadSnapshot])

  useEffect(() => {
    return rpcClient.onChanged(() => {
      if (!mountedRef.current) return
      setExternalChangeTick((prev) => prev + 1)
      void reloadSnapshot()
    })
  }, [rpcClient, reloadSnapshot])

  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: (payload?: DietNavigationPayload) => {
        if (payload?.tab !== undefined && !VALID_TABS.has(payload.tab)) {
          return {
            ok: false,
            error: `Invalid diet tab "${String(payload.tab)}".`
          }
        }
        let nextTab = payload?.tab
        if (payload?.recipeId !== undefined) {
          setSelectedRecipeId(payload.recipeId ?? null)
          if (!nextTab && payload.recipeId) nextTab = 'cookbook'
        }
        if (payload?.batchId !== undefined) {
          setSelectedBatchId(payload.batchId ?? null)
          if (!nextTab && payload.batchId) nextTab = 'batches'
        }
        if (payload?.date !== undefined) {
          if (!isValidCalendarDate(payload.date)) {
            return {
              ok: false,
              error: `Invalid regime date "${String(payload.date)}".`
            }
          }
          setSelectedRegimeDate(payload.date)
          if (!nextTab) nextTab = 'regime'
        }
        if (nextTab) {
          setTab(nextTab)
          if (nextTab !== 'inventory') {
            setInventoryAddOpen(false)
          }
        }
        void reloadSnapshot()
        return { ok: true }
      }
    }))
  }, [ctx.navigation, reloadSnapshot])

  useEffect(() => {
    void rpcClient
      .setActiveContext({
        tab,
        recipeId: selectedRecipeId,
        batchId: selectedBatchId,
        regimeDate: tab === 'regime' ? selectedRegimeDate : null
      })
      .catch(() => {})
  }, [rpcClient, tab, selectedRecipeId, selectedBatchId, selectedRegimeDate])

  useLayoutEffect(() => {
    const panes: Array<[HTMLDivElement | null, DietTab]> = [
      [inventoryPaneRef.current, 'inventory'],
      [cookbookPaneRef.current, 'cookbook'],
      [batchesPaneRef.current, 'batches'],
      [regimePaneRef.current, 'regime']
    ]
    for (const [el, paneTab] of panes) {
      if (!el) continue
      if (tab === paneTab) {
        el.removeAttribute('inert')
      } else {
        el.setAttribute('inert', '')
      }
    }
  }, [tab])

  const tabOptions = useMemo(
    () => [
      { value: 'inventory' as const, label: `Inventory (${snapshot.inventory.length})` },
      { value: 'cookbook' as const, label: `Cookbook (${snapshot.recipes.length})` },
      { value: 'batches' as const, label: `Batches (${snapshot.batches.length})` },
      { value: 'regime' as const, label: 'Regime' }
    ],
    [snapshot.inventory.length, snapshot.recipes.length, snapshot.batches.length]
  )

  const handlePrimaryCta = (): void => {
    if (tab === 'inventory') {
      setInventoryAddOpen(true)
      return
    }
    setCreateSignal((prev) => ({ tab, seq: prev.seq + 1 }))
  }

  const primaryCtaLabel =
    tab === 'inventory'
      ? 'Add Item'
      : tab === 'cookbook'
        ? 'New Recipe'
        : tab === 'batches'
          ? 'New Batch'
          : 'Add Entry'

  const handleAskPiInventory = (): void => {
    ctx.chat.askAbout({
      text: 'Help me populate and organize my kitchen inventory with realistic macro estimates.',
      source: 'extension',
      meta: {
        label: 'Diet Inventory',
        context:
          'Workspace: piframe-diet (Inventory tab). Use diet_list_inventory, diet_add_inventory_item, and diet_restock_inventory_item to inspect or update kitchen stock.'
      }
    })
  }

  const handleAddRecipeToBatch = useCallback(
    async (recipeId: string, existingBatchId?: string): Promise<void> => {
      if (existingBatchId) {
        const updated = await rpcClient.updateBatch(existingBatchId, {
          addDishes: [{ recipeId, portions: 1 }]
        })
        await reloadSnapshot()
        setSelectedBatchId(updated.batch.id)
        setTab('batches')
        return
      }
      const recipe = snapshot.recipes.find((r) => r.id === recipeId)
      const created = await rpcClient.createBatch({
        title: recipe ? `${recipe.title} Batch` : 'New Batch',
        dishes: [{ recipeId, portions: 1 }]
      })
      await reloadSnapshot()
      setSelectedBatchId(created.batch.id)
      setTab('batches')
    },
    [rpcClient, reloadSnapshot, snapshot.recipes]
  )

  return (
    <div ref={containerRef} className="diet-root" data-diet-tab={tab}>
      <header className="diet-header">
        <div className="diet-header-left">
          <h1 className="diet-title">Diet</h1>
        </div>

        <SegmentedControl
          value={tab}
          options={tabOptions}
          onChange={setTab}
          ariaLabel="Diet sections"
          className="diet-header-tabs"
        />

        <div className="diet-header-actions">
          <Button variant="primary" icon="plus" onClick={handlePrimaryCta}>
            {primaryCtaLabel}
          </Button>
        </div>
      </header>

      {loadError && (
        <div className="diet-banner-wrap">
          <Banner
            tone="err"
            variant="bar"
            actions={
              <Button variant="secondary" size="sm" onClick={() => void reloadSnapshot()}>
                Retry
              </Button>
            }
          >
            Failed to load Diet data: {loadError}
          </Banner>
        </div>
      )}

      <main className="diet-body diet-main">
        <div
          ref={inventoryPaneRef}
          className={`diet-tab-pane${tab !== 'inventory' ? ' diet-tab-pane--parked' : ''}`}
          data-diet-pane="inventory"
          aria-hidden={tab !== 'inventory' ? true : undefined}
        >
          <InventoryView
            isActive={tab === 'inventory'}
            items={snapshot.inventory}
            loading={loading}
            addOpen={inventoryAddOpen}
            onAddOpenChange={setInventoryAddOpen}
            rpcClient={rpcClient}
            onMutated={reloadSnapshot}
            onAskPi={handleAskPiInventory}
            containerRef={inventoryPaneRef}
          />
        </div>
        <div
          ref={cookbookPaneRef}
          className={`diet-tab-pane${tab !== 'cookbook' ? ' diet-tab-pane--parked' : ''}`}
          data-diet-pane="cookbook"
          aria-hidden={tab !== 'cookbook' ? true : undefined}
        >
          <CookbookView
            isActive={tab === 'cookbook'}
            recipes={snapshot.recipes}
            inventory={snapshot.inventory}
            batches={snapshot.batches}
            loading={loading}
            selectedRecipeId={selectedRecipeId}
            onSelectRecipe={setSelectedRecipeId}
            onAddRecipeToBatch={handleAddRecipeToBatch}
            createSignal={createSignal}
            rpcClient={rpcClient}
            onReload={reloadSnapshot}
            onAskAbout={(quote) => ctx.chat.askAbout(quote)}
            onOpenExternal={ctx.onOpenExternal}
            externalChangeTick={externalChangeTick}
            containerRef={cookbookPaneRef}
          />
        </div>
        <div
          ref={batchesPaneRef}
          className={`diet-tab-pane${tab !== 'batches' ? ' diet-tab-pane--parked' : ''}`}
          data-diet-pane="batches"
          aria-hidden={tab !== 'batches' ? true : undefined}
        >
          <BatchesView
            isActive={tab === 'batches'}
            batches={snapshot.batches}
            recipes={snapshot.recipes}
            inventory={snapshot.inventory}
            batchPortionUsage={snapshot.batchPortionUsage ?? EMPTY_USAGE}
            loading={loading}
            selectedBatchId={selectedBatchId}
            onSelectBatch={setSelectedBatchId}
            onOpenRecipe={(recipeId) => {
              setSelectedRecipeId(recipeId)
              setTab('cookbook')
            }}
            createSignal={createSignal}
            rpcClient={rpcClient}
            onReload={reloadSnapshot}
            onAskAbout={(quote) => ctx.chat.askAbout(quote)}
            containerRef={batchesPaneRef}
          />
        </div>
        <div
          ref={regimePaneRef}
          className={`diet-tab-pane${tab !== 'regime' ? ' diet-tab-pane--parked' : ''}`}
          data-diet-pane="regime"
          aria-hidden={tab !== 'regime' ? true : undefined}
        >
          <RegimeView
            isActive={tab === 'regime'}
            selectedDate={selectedRegimeDate}
            onSelectDate={setSelectedRegimeDate}
            onOpenRecipe={(recipeId) => {
              setSelectedRecipeId(recipeId)
              setTab('cookbook')
            }}
            onOpenBatch={(batchId) => {
              setSelectedBatchId(batchId)
              setTab('batches')
            }}
            batches={snapshot.batches}
            recipes={snapshot.recipes}
            inventory={snapshot.inventory}
            batchPortionUsage={snapshot.batchPortionUsage ?? EMPTY_USAGE}
            regimeDates={snapshot.regimeDates ?? EMPTY_DATES}
            externalChangeTick={externalChangeTick}
            createSignal={createSignal}
            rpcClient={rpcClient}
            onMutated={reloadSnapshot}
            onAskAbout={(quote) => ctx.chat.askAbout(quote)}
            containerRef={regimePaneRef}
          />
        </div>
      </main>
    </div>
  )
}
