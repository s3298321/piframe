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
  DatePicker,
  PillBar,
  type IconName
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
import { DietSheetModal, type DietSheetKind } from './components/DietSheetModal'
import { InventoryView } from './components/InventoryView'
import { RegimeView } from './components/RegimeView'
import { captureElementOrigin, type PopupOrigin } from './popup-motion'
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
  const headerRef = useRef<HTMLElement | null>(null)
  const regimePaneRef = useRef<HTMLDivElement | null>(null)
  const inventoryPaneRef = useRef<HTMLDivElement | null>(null)
  const cookbookPaneRef = useRef<HTMLDivElement | null>(null)
  const batchesPaneRef = useRef<HTMLDivElement | null>(null)
  const inventoryBtnRef = useRef<HTMLButtonElement | null>(null)
  const cookbookBtnRef = useRef<HTMLButtonElement | null>(null)
  const batchesBtnRef = useRef<HTMLButtonElement | null>(null)
  const mountedRef = useRef(true)
  const reloadSeqRef = useRef(0)

  const rpcClient = useMemo(() => createDietRpcClient(ctx.rpc), [ctx.rpc])

  const [openSheet, setOpenSheet] = useState<DietSheetKind | null>(null)
  const [sheetOrigin, setSheetOrigin] = useState<PopupOrigin | null>(null)
  const [sheetOpenSeq, setSheetOpenSeq] = useState(0)
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null)
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
  const [selectedRegimeDate, setSelectedRegimeDate] = useState<string>(() => formatLocalDate())
  const [scrollToDateSeq, setScrollToDateSeq] = useState(0)
  const [snapshot, setSnapshot] = useState<DietSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [externalChangeTick, setExternalChangeTick] = useState(0)
  const [inventoryAddOpen, setInventoryAddOpen] = useState(false)
  const [createSignal, setCreateSignal] = useState<DietCreateSignal>({
    tab: 'regime',
    seq: 0
  })

  const todayIso = formatLocalDate()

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

  const getTriggerForSheet = useCallback((kind: DietSheetKind): HTMLButtonElement | null => {
    if (kind === 'inventory') return inventoryBtnRef.current
    if (kind === 'cookbook') return cookbookBtnRef.current
    return batchesBtnRef.current
  }, [])

  const openSheetFrom = useCallback(
    (kind: DietSheetKind, triggerEl?: HTMLElement | null): void => {
      const sourceEl = triggerEl ?? getTriggerForSheet(kind)
      setSheetOrigin(captureElementOrigin(sourceEl))
      setOpenSheet(kind)
      setSheetOpenSeq((n) => n + 1)
      if (kind !== 'inventory') {
        setInventoryAddOpen(false)
      }
    },
    [getTriggerForSheet]
  )

  const closeSheet = useCallback((): void => {
    setOpenSheet(null)
    setInventoryAddOpen(false)
  }, [])

  const handleJumpToDate = useCallback((date: string): void => {
    setSelectedRegimeDate(date)
    setScrollToDateSeq((n) => n + 1)
  }, [])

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
          setScrollToDateSeq((n) => n + 1)
          if (!nextTab) nextTab = 'regime'
        }
        if (nextTab === 'regime') {
          closeSheet()
        } else if (nextTab === 'inventory' || nextTab === 'cookbook' || nextTab === 'batches') {
          openSheetFrom(nextTab)
        }
        void reloadSnapshot()
        return { ok: true }
      }
    }))
  }, [ctx.navigation, reloadSnapshot, openSheetFrom, closeSheet])

  const activeTab: DietTab = openSheet ?? 'regime'

  useEffect(() => {
    void rpcClient
      .setActiveContext({
        tab: activeTab,
        recipeId: openSheet === 'cookbook' ? selectedRecipeId : null,
        batchId: openSheet === 'batches' ? selectedBatchId : null,
        regimeDate: selectedRegimeDate
      })
      .catch(() => {})
  }, [rpcClient, activeTab, openSheet, selectedRecipeId, selectedBatchId, selectedRegimeDate])

  useLayoutEffect(() => {
    const backgroundRegions: Array<HTMLElement | null> = [
      headerRef.current,
      regimePaneRef.current
    ]
    const sheetOpen = openSheet !== null
    for (const el of backgroundRegions) {
      if (!el) continue
      const htmlEl = el as HTMLElement & { inert?: boolean }
      htmlEl.inert = sheetOpen
      if (sheetOpen) {
        el.setAttribute('inert', '')
      } else {
        el.removeAttribute('inert')
      }
    }

    const panes: Array<[HTMLDivElement | null, DietSheetKind]> = [
      [inventoryPaneRef.current, 'inventory'],
      [cookbookPaneRef.current, 'cookbook'],
      [batchesPaneRef.current, 'batches']
    ]
    for (const [el, kind] of panes) {
      if (!el) continue
      const htmlEl = el as HTMLElement & { inert?: boolean }
      const isActivePane = openSheet === kind
      htmlEl.inert = !isActivePane
      if (isActivePane) {
        el.removeAttribute('inert')
      } else {
        el.setAttribute('inert', '')
      }
    }
  }, [openSheet])

  const activeBatchCount = useMemo(
    () => snapshot.batches.filter((b) => b.batch.status === 'in_progress').length,
    [snapshot.batches]
  )

  const sheetTitle = useMemo(() => {
    if (openSheet === 'inventory') return `Inventory (${snapshot.inventory.length})`
    if (openSheet === 'cookbook') return `Cookbook (${snapshot.recipes.length})`
    if (openSheet === 'batches') return `Batches (${snapshot.batches.length})`
    return ''
  }, [openSheet, snapshot.inventory.length, snapshot.recipes.length, snapshot.batches.length])

  const sheetPrimaryAction = useMemo(():
    | { label: string; icon?: IconName; onClick: () => void }
    | undefined => {
    if (openSheet === 'inventory') {
      return {
        label: 'Add Item',
        icon: 'plus',
        onClick: () => setInventoryAddOpen(true)
      }
    }
    if (openSheet === 'cookbook') {
      return {
        label: 'New Recipe',
        icon: 'plus',
        onClick: () => setCreateSignal((prev) => ({ tab: 'cookbook', seq: prev.seq + 1 }))
      }
    }
    if (openSheet === 'batches') {
      return {
        label: 'New Batch',
        icon: 'plus',
        onClick: () => setCreateSignal((prev) => ({ tab: 'batches', seq: prev.seq + 1 }))
      }
    }
    return undefined
  }, [openSheet])

  return (
    <div ref={containerRef} className="diet-root" data-diet-tab={activeTab}>
      <header
        ref={headerRef}
        className="diet-header"
        aria-hidden={openSheet !== null ? true : undefined}
      >
        <div className="diet-header-left">
          <PillBar className="diet-header-nav-pill" ariaLabel="Date navigation">
            <Button
              variant="ghost"
              onClick={() => handleJumpToDate(todayIso)}
            >
              Today
            </Button>
            <DatePicker
              key={openSheet === null ? 'active' : 'parked'}
              ariaLabel="Regime date"
              controlSize="sm"
              value={selectedRegimeDate}
              onChange={(next) => {
                if (next && isValidCalendarDate(next)) handleJumpToDate(next)
              }}
            />
          </PillBar>
        </div>

        <PillBar ariaLabel="Diet sections">
          <Button
            ref={inventoryBtnRef}
            variant="ghost"
            className={`diet-header-pill-btn${openSheet === 'inventory' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'inventory'}
            onClick={(e) => openSheetFrom('inventory', e.currentTarget)}
          >
            Inventory
          </Button>
          <Button
            ref={cookbookBtnRef}
            variant="ghost"
            className={`diet-header-pill-btn${openSheet === 'cookbook' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'cookbook'}
            onClick={(e) => openSheetFrom('cookbook', e.currentTarget)}
          >
            Cookbook
          </Button>
          <Button
            ref={batchesBtnRef}
            variant="ghost"
            className={`diet-header-pill-btn${openSheet === 'batches' ? ' is-active' : ''}`}
            aria-pressed={openSheet === 'batches'}
            onClick={(e) => openSheetFrom('batches', e.currentTarget)}
          >
            Batches
            {activeBatchCount > 0 && (
              <span
                className="diet-header-badge-dot"
                role="img"
                title={`${activeBatchCount} in progress`}
                aria-label={`${activeBatchCount} in progress`}
              />
            )}
          </Button>
        </PillBar>
      </header>

      {loadError && (
        <div className="diet-banner-wrap">
          <Banner
            tone="err"
            variant="bar"
            actions={
              <Button variant="ghost" size="sm" onClick={() => void reloadSnapshot()}>
                Retry
              </Button>
            }
          >
            Failed to load Diet data: {loadError}
          </Banner>
        </div>
      )}

      <main
        ref={regimePaneRef}
        className="diet-main"
        data-diet-pane="regime"
        aria-hidden={openSheet !== null ? true : undefined}
      >
        <RegimeView
          isActive={openSheet === null}
          selectedDate={selectedRegimeDate}
          scrollToDateSeq={scrollToDateSeq}
          onSelectDate={setSelectedRegimeDate}
          onOpenRecipe={(recipeId) => {
            setSelectedRecipeId(recipeId)
            openSheetFrom('cookbook')
          }}
          onOpenBatch={(batchId) => {
            setSelectedBatchId(batchId)
            openSheetFrom('batches')
          }}
          batches={snapshot.batches}
          recipes={snapshot.recipes}
          inventory={snapshot.inventory}
          batchPortionUsage={snapshot.batchPortionUsage ?? EMPTY_USAGE}
          regimeDates={snapshot.regimeDates ?? EMPTY_DATES}
          externalChangeTick={externalChangeTick}
          rpcClient={rpcClient}
          onMutated={reloadSnapshot}
          containerRef={regimePaneRef}
        />
      </main>

      <DietSheetModal
        hostRef={containerRef}
        openSheet={openSheet}
        openSeq={sheetOpenSeq}
        origin={sheetOrigin}
        title={sheetTitle}
        primaryAction={sheetPrimaryAction}
        onClose={closeSheet}
      >
        <div
          ref={inventoryPaneRef}
          className={`diet-sheet-pane${openSheet !== 'inventory' ? ' diet-sheet-pane--parked' : ''}`}
          data-diet-pane="inventory"
          aria-hidden={openSheet !== 'inventory' ? true : undefined}
        >
          <InventoryView
            isActive={openSheet === 'inventory'}
            items={snapshot.inventory}
            loading={loading}
            addOpen={inventoryAddOpen}
            onAddOpenChange={setInventoryAddOpen}
            rpcClient={rpcClient}
            onMutated={reloadSnapshot}
            containerRef={inventoryPaneRef}
          />
        </div>
        <div
          ref={cookbookPaneRef}
          className={`diet-sheet-pane${openSheet !== 'cookbook' ? ' diet-sheet-pane--parked' : ''}`}
          data-diet-pane="cookbook"
          aria-hidden={openSheet !== 'cookbook' ? true : undefined}
        >
          <CookbookView
            isActive={openSheet === 'cookbook'}
            recipes={snapshot.recipes}
            inventory={snapshot.inventory}
            batches={snapshot.batches}
            loading={loading}
            selectedRecipeId={selectedRecipeId}
            onSelectRecipe={setSelectedRecipeId}
            createSignal={createSignal}
            rpcClient={rpcClient}
            onReload={reloadSnapshot}
            onOpenExternal={ctx.onOpenExternal}
            externalChangeTick={externalChangeTick}
            containerRef={cookbookPaneRef}
          />
        </div>
        <div
          ref={batchesPaneRef}
          className={`diet-sheet-pane${openSheet !== 'batches' ? ' diet-sheet-pane--parked' : ''}`}
          data-diet-pane="batches"
          aria-hidden={openSheet !== 'batches' ? true : undefined}
        >
          <BatchesView
            isActive={openSheet === 'batches'}
            batches={snapshot.batches}
            recipes={snapshot.recipes}
            inventory={snapshot.inventory}
            batchPortionUsage={snapshot.batchPortionUsage ?? EMPTY_USAGE}
            loading={loading}
            selectedBatchId={selectedBatchId}
            onSelectBatch={setSelectedBatchId}
            onOpenRecipe={(recipeId) => {
              setSelectedRecipeId(recipeId)
              openSheetFrom('cookbook')
            }}
            createSignal={createSignal}
            rpcClient={rpcClient}
            onReload={reloadSnapshot}
            containerRef={batchesPaneRef}
          />
        </div>
      </DietSheetModal>
    </div>
  )
}
