import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'

function fit(el: HTMLTextAreaElement, twin: HTMLTextAreaElement): void {
  const wanted = twin.scrollHeight
  const ceiling = parseFloat(getComputedStyle(el).maxHeight) || Infinity
  el.style.height = `${Math.min(wanted, ceiling)}px`
  el.style.overflowY = wanted > ceiling ? 'auto' : 'hidden'
}

/**
 * Measures desired textarea height on a hidden zero-height twin so the visible
 * textarea eases smoothly between lines up to CSS max-height.
 */
export function useAutoGrow(
  field: RefObject<HTMLTextAreaElement | null>,
  twin: RefObject<HTMLTextAreaElement | null>,
  value: string,
  textScale = 1
): void {
  useLayoutEffect(() => {
    if (field.current && twin.current) fit(field.current, twin.current)
  }, [field, twin, value, textScale])

  useLayoutEffect(() => {
    const el = field.current
    const ghost = twin.current
    if (!el || !ghost) return
    const observer = new ResizeObserver(() => fit(el, ghost))
    observer.observe(ghost)
    return () => observer.disconnect()
  }, [field, twin])
}
