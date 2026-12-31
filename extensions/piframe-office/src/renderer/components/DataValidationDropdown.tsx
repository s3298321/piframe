import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Icon, Input } from '@piframe/ui/react'
import type { ResolvedValidationList } from '../../core/spreadsheet'

export interface DataValidationDropdownProps {
  resolved: ResolvedValidationList
  currentDisplay: string
  x: number
  y: number
  minWidth: number
  ownerRoot?: HTMLElement | null
  onSelect: (value: string) => void
  onClose: () => void
}

const SEARCH_THRESHOLD = 8

export function DataValidationDropdown({
  resolved,
  currentDisplay,
  x,
  y,
  minWidth,
  ownerRoot,
  onSelect,
  onClose
}: DataValidationDropdownProps): JSX.Element {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const listboxRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [query, setQuery] = useState('')
  const [forceSearch, setForceSearch] = useState(false)

  const showSearch = resolved.options.length > SEARCH_THRESHOLD || forceSearch

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return resolved.options
    return resolved.options.filter((opt) => opt.label.toLowerCase().includes(q))
  }, [resolved.options, query])

  const initialHighlight = useMemo(() => {
    const lower = currentDisplay.toLowerCase()
    const idx = filtered.findIndex((o) => o.value.toLowerCase() === lower)
    return idx >= 0 ? idx : 0
  }, [filtered, currentDisplay])

  const [activeIdx, setActiveIdx] = useState(initialHighlight)
  const activeIdxRef = useRef(activeIdx)
  activeIdxRef.current = activeIdx

  useEffect(() => {
    setActiveIdx(initialHighlight)
    activeIdxRef.current = initialHighlight
  }, [initialHighlight])

  useEffect(() => {
    if (showSearch) {
      searchRef.current?.focus()
    } else {
      listboxRef.current?.focus()
    }
  }, [showSearch])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (ownerRoot?.closest('[inert]')) return
      const target = event.target as Node | null
      if (target instanceof Element && target.closest('.sheet-dv-dropdown-btn')) {
        return
      }
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (ownerRoot?.closest('[inert]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [ownerRoot, onClose])

  const handleNavKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      if (filtered.length > 0) {
        const next = (activeIdxRef.current + 1) % filtered.length
        activeIdxRef.current = next
        setActiveIdx(next)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (filtered.length > 0) {
        const next = (activeIdxRef.current - 1 + filtered.length) % filtered.length
        activeIdxRef.current = next
        setActiveIdx(next)
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      const chosen = filtered[activeIdxRef.current]
      if (chosen) onSelect(chosen.value)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    // Type-to-filter when listbox has focus and search input isn't shown yet
    if (
      !showSearch &&
      resolved.options.length > 0 &&
      event.key.length === 1 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      setForceSearch(true)
      setQuery(event.key)
    }
  }

  const clampedWidth = Math.max(150, Math.min(320, minWidth))
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const left = Math.max(8, Math.min(x, vw - clampedWidth - 8))
  const maxPopoverHeight = 260
  const top = y + maxPopoverHeight > vh - 8 ? Math.max(8, y - maxPopoverHeight - 28) : Math.max(8, y)

  const emptyMessage = resolved.unresolvedName
    ? 'Source formula could not be resolved'
    : resolved.error
      ? resolved.error
      : query.trim()
        ? 'No matching options'
        : 'No options available'

  return createPortal(
    <div
      ref={popoverRef}
      className="sheet-dv-dropdown"
      style={{ left, top, minWidth: clampedWidth }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {showSearch && (
        <div className="sheet-dv-dropdown-search">
          <Input
            ref={searchRef}
            controlSize="sm"
            type="text"
            aria-label="Filter dropdown options"
            placeholder="Filter options…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIdx(0)
            }}
            onKeyDown={handleNavKeyDown}
          />
        </div>
      )}

      <div
        ref={listboxRef}
        className="sheet-dv-dropdown-list"
        role="listbox"
        tabIndex={showSearch ? -1 : 0}
        aria-label="Dropdown options"
        onKeyDown={handleNavKeyDown}
      >
        {filtered.length === 0 ? (
          <div className="sheet-dv-dropdown-empty">{emptyMessage}</div>
        ) : (
          filtered.map((opt, idx) => {
            const isSelected =
              currentDisplay.length > 0 &&
              opt.value.toLowerCase() === currentDisplay.toLowerCase()
            const isActive = idx === activeIdx
            return (
              <button
                key={`${idx}:${opt.value}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`sheet-dv-dropdown-option${isActive ? ' active' : ''}${
                  isSelected ? ' selected' : ''
                }`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => onSelect(opt.value)}
              >
                <span className="sheet-dv-dropdown-check" aria-hidden="true">
                  {isSelected ? <Icon name="check" size={12} /> : null}
                </span>
                <span className="sheet-dv-dropdown-label">{opt.label}</span>
              </button>
            )
          })
        )}
      </div>
    </div>,
    document.body
  )
}
