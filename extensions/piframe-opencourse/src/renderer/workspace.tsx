import { createRoot } from 'react-dom/client'
import type { WorkspaceExtensionContext } from '../shared/types'
import { OpenCourseApp } from './OpenCourseApp'
import workspaceCss from './styles.css?inline'

const STYLE_ID = 'piframe-opencourse-workspace-styles'

function ensureStyles(doc: Document): void {
  const existing = doc.getElementById(STYLE_ID)
  if (existing) {
    if (existing.textContent !== workspaceCss) {
      existing.textContent = workspaceCss
    }
    return
  }
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = workspaceCss
  doc.head.appendChild(style)
}

export default function mount(
  container: HTMLElement,
  ctx: WorkspaceExtensionContext
): () => void {
  ensureStyles(container.ownerDocument)
  const root = createRoot(container)
  root.render(<OpenCourseApp ctx={ctx} />)
  return () => {
    root.unmount()
  }
}
