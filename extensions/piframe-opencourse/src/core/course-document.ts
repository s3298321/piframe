import type { CourseManifest, Module } from '../shared/types'

export const CURRENT_SCHEMA_VERSION = '1.9'
export const DEFAULT_COURSE_VERSION = '1.0.0'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function visitNodes(
  manifest: CourseManifest,
  visit: (node: Record<string, unknown>, parent: string | null, kind: string) => void
): void {
  const walk = (node: object, parent: string | null, kind: string): void => {
    const n = node as Record<string, unknown>
    visit(n, parent, kind)
    const id = String(n.nodeId ?? '')
    for (const [key, childKind] of [
      ['modules', 'module'],
      ['lessons', 'lesson'],
      ['blocks', 'block'],
      ['flashcards', 'flashcard'],
      ['options', 'option'],
      ['requirements', 'requirement'],
      ['deliverables', 'deliverable'],
      ['extra_files', 'support-file'],
      ['starter_files', 'starter-file']
    ]) {
      if (Array.isArray(n[key])) {
        for (const child of n[key] as object[]) walk(child, id || parent, childKind)
      }
    }
    if (n.project && typeof n.project === 'object') {
      walk(n.project, id, 'project-definition')
    }
  }
  for (const mod of manifest.modules) walk(mod, null, 'module')
}

/** Assigns fresh app-local UUIDs to every authored element on ZIP import, stripping any server uids. */
export function identifyManifest(manifest: CourseManifest, uuid: () => string): CourseManifest {
  const copy = structuredClone(manifest)
  delete copy.uid
  visitNodes(copy, (node) => {
    node.nodeId = uuid()
    delete node.uid
  })
  return copy
}

/** Replaces author slugs/ids with app-local nodeIds for learner progress attachment. */
export function learningManifest(manifest: CourseManifest): CourseManifest {
  const copy = structuredClone(manifest)
  visitNodes(copy, (node, _parent, kind) => {
    if (!node.nodeId) return
    if (kind === 'module' || kind === 'lesson') node.slug = node.nodeId
    if ('id' in node) node.id = node.nodeId
  })
  return copy
}

export function findAuthoredModule(manifest: CourseManifest, moduleId: string): Module | undefined {
  return manifest.modules.find((m) => m.nodeId === moduleId || m.slug === moduleId)
}
