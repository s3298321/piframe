import { createRoot, type Root } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { SettingsTabExtensionContext } from '../shared/types'
import { SettingsApp } from './SettingsApp'
import calendarCss from './styles.css?inline'

const STYLE_ID = 'piframe-calendar-settings-styles'
const calendarStyles = createStyleManager(STYLE_ID, calendarCss)

export function mount(container: HTMLElement, ctx: SettingsTabExtensionContext): () => void {
  const removeStyles = calendarStyles.acquire()
  const host = document.createElement('div')
  host.style.width = '100%'
  container.appendChild(host)

  const root: Root = createRoot(host)
  root.render(<SettingsApp ctx={ctx} />)

  return () => {
    root.unmount()
    host.remove()
    removeStyles()
  }
}

export default mount
