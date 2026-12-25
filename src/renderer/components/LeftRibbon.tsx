/**
 * Left vertical workspace ribbon (activity bar).
 * Shows the default "Files" workspace and visible extension-contributed workspaces
 * in user-customizable drag-and-drop order, with quick Settings pinned at the bottom.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import type { PiframeWorkspaceContribution } from '@shared/types'
import { IconButton } from '@piframe/ui/react'
import { Icon } from './ActionButton'
import { ContextMenu, type MenuItem } from './Menu'
import {
  FILES_RIBBON_KEY,
  buildOrderedRibbonItems,
  computeDragTargetIndex,
  computeSiblingShift,
  getRibbonWorkspaceKey,
  spliceVisibleRibbonOrder
} from './ribbon-order'

export { FILES_RIBBON_KEY, getRibbonWorkspaceKey }

export interface LeftRibbonProps {
  activeWorkspaceId: string
  workspaces: PiframeWorkspaceContribution[]
  hiddenWorkspaceKeys?: string[]
  workspaceOrder?: string[]
  onSelectWorkspace: (workspaceId: string) => void
  onReorderWorkspaces?: (nextOrder: string[]) => void
  onOpenInNewWindow?: (workspaceId: string) => void
  onHideWorkspace?: (workspaceKey: string) => void
  onShowAllHidden?: () => void
  onOpenSettings: () => void
}

type RibbonContextMenuState =
  | {
      kind: 'item'
      point: { x: number; y: number }
      workspaceId: string
      workspaceKey: string | null
    }
  | { kind: 'empty'; point: { x: number; y: number } }

interface DragVisualState {
  fromIndex: number
  targetIndex: number
  deltaY: number
  pitch: number
  settling: boolean
}

interface PendingDragSession {
  fromIndex: number
  startY: number
  pitch: number
  minDeltaY: number
  maxDeltaY: number
  itemCount: number
  visibleKeysSnapshot: string[]
  savedOrderSnapshot: string[]
  active: boolean
  targetIndex: number
  deltaY: number
}

const EMPTY_KEYS: string[] = []
const DRAG_THRESHOLD_PX = 5
const SETTLE_DURATION_MS = 140
const DEFAULT_SLOT_PITCH_PX = 38
const TOOLTIP_DISMISS_EVENT = 'piframe:tooltip'

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function moveArrayItem<T>(items: ReadonlyArray<T>, fromIndex: number, toIndex: number): T[] {
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  if (moved !== undefined) {
    next.splice(toIndex, 0, moved)
  }
  return next
}

export default function LeftRibbon({
  activeWorkspaceId,
  workspaces,
  hiddenWorkspaceKeys = EMPTY_KEYS,
  workspaceOrder = EMPTY_KEYS,
  onSelectWorkspace,
  onReorderWorkspaces,
  onOpenInNewWindow,
  onHideWorkspace,
  onShowAllHidden,
  onOpenSettings
}: LeftRibbonProps): JSX.Element {
  const [contextMenu, setContextMenu] = useState<RibbonContextMenuState | null>(null)
  const [dragState, setDragState] = useState<DragVisualState | null>(null)

  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const sessionRef = useRef<PendingDragSession | null>(null)
  const cleanupListenersRef = useRef<(() => void) | null>(null)
  const cleanupEscapeReleaseRef = useRef<(() => void) | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingCommitRef = useRef<string[] | null>(null)
  const expectedSelfSignatureRef = useRef<string | null>(null)
  const lastMeasuredPitchRef = useRef<number | null>(null)
  const suppressClickRef = useRef(false)
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onReorderRef = useRef(onReorderWorkspaces)
  onReorderRef.current = onReorderWorkspaces

  const closeContextMenu = useCallback((): void => setContextMenu(null), [])

  const orderedItems = useMemo(
    () => buildOrderedRibbonItems(workspaces, hiddenWorkspaceKeys, workspaceOrder),
    [workspaces, hiddenWorkspaceKeys, workspaceOrder]
  )

  const visibleKeysSignature = useMemo(
    () => orderedItems.map((item) => item.key).join('\0'),
    [orderedItems]
  )

  const hasHiddenWorkspaces = orderedItems.length - 1 < workspaces.length

  const clearWindowListeners = useCallback((): void => {
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null
  }, [])

  const clearEscapeReleaseListeners = useCallback((): void => {
    cleanupEscapeReleaseRef.current?.()
    cleanupEscapeReleaseRef.current = null
  }, [])

  const clearSuppressClick = useCallback((): void => {
    suppressClickRef.current = false
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
    }
  }, [])

  const flushPendingSettle = useCallback((commit: boolean): string[] | null => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    const pending = pendingCommitRef.current
    pendingCommitRef.current = null
    setDragState(null)
    if (commit && pending) {
      onReorderRef.current?.(pending)
      return pending
    }
    return null
  }, [])

  const cancelDragImmediately = useCallback((): void => {
    clearWindowListeners()
    clearEscapeReleaseListeners()
    sessionRef.current = null
    expectedSelfSignatureRef.current = null
    flushPendingSettle(false)
  }, [clearWindowListeners, clearEscapeReleaseListeners, flushPendingSettle])

  // If the visible ribbon items change externally while dragging, reset cleanly so
  // stale indices cannot commit an out-of-date reorder. Ignore the single re-render
  // triggered by our own rapid-drag settle flush.
  useEffect(() => {
    if (
      expectedSelfSignatureRef.current !== null &&
      visibleKeysSignature === expectedSelfSignatureRef.current
    ) {
      expectedSelfSignatureRef.current = null
      return
    }
    if (sessionRef.current || settleTimerRef.current !== null) {
      cancelDragImmediately()
    }
  }, [visibleKeysSignature, cancelDragImmediately])

  useEffect(() => {
    return () => {
      clearWindowListeners()
      clearEscapeReleaseListeners()
      sessionRef.current = null
      expectedSelfSignatureRef.current = null
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
      pendingCommitRef.current = null
      clearSuppressClick()
    }
  }, [clearWindowListeners, clearEscapeReleaseListeners, clearSuppressClick])

  const scheduleClickSuppression = useCallback((): void => {
    suppressClickRef.current = true
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current)
    }
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false
      suppressClickTimerRef.current = null
    }, 0)
  }, [])

  const suppressClickUntilPointerRelease = useCallback((): void => {
    clearEscapeReleaseListeners()
    suppressClickRef.current = true
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
    }
    const onRelease = (): void => {
      clearEscapeReleaseListeners()
      scheduleClickSuppression()
    }
    window.addEventListener('pointerup', onRelease, true)
    window.addEventListener('pointercancel', onRelease, true)
    window.addEventListener('blur', onRelease)
    cleanupEscapeReleaseRef.current = () => {
      window.removeEventListener('pointerup', onRelease, true)
      window.removeEventListener('pointercancel', onRelease, true)
      window.removeEventListener('blur', onRelease)
    }
  }, [clearEscapeReleaseListeners, scheduleClickSuppression])

  const handleGroupClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>): void => {
      if (!suppressClickRef.current) return
      clearSuppressClick()
      clearEscapeReleaseListeners()
      event.preventDefault()
      event.stopPropagation()
    },
    [clearSuppressClick, clearEscapeReleaseListeners]
  )

  const measureSlotPitch = useCallback(
    (keys: ReadonlyArray<string>, wasTransformed: boolean): number => {
      const firstEl = keys[0] ? itemRefs.current.get(keys[0]) : undefined
      const secondEl = keys[1] ? itemRefs.current.get(keys[1]) : undefined
      if (firstEl && secondEl) {
        // Prefer untransformed layout coordinates (immune to active CSS transforms).
        const offsetDelta = secondEl.offsetTop - firstEl.offsetTop
        if (offsetDelta > 0) {
          lastMeasuredPitchRef.current = offsetDelta
          return offsetDelta
        }
        if (!wasTransformed) {
          const firstRect = firstEl.getBoundingClientRect()
          const secondRect = secondEl.getBoundingClientRect()
          const rectDelta = secondRect.top - firstRect.top
          if (rectDelta > 0) {
            lastMeasuredPitchRef.current = rectDelta
            return rectDelta
          }
          if (firstRect.height > 0) {
            lastMeasuredPitchRef.current = firstRect.height + 6
            return firstRect.height + 6
          }
        }
      }
      if (lastMeasuredPitchRef.current !== null) return lastMeasuredPitchRef.current
      if (firstEl) {
        const firstRect = firstEl.getBoundingClientRect()
        if (firstRect.height > 0) return firstRect.height + 6
      }
      return DEFAULT_SLOT_PITCH_PX
    },
    []
  )

  const finishDrag = useCallback(
    (commit: boolean, waitForPointerRelease = false): void => {
      clearWindowListeners()
      const session = sessionRef.current
      sessionRef.current = null
      if (!session || !session.active) return

      if (waitForPointerRelease) {
        suppressClickUntilPointerRelease()
      } else {
        scheduleClickSuppression()
      }

      const finalTargetIndex = commit ? session.targetIndex : session.fromIndex
      const changed = commit && finalTargetIndex !== session.fromIndex
      const nextOrder = changed
        ? spliceVisibleRibbonOrder(
            session.savedOrderSnapshot,
            session.visibleKeysSnapshot,
            moveArrayItem(session.visibleKeysSnapshot, session.fromIndex, finalTargetIndex)
          )
        : null

      const settleMs = prefersReducedMotion() ? 0 : SETTLE_DURATION_MS
      if (settleMs === 0) {
        setDragState(null)
        if (nextOrder) onReorderRef.current?.(nextOrder)
        return
      }

      pendingCommitRef.current = nextOrder
      setDragState({
        fromIndex: session.fromIndex,
        targetIndex: finalTargetIndex,
        deltaY: (finalTargetIndex - session.fromIndex) * session.pitch,
        pitch: session.pitch,
        settling: true
      })

      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null
        const toCommit = pendingCommitRef.current
        pendingCommitRef.current = null
        setDragState(null)
        if (toCommit) {
          onReorderRef.current?.(toCommit)
        }
      }, settleMs)
    },
    [clearWindowListeners, scheduleClickSuppression, suppressClickUntilPointerRelease]
  )

  const handleItemPointerDown = useCallback(
    (itemKey: string, event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0 || event.ctrlKey) return
      if (!onReorderRef.current || orderedItems.length <= 1) return

      clearEscapeReleaseListeners()
      clearSuppressClick()

      const wasTransformed = dragState !== null || settleTimerRef.current !== null
      let effectiveItems = orderedItems
      let effectiveSavedOrder = workspaceOrder
      if (settleTimerRef.current !== null) {
        const flushedOrder = flushPendingSettle(true)
        if (flushedOrder) {
          effectiveItems = buildOrderedRibbonItems(workspaces, hiddenWorkspaceKeys, flushedOrder)
          effectiveSavedOrder = flushedOrder
          expectedSelfSignatureRef.current = effectiveItems.map((item) => item.key).join('\0')
        }
      }

      const fromIndex = effectiveItems.findIndex((item) => item.key === itemKey)
      if (fromIndex < 0) return

      clearWindowListeners()

      const visibleKeysSnapshot = effectiveItems.map((item) => item.key)
      const pitch = measureSlotPitch(visibleKeysSnapshot, wasTransformed)
      const itemCount = effectiveItems.length
      const session: PendingDragSession = {
        fromIndex,
        startY: event.clientY,
        pitch,
        minDeltaY: -fromIndex * pitch,
        maxDeltaY: (itemCount - 1 - fromIndex) * pitch,
        itemCount,
        visibleKeysSnapshot,
        savedOrderSnapshot: [...effectiveSavedOrder],
        active: false,
        targetIndex: fromIndex,
        deltaY: 0
      }
      sessionRef.current = session

      const onPointerMove = (moveEvent: PointerEvent | globalThis.MouseEvent): void => {
        const current = sessionRef.current
        if (!current) return
        const rawDelta = moveEvent.clientY - current.startY
        if (!current.active) {
          if (Math.abs(rawDelta) < DRAG_THRESHOLD_PX) return
          current.active = true
          setContextMenu(null)
          document.dispatchEvent(
            new CustomEvent(TOOLTIP_DISMISS_EVENT, { detail: 'left-ribbon-drag' })
          )
        }
        const clamped = Math.max(current.minDeltaY, Math.min(current.maxDeltaY, rawDelta))
        const nextTarget = computeDragTargetIndex(
          current.fromIndex,
          clamped,
          current.pitch,
          current.itemCount
        )
        current.deltaY = clamped
        current.targetIndex = nextTarget
        setDragState({
          fromIndex: current.fromIndex,
          targetIndex: nextTarget,
          deltaY: clamped,
          pitch: current.pitch,
          settling: false
        })
      }

      const onPointerUp = (): void => {
        finishDrag(true)
      }

      const onPointerCancel = (): void => {
        finishDrag(false)
      }

      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape' && sessionRef.current?.active) {
          keyEvent.preventDefault()
          finishDrag(false, true)
        }
      }

      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      window.addEventListener('blur', onPointerCancel)
      window.addEventListener('keydown', onKeyDown)

      cleanupListenersRef.current = () => {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('blur', onPointerCancel)
        window.removeEventListener('keydown', onKeyDown)
      }
    },
    [
      orderedItems,
      workspaces,
      hiddenWorkspaceKeys,
      workspaceOrder,
      dragState,
      clearEscapeReleaseListeners,
      clearSuppressClick,
      flushPendingSettle,
      clearWindowListeners,
      measureSlotPitch,
      finishDrag
    ]
  )

  const openItemContextMenu = useCallback(
    (
      event: MouseEvent<HTMLButtonElement>,
      workspaceId: string,
      workspaceKey: string | null
    ): void => {
      event.preventDefault()
      event.stopPropagation()
      setContextMenu({
        kind: 'item',
        point: { x: event.clientX, y: event.clientY },
        workspaceId,
        workspaceKey
      })
    },
    []
  )

  const handleRibbonContextMenu = useCallback((event: MouseEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement | null
    if (target?.closest('.left-ribbon-btn')) return
    event.preventDefault()
    setContextMenu({
      kind: 'empty',
      point: { x: event.clientX, y: event.clientY }
    })
  }, [])

  const contextMenuItems = useMemo<MenuItem[]>(() => {
    if (!contextMenu) return []
    if (contextMenu.kind === 'item') {
      const { workspaceId, workspaceKey } = contextMenu
      return [
        {
          id: 'open-in-new-window',
          label: 'Open in new window',
          icon: <Icon name="externalLink" />,
          onSelect: () => {
            onOpenInNewWindow?.(workspaceId)
          }
        },
        {
          id: 'hide',
          label: 'Hide',
          icon: <Icon name="eyeOff" />,
          disabled: workspaceKey === null,
          onSelect: () => {
            if (workspaceKey !== null) onHideWorkspace?.(workspaceKey)
          }
        }
      ]
    }
    return [
      {
        id: 'show-all-hidden',
        label: 'Show all hidden',
        icon: <Icon name="eye" />,
        disabled: !hasHiddenWorkspaces,
        onSelect: () => {
          onShowAllHidden?.()
        }
      }
    ]
  }, [contextMenu, hasHiddenWorkspaces, onOpenInNewWindow, onHideWorkspace, onShowAllHidden])

  const isActivelyDragging = dragState !== null && !dragState.settling

  return (
    <nav
      className={`left-ribbon${isActivelyDragging ? ' is-reordering' : ''}`}
      aria-label="Workspaces"
      onContextMenu={handleRibbonContextMenu}
    >
      <div
        className={`left-ribbon-group left-ribbon-group--sortable${
          isActivelyDragging ? ' is-reordering' : ''
        }`}
        onClickCapture={handleGroupClickCapture}
      >
        {orderedItems.map((item, index) => {
          const isFiles = item.key === FILES_RIBBON_KEY
          const active = activeWorkspaceId === item.workspaceId
          const isDraggedItem = dragState !== null && dragState.fromIndex === index
          const isSettlingItem = isDraggedItem && dragState.settling
          const isActiveDraggedItem = isDraggedItem && !dragState.settling
          const isShiftingSibling = dragState !== null && !isDraggedItem

          let style: CSSProperties | undefined
          if (isActiveDraggedItem) {
            style = { transform: `translateY(${dragState.deltaY}px) scale(1.06)` }
          } else if (isSettlingItem) {
            style = { transform: `translateY(${dragState.deltaY}px)` }
          } else if (isShiftingSibling) {
            const shift = computeSiblingShift(
              index,
              dragState.fromIndex,
              dragState.targetIndex,
              dragState.pitch
            )
            style = { transform: shift === 0 ? 'translateY(0px)' : `translateY(${shift}px)` }
          }

          const itemClassName = [
            'left-ribbon-item',
            isActiveDraggedItem ? 'is-dragging' : '',
            isSettlingItem ? 'is-settling' : '',
            isShiftingSibling ? 'is-shifting' : ''
          ]
            .filter(Boolean)
            .join(' ')

          return (
            <div
              key={item.key}
              ref={(el) => {
                if (el) {
                  itemRefs.current.set(item.key, el)
                } else {
                  itemRefs.current.delete(item.key)
                }
              }}
              className={itemClassName}
              data-ribbon-key={item.key}
              style={style}
              onPointerDown={(event) => handleItemPointerDown(item.key, event)}
            >
              <IconButton
                icon={isFiles ? 'folder' : item.iconUrl ? undefined : 'puzzle'}
                size="lg"
                active={active}
                className={`left-ribbon-btn${active ? ' active' : ''}`}
                aria-label={item.label}
                aria-pressed={active}
                tooltip={item.label}
                onClick={() => onSelectWorkspace(item.workspaceId)}
                onContextMenu={(event) =>
                  openItemContextMenu(event, item.workspaceId, item.hideable ? item.key : null)
                }
              >
                {!isFiles && item.iconUrl && (
                  <img
                    src={item.iconUrl}
                    alt=""
                    draggable={false}
                    className="left-ribbon-custom-icon"
                  />
                )}
              </IconButton>
            </div>
          )
        })}
      </div>

      <div className="left-ribbon-group left-ribbon-bottom">
        <IconButton
          icon="settings"
          size="lg"
          className="left-ribbon-btn"
          aria-label="Settings"
          tooltip="Settings (⌘,)"
          onClick={onOpenSettings}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setContextMenu(null)
          }}
        />
      </div>

      <ContextMenu
        point={contextMenu?.point ?? null}
        items={contextMenuItems}
        onClose={closeContextMenu}
      />
    </nav>
  )
}
