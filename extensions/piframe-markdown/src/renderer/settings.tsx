import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { SettingsTabExtensionContext } from '../shared/types'
import { SettingsApp } from './SettingsApp'
import settingsCss from './settings.css?inline'

const styleManager = createStyleManager('piframe-markdown-settings-styles', settingsCss)

/**
 * Mounts the custom Markdown Settings tab inside piframe's Settings modal.
 */
export function mount(container: HTMLElement, ctx: SettingsTabExtensionContext): () => void {
  const releaseStyles = styleManager.acquire()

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
