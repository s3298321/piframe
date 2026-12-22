import { createRoot, type Root } from 'react-dom/client'
import type { SettingsTabExtensionContext } from '../shared/types'
import { SettingsApp } from './SettingsApp'
import settingsCss from './settings.css?inline'

const STYLE_ELEMENT_ID = 'piframe-markdown-settings-styles'
let activeStyleMountCount = 0

function acquireStyles(): void {
  activeStyleMountCount += 1
  if (typeof document === 'undefined') return
  const existing = document.getElementById(STYLE_ELEMENT_ID)
  if (existing) {
    existing.textContent = settingsCss
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = settingsCss
  document.head.appendChild(style)
}

function releaseStyles(): void {
  activeStyleMountCount = Math.max(0, activeStyleMountCount - 1)
  if (activeStyleMountCount > 0 || typeof document === 'undefined') return
  document.getElementById(STYLE_ELEMENT_ID)?.remove()
}

/**
 * Mounts the custom Markdown Settings tab inside piframe's Settings modal.
 */
export function mount(container: HTMLElement, ctx: SettingsTabExtensionContext): () => void {
  acquireStyles()

  const host = document.createElement('div')
  host.style.width = '100%'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(<SettingsApp ctx={ctx} />)

  return () => {
    root.unmount()
    host.remove()
    releaseStyles()
  }
}

export default mount
