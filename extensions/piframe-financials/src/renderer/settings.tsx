import { createRoot, type Root } from 'react-dom/client'
import type { SettingsTabExtensionContext } from '../shared/types'
import { FinancialsSettingsApp } from './FinancialsSettingsApp'
import stylesCss from './styles.css?inline'

const STYLE_ID = 'piframe-financials-styles'
let styleRefCount = 0

function acquireStyles(): void {
  styleRefCount += 1
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = stylesCss
}

function releaseStyles(): void {
  styleRefCount = Math.max(0, styleRefCount - 1)
  if (styleRefCount === 0) {
    const el = document.getElementById(STYLE_ID)
    if (el) el.remove()
  }
}

/**
 * Mounts the Financials Settings tab inside piframe's Settings modal.
 */
export function mount(container: HTMLElement, ctx: SettingsTabExtensionContext): () => void {
  acquireStyles()
  const host = document.createElement('div')
  host.style.width = '100%'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(<FinancialsSettingsApp ctx={ctx} />)

  return () => {
    root.unmount()
    host.remove()
    releaseStyles()
  }
}

export default mount
