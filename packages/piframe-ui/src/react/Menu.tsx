import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type JSX,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon.js'

const SUBMENU_FALLBACK_WIDTH = 184

export interface MenuItem {
  id: string
  label: string
  icon?: ReactNode
  hint?: string
  className?: string
  separatorBefore?: boolean
  headingBefore?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  danger?: boolean
  disabled?: boolean
  children?: MenuItem[]
  onSelect?: () => void
}

function hasSubmenu(item: MenuItem): item is MenuItem & { children: MenuItem[] } {
  return Array.isArray(item.children) && item.children.length > 0
}

interface MenuPortalProps {
  open: boolean
  point: { x: number; y: number } | null
  anchorRef?: RefObject<HTMLElement | null>
  align?: 'left' | 'right'
  side?: 'auto' | 'above'
  heading?: string
  panelClassName?: string
  disabled?: boolean
  closeOnSelect?: boolean
  items: MenuItem[]
  onClose: (restoreFocus?: boolean) => void
  onCloseRoot?: (restoreFocus?: boolean) => void
  portalNodesRef?: RefObject<Set<HTMLElement>>
  isSubmenu?: boolean
  parentAnchorRef?: RefObject<HTMLElement | null>
  autoFocusOnOpen?: boolean
  focusRequestTick?: number
  preserveFocus?: boolean
}

function MenuPortal({
  open,
  point,
  anchorRef,
  align = 'right',
  side = 'auto',
  heading,
  panelClassName,
  disabled = false,
  closeOnSelect = true,
  items,
  onClose,
  onCloseRoot,
  portalNodesRef,
  isSubmenu = false,
  parentAnchorRef,
  autoFocusOnOpen = true,
  focusRequestTick = 0,
  preserveFocus = false
}: MenuPortalProps): JSX.Element | null {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const [active, setActive] = useState(-1)
  const activeRef = useRef(-1)
  activeRef.current = active
  const [openSubmenuIndex, setOpenSubmenuIndex] = useState<number | null>(null)
  const [submenuAutoFocus, setSubmenuAutoFocus] = useState(false)
  const [submenuFocusTick, setSubmenuFocusTick] = useState(0)
  const panel = useRef<HTMLDivElement | null>(null)
  const ownPortalNodesRef = useRef<Set<HTMLElement>>(new Set())
  const sharedPortalNodesRef = portalNodesRef ?? ownPortalNodesRef
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const submenuAnchorRef = useRef<HTMLElement | null>(null)
  const openSubmenuIndexRef = useRef<number | null>(null)
  openSubmenuIndexRef.current = openSubmenuIndex
  const typed = useRef<{ text: string; at: number }>({ text: '', at: 0 })
  const itemsRef = useRef(items)
  itemsRef.current = items
  const closeRoot = onCloseRoot ?? onClose

  const openSubmenu = useCallback((index: number, focus: boolean): void => {
    if (!focus && openSubmenuIndexRef.current === index) return
    openSubmenuIndexRef.current = index
    setOpenSubmenuIndex(index)
    setSubmenuAutoFocus(focus)
    setSubmenuFocusTick((tick) => (focus ? tick + 1 : 0))
  }, [])

  const clearSubmenu = useCallback((): void => {
    openSubmenuIndexRef.current = null
    setOpenSubmenuIndex(null)
    setSubmenuAutoFocus(false)
    setSubmenuFocusTick(0)
  }, [])

  const closeSubmenu = useCallback(
    (restoreFocus = true): void => {
      const idx = openSubmenuIndexRef.current
      clearSubmenu()
      if (restoreFocus && idx !== null) {
        itemRefs.current[idx]?.focus()
      }
    },
    [clearSubmenu]
  )

  useLayoutEffect(() => {
    if (!open) return
    const node = panel.current
    if (!node) return
    const set = sharedPortalNodesRef.current
    set.add(node)
    return () => {
      set.delete(node)
    }
  }, [open, sharedPortalNodesRef])

  useLayoutEffect(() => {
    if (!open) {
      setAt(null)
      clearSubmenu()
      return
    }
    if (isSubmenu) {
      const parentButton = parentAnchorRef?.current
      if (!parentButton) return
      const parentBox = parentButton.getBoundingClientRect()
      const panelRect = parentButton.closest('.pf-menu-panel')?.getBoundingClientRect()
      const anchorBox = panelRect && panelRect.width > 0 ? panelRect : parentBox
      const width = panel.current?.offsetWidth || SUBMENU_FALLBACK_WIDTH
      const height = panel.current?.offsetHeight ?? 0
      const SUBMENU_GAP = 6
      const left =
        anchorBox.right + SUBMENU_GAP + width <= window.innerWidth - 8
          ? anchorBox.right + SUBMENU_GAP
          : Math.max(8, anchorBox.left - width - SUBMENU_GAP)
      const top = Math.max(8, Math.min(parentBox.top - 4, window.innerHeight - height - 8))
      setAt({ top, left })
      return
    }
    const width = panel.current?.offsetWidth ?? 0
    const height = panel.current?.offsetHeight ?? 0
    if (point) {
      setAt({
        top: Math.max(8, Math.min(point.y, window.innerHeight - height - 8)),
        left: Math.max(8, Math.min(point.x, window.innerWidth - width - 8))
      })
      return
    }
    const button = anchorRef?.current
    if (!button) return
    const position = (): void => {
      const box = button.getBoundingClientRect()
      const left = align === 'right' ? box.right - width : box.left
      const below = box.bottom + 4
      const flip =
        side === 'above' ||
        (below + height > window.innerHeight - 8 && box.top > window.innerHeight - box.bottom)
      const next = {
        top: flip ? Math.max(8, box.top - 4 - height) : below,
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8))
      }
      setAt((current) =>
        current?.top === next.top && current.left === next.left ? current : next
      )
    }
    const animations: Animation[] = []
    for (let node: HTMLElement | null = button; node; node = node.parentElement) {
      if (typeof node.getAnimations === 'function') {
        animations.push(...node.getAnimations())
      }
    }
    let frame = 0
    const follow = (): void => {
      position()
      if (
        animations.some(
          (animation) => animation.playState === 'running' || animation.pending
        )
      ) {
        frame = requestAnimationFrame(follow)
      }
    }
    follow()
    return () => cancelAnimationFrame(frame)
  }, [open, align, side, items.length, point, anchorRef, isSubmenu, parentAnchorRef, clearSubmenu])

  useEffect(() => {
    if (!open) return
    clearSubmenu()
    if (isSubmenu && autoFocusOnOpen) {
      const firstEnabled = itemsRef.current.findIndex((item) => !item.disabled)
      setActive(firstEnabled)
      if (!preserveFocus) panel.current?.focus()
      return
    }
    setActive(-1)
    if (!isSubmenu && !preserveFocus) {
      panel.current?.focus()
    }
  }, [open, point, isSubmenu, autoFocusOnOpen, preserveFocus, clearSubmenu])

  useEffect(() => {
    if (!open || !isSubmenu || !focusRequestTick) return
    setActive((current) => {
      if (current >= 0 && !itemsRef.current[current]?.disabled) return current
      const checked = itemsRef.current.findIndex((item) => item.checked && !item.disabled)
      const firstEnabled = itemsRef.current.findIndex((item) => !item.disabled)
      return checked >= 0 ? checked : firstEnabled
    })
    if (!preserveFocus) panel.current?.focus()
  }, [open, isSubmenu, focusRequestTick, preserveFocus])

  useEffect(() => {
    if (!open || isSubmenu) return
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (anchorRef?.current?.contains(target)) return
      for (const node of sharedPortalNodesRef.current) {
        if (node.contains(target)) return
      }
      closeRoot(false)
    }
    const onMove = (): void => closeRoot(false)
    const onScroll = (event: Event): void => {
      const target = event.target as Node | null
      if (target) {
        for (const node of sharedPortalNodesRef.current) {
          if (node.contains(target)) return
        }
      }
      if (target instanceof Element && target.closest('[hidden]')) return
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return
      const anchor = anchorRef?.current
      if (anchor && target instanceof Element && !target.contains(anchor)) return
      closeRoot(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('contextmenu', onDown, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('contextmenu', onDown, true)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, isSubmenu, anchorRef, closeRoot, sharedPortalNodesRef])

  const choose = useCallback(
    (item: MenuItem, index: number, fromKeyboard = false): void => {
      if (item.disabled || disabled) return
      if (hasSubmenu(item)) {
        openSubmenu(index, fromKeyboard)
        return
      }
      const shouldClose = item.closeOnSelect ?? closeOnSelect
      if (shouldClose) closeRoot(!preserveFocus)
      else if (!preserveFocus) panel.current?.focus({ preventScroll: true })
      item.onSelect?.()
    },
    [closeOnSelect, closeRoot, disabled, openSubmenu, preserveFocus]
  )

  useEffect(() => {
    if (!open || isSubmenu || !preserveFocus) return
    const onCaptureKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.isComposing) {
        closeRoot(false)
        return
      }
      const currentItems = itemsRef.current
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRoot(false)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        if (!currentItems.length || currentItems.every((item) => item.disabled)) return
        clearSubmenu()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setActive((current) => {
          let next =
            current < 0
              ? step > 0
                ? 0
                : currentItems.length - 1
              : (current + step + currentItems.length) % currentItems.length
          for (let tries = 0; tries < currentItems.length; tries += 1) {
            if (!currentItems[next]?.disabled) return next
            next = (next + step + currentItems.length) % currentItems.length
          }
          return -1
        })
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        event.stopPropagation()
        if (!currentItems.length) return
        clearSubmenu()
        if (event.key === 'Home') {
          setActive(currentItems.findIndex((item) => !item.disabled))
        } else {
          let last = -1
          for (let idx = currentItems.length - 1; idx >= 0; idx -= 1) {
            if (!currentItems[idx]?.disabled) {
              last = idx
              break
            }
          }
          setActive(last)
        }
        return
      }
      if (event.key === 'Enter') {
        const idx = activeRef.current
        const item = idx >= 0 ? currentItems[idx] : undefined
        if (item && !item.disabled) {
          event.preventDefault()
          event.stopPropagation()
          choose(item, idx, true)
        } else {
          closeRoot(false)
        }
        return
      }
      if (
        event.key === 'Tab' ||
        event.key === 'Backspace' ||
        event.key === 'Delete' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey)
      ) {
        closeRoot(false)
      }
    }
    const onWindowBlur = (): void => {
      closeRoot(false)
    }
    document.addEventListener('keydown', onCaptureKeyDown, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('keydown', onCaptureKeyDown, true)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [open, isSubmenu, preserveFocus, choose, clearSubmenu, closeRoot])

  if (!open) return null

  const openItem = openSubmenuIndex !== null ? items[openSubmenuIndex] : undefined
  const openSubmenuItems =
    openItem && !openItem.disabled && hasSubmenu(openItem) ? openItem.children : null

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose(true)
      return
    }
    if (event.key === 'ArrowLeft') {
      if (isSubmenu) {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
      }
      return
    }
    if (event.key === 'ArrowRight') {
      const item = active >= 0 ? items[active] : undefined
      if (item && !item.disabled && hasSubmenu(item)) {
        event.preventDefault()
        event.stopPropagation()
        openSubmenu(active, true)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (!items.length || items.every((item) => item.disabled)) return
      clearSubmenu()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => {
        let next = current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length
        for (let tries = 0; tries < items.length; tries += 1) {
          if (!items[next]?.disabled) return next
          next = (next + step + items.length) % items.length
        }
        return -1
      })
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      if (!items.length) return
      clearSubmenu()
      if (event.key === 'Home') {
        const first = items.findIndex((item) => !item.disabled)
        setActive(first)
      } else {
        let last = -1
        for (let idx = items.length - 1; idx >= 0; idx -= 1) {
          if (!items[idx]?.disabled) {
            last = idx
            break
          }
        }
        setActive(last)
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      const item = active >= 0 ? items[active] : undefined
      if (item) choose(item, active, true)
      return
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.stopPropagation()
      const now = Date.now()
      const text =
        (now - typed.current.at < 700 ? typed.current.text : '') + event.key.toLowerCase()
      typed.current = { text, at: now }
      const found = items.findIndex(
        (item) => !item.disabled && item.label.toLowerCase().startsWith(text)
      )
      if (found >= 0) {
        clearSubmenu()
        setActive(found)
      }
    }
  }

  return (
    <>
      {createPortal(
        <div
          ref={panel}
          className={`pf-menu-panel menu-panel shared-menu${isSubmenu ? ' pf-menu-panel--submenu' : ''}${
            panelClassName ? ` ${panelClassName}` : ''
          }`}
          role="menu"
          tabIndex={-1}
          style={{
            top: at?.top ?? -9999,
            left: at?.left ?? -9999,
            visibility: at ? 'visible' : 'hidden'
          }}
          onMouseDown={preserveFocus ? (event) => event.preventDefault() : undefined}
          onMouseLeave={() => {
            if (openSubmenuIndexRef.current === null) {
              setActive(-1)
            }
          }}
          onKeyDown={onKeyDown}
        >
          {heading && (
            <div className="pf-menu-heading menu-heading" role="presentation">
              {heading}
            </div>
          )}
          {items.map((item, i) => {
            const submenu = hasSubmenu(item)
            const submenuOpen = submenu && openSubmenuIndex === i
            return (
              <Fragment key={item.id}>
                {i > 0 && item.separatorBefore && (
                  <div className="pf-menu-separator menu-separator" role="separator" />
                )}
                {item.headingBefore && (
                  <div className="pf-menu-heading menu-heading" role="presentation">
                    {item.headingBefore}
                  </div>
                )}
                <button
                  ref={(el) => {
                    itemRefs.current[i] = el
                    if (openSubmenuIndex === i) submenuAnchorRef.current = el
                  }}
                  type="button"
                  disabled={item.disabled}
                  role={
                    item.checked === undefined
                      ? 'menuitem'
                      : item.checkType === 'checkbox'
                        ? 'menuitemcheckbox'
                        : 'menuitemradio'
                  }
                  {...(item.checked === undefined ? {} : { 'aria-checked': item.checked })}
                  {...(submenu ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': submenuOpen } : {})}
                  className={`pf-menu-item menu-item${
                    !item.disabled && (i === active || submenuOpen) ? ' active' : ''
                  }${item.danger ? ' danger' : ''}${item.checked ? ' checked' : ''}${
                    item.hideCheck ? ' pf-menu-item--no-check' : ''
                  }${
                    item.className ? ` ${item.className}` : ''
                  }`}
                  onMouseDown={preserveFocus ? (event) => event.preventDefault() : undefined}
                  onMouseEnter={() => {
                    if (item.disabled) {
                      setActive(-1)
                      clearSubmenu()
                      return
                    }
                    setActive(i)
                    if (submenu) {
                      openSubmenu(i, false)
                    } else {
                      clearSubmenu()
                    }
                  }}
                  onClick={() => choose(item, i, false)}
                >
                  {item.icon && (
                    <span className="pf-menu-item-icon menu-item-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  )}
                  <span className="pf-menu-item-label menu-item-label">{item.label}</span>
                  {item.hint && <span className="pf-menu-item-hint menu-item-hint">{item.hint}</span>}
                  {submenu && (
                    <span className="pf-menu-submenu-chevron" aria-hidden="true">
                      <Icon name="chevronRight" size={12} />
                    </span>
                  )}
                </button>
              </Fragment>
            )
          })}
        </div>,
        document.body
      )}
      {openItem && openSubmenuItems && (
        <MenuPortal
          key={openItem.id}
          open={true}
          point={null}
          panelClassName={panelClassName}
          disabled={disabled}
          closeOnSelect={closeOnSelect}
          items={openSubmenuItems}
          onClose={closeSubmenu}
          onCloseRoot={closeRoot}
          portalNodesRef={sharedPortalNodesRef}
          isSubmenu={true}
          parentAnchorRef={submenuAnchorRef}
          autoFocusOnOpen={submenuAutoFocus}
          focusRequestTick={submenuFocusTick}
          preserveFocus={preserveFocus}
        />
      )}
    </>
  )
}

export interface ContextMenuProps {
  point: { x: number; y: number } | null
  items: MenuItem[]
  heading?: string
  panelClassName?: string
  disabled?: boolean
  closeOnSelect?: boolean
  preserveFocus?: boolean
  onClose: () => void
}

export function ContextMenu({
  point,
  items,
  heading,
  panelClassName,
  disabled = false,
  closeOnSelect = true,
  preserveFocus = false,
  onClose
}: ContextMenuProps): JSX.Element | null {
  const handleClose = useCallback((): void => {
    onClose()
  }, [onClose])

  return (
    <MenuPortal
      open={point !== null}
      point={point}
      heading={heading}
      panelClassName={panelClassName}
      disabled={disabled}
      closeOnSelect={closeOnSelect}
      preserveFocus={preserveFocus}
      items={items}
      onClose={handleClose}
    />
  )
}

export interface MenuProps {
  screenActive?: boolean
  label: ReactNode
  className?: string
  panelClassName?: string
  title?: string
  ariaLabel?: string
  'aria-describedby'?: string
  disabled?: boolean
  align?: 'left' | 'right'
  side?: 'auto' | 'above'
  heading?: string
  resetKey?: unknown
  triggerMode?: 'click' | 'contextmenu'
  showCaret?: boolean
  closeOnSelect?: boolean
  draggable?: boolean
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void
  onDragEnd?: (event: DragEvent<HTMLButtonElement>) => void
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onOpenChange?: (open: boolean) => void
  'aria-current'?: 'page'
  items: MenuItem[]
}

export function Menu({
  screenActive = true,
  label,
  className,
  panelClassName,
  title,
  ariaLabel,
  'aria-describedby': ariaDescribedBy,
  disabled = false,
  align = 'right',
  side = 'auto',
  heading,
  resetKey,
  triggerMode = 'click',
  showCaret = true,
  closeOnSelect = true,
  draggable = false,
  onDragStart,
  onDragEnd,
  onClick,
  onContextMenu,
  onOpenChange,
  'aria-current': ariaCurrent,
  items
}: MenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const openRef = useRef(open)
  openRef.current = open

  const close = useCallback((restoreFocus = true): void => {
    if (openRef.current) {
      openRef.current = false
      setOpen(false)
      onOpenChangeRef.current?.(false)
    } else {
      setOpen(false)
    }
    if (restoreFocus) trigger.current?.focus()
  }, [])

  useLayoutEffect(() => {
    close(false)
  }, [screenActive, resetKey, close])

  const show = (nextPoint: { x: number; y: number } | null = null): void => {
    setPoint(nextPoint)
    if (!openRef.current) {
      openRef.current = true
      setOpen(true)
      onOpenChangeRef.current?.(true)
    } else {
      setOpen(true)
    }
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        disabled={disabled}
        className={`pf-menu-trigger menu-trigger shared-menu${className ? ` ${className}` : ''}${
          open ? ' open' : ''
        }`}
        {...(title ? { title } : {})}
        {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
        aria-describedby={ariaDescribedBy}
        aria-current={ariaCurrent}
        aria-haspopup="menu"
        aria-expanded={open}
        draggable={draggable || undefined}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={(event) => {
          if (triggerMode === 'contextmenu') {
            close(false)
            onClick?.(event)
          } else if (open) {
            close()
          } else {
            show()
          }
        }}
        onContextMenu={(event) => {
          if (triggerMode !== 'contextmenu' || disabled) return
          event.preventDefault()
          event.stopPropagation()
          onContextMenu?.(event)
          show({ x: event.clientX, y: event.clientY })
        }}
        onKeyDown={(event) => {
          if (
            triggerMode === 'contextmenu' &&
            (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
          ) {
            event.preventDefault()
            show()
            return
          }
          if (
            !open &&
            triggerMode === 'click' &&
            (event.key === 'ArrowDown' || event.key === 'ArrowUp')
          ) {
            event.preventDefault()
            show()
          }
        }}
      >
        {label}
        {triggerMode === 'click' && showCaret && (
          <span className="pf-menu-caret menu-caret" aria-hidden="true" />
        )}
      </button>

      <MenuPortal
        open={open}
        point={point}
        anchorRef={trigger}
        align={align}
        side={side}
        heading={heading}
        panelClassName={panelClassName}
        disabled={disabled}
        closeOnSelect={closeOnSelect}
        items={items}
        onClose={close}
      />
    </>
  )
}
