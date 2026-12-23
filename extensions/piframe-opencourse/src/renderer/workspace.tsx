import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import type { WorkspaceExtensionContext } from '../shared/types'
import { OpenCourseApp } from './OpenCourseApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-opencourse-workspace-styles'
const workspaceStyles = createStyleManager(STYLE_ID, workspaceCss)

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  const removeStyles = workspaceStyles.acquire()
  const root = createRoot(container)
  root.render(<OpenCourseApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
