import { createRoot, type Root } from 'react-dom/client'
import type { FileHandlerContext } from '../shared/types'
import { NotebookApp } from './NotebookApp'
import stylesCss from './styles.css?inline'

const STYLE_ELEMENT_ID = 'piframe-notebook-styles'
let activeStyleMountCount = 0

function acquireStyles(): void {
  activeStyleMountCount += 1
  if (typeof document === 'undefined') return
  const existing = document.getElementById(STYLE_ELEMENT_ID)
  if (existing) {
    existing.textContent = stylesCss
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = stylesCss
  document.head.appendChild(style)
}

function releaseStyles(): void {
  activeStyleMountCount = Math.max(0, activeStyleMountCount - 1)
  if (activeStyleMountCount > 0 || typeof document === 'undefined') return
  document.getElementById(STYLE_ELEMENT_ID)?.remove()
}

/**
 * Mounts the self-contained Jupyter Python Notebook file handler into a piframe container.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  acquireStyles()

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
