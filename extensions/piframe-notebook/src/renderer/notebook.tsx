import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { FileHandlerContext } from '../shared/types'
import { NotebookApp } from './NotebookApp'
import stylesCss from './styles.css?inline'

const styleManager = createStyleManager('piframe-notebook-styles', stylesCss)

/**
 * Mounts the self-contained Jupyter Python Notebook file handler into a piframe container.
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
    <NotebookApp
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
