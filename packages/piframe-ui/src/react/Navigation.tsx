import { useLayoutEffect, useRef, useState, type CSSProperties, type JSX, type ReactNode } from 'react'
import type { IconName } from '../icons/registry.js'
import { Icon } from './Icon.js'

export interface SegmentedOption<T extends string = string> {
  value: T
  label: ReactNode
  icon?: IconName
  disabled?: boolean
  ariaLabel?: string
}

export interface SegmentedControlProps<T extends string = string> {
  value: T
  options: ReadonlyArray<SegmentedOption<T>>
  onChange: (value: T) => void
  ariaLabel: string
  variant?: 'pill' | 'rect' | 'glass'
  className?: string
}

export function SegmentedControl<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'pill',
  className = ''
}: SegmentedControlProps<T>): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const btnRefs = useRef(new Map<string, HTMLButtonElement>())
  const [thumb, setThumb] = useState<{ x: number; width: number }>({ x: 0, width: 0 })

  useLayoutEffect(() => {
    const measure = (): void => {
      const root = rootRef.current
      const active = btnRefs.current.get(value)
      if (!root || !active) return
      const rootRect = root.getBoundingClientRect()
      const activeRect = active.getBoundingClientRect()
      const useRect = activeRect.width > 0 && rootRect.width > 0
      const rawScaleX = useRect && root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1
      const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1
      const parsedPad =
        typeof getComputedStyle === 'function'
          ? Number.parseFloat(getComputedStyle(root).paddingLeft)
          : Number.NaN
      const padLeft = Number.isFinite(parsedPad) && parsedPad > 0 ? parsedPad : variant === 'glass' ? 4 : 2
      const x = useRect
        ? (activeRect.left - rootRect.left) / scaleX - root.clientLeft - padLeft
        : active.offsetLeft - padLeft
      const width = useRect ? activeRect.width / scaleX : active.offsetWidth
      setThumb((prev) => (prev.x === x && prev.width === width ? prev : { x, width }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined' || !rootRef.current) return
    const observer = new ResizeObserver(measure)
    observer.observe(rootRef.current)
    return () => observer.disconnect()
  }, [value, options, variant])

  return (
    <div
      ref={rootRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={[
        'pf-segmented',
        variant === 'rect' ? 'pf-segmented--rect' : '',
        variant === 'glass' ? 'pf-segmented--glass' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--pf-seg-x': `${Math.max(0, thumb.x)}px`,
          '--pf-seg-width': `${Math.max(0, thumb.width)}px`
        } as CSSProperties
      }
    >
      <span className="pf-segmented-thumb" aria-hidden="true" />
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <button
            key={opt.value}
            ref={(el) => {
              if (el) btnRefs.current.set(opt.value, el)
              else btnRefs.current.delete(opt.value)
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={opt.ariaLabel}
            disabled={opt.disabled}
            className={`pf-segmented-option${selected ? ' is-active' : ''}`}
            onClick={() => {
              if (!opt.disabled && opt.value !== value) onChange(opt.value)
            }}
          >
            {opt.icon && <Icon name={opt.icon} size={variant === 'glass' ? 14 : 13} />}
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export interface TabItem<T extends string = string> {
  id: T
  label: ReactNode
  count?: number
  disabled?: boolean
}

export interface TabsProps<T extends string = string> {
  value: T
  items: ReadonlyArray<TabItem<T>>
  onChange: (id: T) => void
  ariaLabel: string
  className?: string
}

export function Tabs<T extends string = string>({
  value,
  items,
  onChange,
  ariaLabel,
  className = ''
}: TabsProps<T>): JSX.Element {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={className ? `pf-tabs ${className}` : 'pf-tabs'}
    >
      {items.map((item) => {
        const selected = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={item.disabled}
            className={`pf-tab${selected ? ' is-active' : ''}`}
            onClick={() => {
              if (!item.disabled && item.id !== value) onChange(item.id)
            }}
          >
            <span>{item.label}</span>
            {item.count !== undefined && <span className="pf-tab-count">{item.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
