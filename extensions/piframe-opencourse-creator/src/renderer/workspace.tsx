import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { CreatorApp } from './CreatorApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-opencourse-creator-workspace-styles'
const workspaceStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = workspaceStyles.acquire()
  const root = createRoot(container)
  root.render(<CreatorApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
