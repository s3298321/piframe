import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { DietApp } from './DietApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-diet-styles'
const dietStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = dietStyles.acquire()
  const root = createRoot(container)
  root.render(<DietApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
