/**
 * Memoized sanitized Markdown + KaTeX + Shiki renderer.
 * Never pass an inline object literal to dangerouslySetInnerHTML so React 19
 * does not replace DOM nodes and drop active text selections.
 */
import { useEffect, useMemo, useRef, type JSX } from 'react'
import { highlightCodeBlocks } from '../../core/code-highlighter'
import { renderMarkdown, renderMarkdownInline } from '../../core/markdown'

interface HtmlProps {
  source: string
  inline?: boolean
  lesson?: boolean
  className?: string
  as?: 'div' | 'span' | 'li' | 'p'
  onOpenExternal?: (url: string) => Promise<void>
}

export function Html({
  source,
  inline = false,
  className,
  as,
  onOpenExternal
}: HtmlProps): JSX.Element {
  const ref = useRef<HTMLElement | null>(null)
  const html = useMemo(
    () => ({ __html: inline ? renderMarkdownInline(source) : renderMarkdown(source) }),
    [source, inline]
  )

  useEffect(() => {
    const el = ref.current
    if (!el || inline) return
    void highlightCodeBlocks(el)
  }, [html, inline])

  useEffect(() => {
    const el = ref.current
    if (!el || !onOpenExternal) return
    const onClick = (event: MouseEvent): void => {
      const anchor = (event.target as Element | null)?.closest('a')
      const href = anchor?.getAttribute('href')
      if (!href) return
      if (/^https?:/i.test(href)) {
        event.preventDefault()
        void onOpenExternal(href)
      }
    }
    el.addEventListener('click', onClick)
    return () => el.removeEventListener('click', onClick)
  }, [onOpenExternal])

  const Tag = as ?? (inline ? 'span' : 'div')
  return (
    <Tag
      ref={ref as never}
      className={className}
      dangerouslySetInnerHTML={html}
    />
  )
}
