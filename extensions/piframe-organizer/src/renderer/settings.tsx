import { createRoot, type Root } from 'react-dom/client'
import type { SettingsTabExtensionContext } from '../shared/types'
import { SettingsApp } from './SettingsApp'

/**
 * Mounts the Organizer Settings tab inside piframe's Settings modal.
 */
export function mount(container: HTMLElement, ctx: SettingsTabExtensionContext): () => void {
  const host = document.createElement('div')
  host.style.width = '100%'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(<SettingsApp ctx={ctx} />)

  return () => {
    root.unmount()
    host.remove()
  }
}

export default mount
