import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { FileHandlerContext } from '../shared/types'
import { MarkdownApp } from './MarkdownApp'
import stylesCss from './styles.css?inline'

const styleManager = createStyleManager('piframe-markdown-styles', stylesCss)

/**
 * Mounts the live enhanced Markdown file handler into a piframe WorkspaceView container.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const releaseStyles = styleManager.acquire()

  let flushOnUnmount: (() => void) | null = null
  const host = document.createElement('div')
  host.style.display = 'flex'
  host.style.flex = '1'
  host.style.width = '100%'
  host.style.height = '100%'
  host.style.minWidth = '0'
  host.style.minHeight = '0'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(
    <MarkdownApp
      ctx={ctx}
      onRegisterFlush={(fn) => {
        flushOnUnmount = fn
      }}
    />
  )

  return () => {
    try {
      flushOnUnmount?.()
    } catch {
      // Best-effort save flush on unmount.
    }
    root.unmount()
    host.remove()
    releaseStyles()
  }
}

export default mount
