import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { GymApp } from './GymApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-gym-styles'
const gymStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = gymStyles.acquire()
  const root = createRoot(container)
  root.render(<GymApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
