import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { SpacesApp } from './SpacesApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-spaces-styles'
const spacesStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = spacesStyles.acquire()
  const root = createRoot(container)
  root.render(<SpacesApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
