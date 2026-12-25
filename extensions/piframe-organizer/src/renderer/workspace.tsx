import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { OrganizerApp } from './OrganizerApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-organizer-styles'
const organizerStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = organizerStyles.acquire()
  const root = createRoot(container)
  root.render(<OrganizerApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
