import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import {
  Banner,
  Button,
  SegmentedControl,
  StateCard
} from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import type {
  DietNavigationPayload,
  DietSnapshot,
  DietTab,
  WorkspaceExtensionContext
} from '../shared/types'
import { InventoryView } from './components/InventoryView'
import { isWorkspaceInert } from './components/InventoryItemDialog'
import { createDietRpcClient } from './rpc-client'

const EMPTY_SNAPSHOT: DietSnapshot = {
  inventory: [],
  recipes: [],
  batches: []
}

const VALID_TABS = new Set<DietTab>(['inventory', 'cookbook', 'batches'])

export interface DietCreateSignal {
  tab: DietTab
  seq: number
}

export interface DietAppProps {
  ctx: WorkspaceExtensionContext
}

export function DietApp({ ctx }: DietAppProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const reloadSeqRef = useRef(0)

  const rpcClient = useMemo(() => createDietRpcClient(ctx.rpc), [ctx.rpc])

  const [tab, setTab] = useState<DietTab>('inventory')
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null)
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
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
        batchId: selectedBatchId
      })
      .catch(() => {})
  }, [rpcClient, tab, selectedRecipeId, selectedBatchId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isWorkspaceInert(containerRef.current)) return
      if (event.key === 'Escape' && inventoryAddOpen) {
        event.preventDefault()
        setInventoryAddOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [inventoryAddOpen])

  const tabOptions = useMemo(
    () => [
      { value: 'inventory' as const, label: `Inventory (${snapshot.inventory.length})` },
      { value: 'cookbook' as const, label: `Cookbook (${snapshot.recipes.length})` },
      { value: 'batches' as const, label: `Batches (${snapshot.batches.length})` }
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
    tab === 'inventory' ? 'Add Item' : tab === 'cookbook' ? 'New Recipe' : 'New Batch'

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

  // Retain shared state references cleanly for Tasks 8 (Cookbook) and 9 (Batches).
  void externalChangeTick
  void createSignal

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

      <main className="diet-body">
        {tab === 'inventory' ? (
          <InventoryView
            items={snapshot.inventory}
            loading={loading}
            addOpen={inventoryAddOpen}
            onAddOpenChange={setInventoryAddOpen}
            rpcClient={rpcClient}
            onMutated={reloadSnapshot}
            onAskPi={handleAskPiInventory}
            containerRef={containerRef}
          />
        ) : tab === 'cookbook' ? (
          <div className="diet-placeholder">
            <StateCard
              centered
              icon="book"
              title="Cookbook"
              description={`${snapshot.recipes.length} saved recipe${snapshot.recipes.length === 1 ? '' : 's'}. Browse recipes, nutrition per portion, and ingredient alternatives.`}
            />
          </div>
        ) : (
          <div className="diet-placeholder">
            <StateCard
              centered
              icon="clipboard"
              title="Batches"
              description={`${snapshot.batches.length} cooking batch${snapshot.batches.length === 1 ? '' : 'es'}. Plan meals, review grocery shortfalls, and complete prep logs.`}
            />
          </div>
        )}
      </main>
    </div>
  )
}
