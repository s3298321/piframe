import Ajv2020 from 'ajv/dist/2020'
import type { AuthoringTarget, CourseManifest } from '../shared/types'
import {
  courseNodes,
  newDraftRef,
  portableManifest,
  validateIdentities,
  visitNodes
} from './course-document'
import { locateElement } from './course-editor'
import { courseSchema } from './schema'

// Drafts can be incomplete while authoring, but must retain valid structural shapes.
const draftSchema = structuredClone(courseSchema) as Record<string, unknown>
function relax(value: unknown): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach(relax)
    return
  }
  const obj = value as Record<string, unknown>
  delete obj.minItems
  delete obj.minLength
  if (obj.pattern === '\\S') delete obj.pattern
  Object.values(obj).forEach(relax)
}
relax(draftSchema)

const validateDraft = new Ajv2020({
  allErrors: true,
  strict: false,
  allowUnionTypes: true
}).compile(draftSchema)

/** Portable authored fields annotated with opaque `ref` handles (never exported). */
export function authoringManifest(manifest: CourseManifest): CourseManifest {
  const result = structuredClone(manifest)
  visitNodes(result, (node) => {
    node.ref = node.nodeId
    delete node.nodeId
  })
  return result
}

function withoutRefs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRefs)
  if (!value || typeof value !== 'object') return value
  const result: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'nodeId') {
      throw new Error('Use application-supplied refs; do not supply nodeId or generate UUIDs.')
    }
    if (key !== 'ref') result[key] = withoutRefs(child)
  }
  return result
}

export function parseAuthoringManifest(
  value: unknown,
  previous: CourseManifest
): CourseManifest {
  const portable = withoutRefs(value)
  if (Buffer.byteLength(JSON.stringify(portable)) > 10 * 1024 * 1024) {
    throw new Error('The draft exceeds 10 MiB.')
  }
  if (!validateDraft(portable)) {
    throw new Error(
      validateDraft.errors
        ?.slice(0, 8)
        .map((e) => `${e.instancePath || '/'}: ${e.message}`)
        .join('; ') ?? 'Invalid draft.'
    )
  }
  const result = structuredClone(value) as CourseManifest
  const known = new Set(courseNodes(previous).map((n) => n.id))
  const used = new Set<string>()
  visitNodes(result, (node) => {
    const ref = node.ref
    if (ref !== undefined && (typeof ref !== 'string' || !known.has(ref) || used.has(ref))) {
      throw new Error('Unknown or duplicate ref. Read the latest course before editing.')
    }
    node.nodeId = ref ?? newDraftRef()
    used.add(String(node.nodeId))
    delete node.ref
  })
  const issues = validateIdentities(result, previous, true)
  if (issues.length > 0) throw new Error(issues.join('; '))
  return result
}

export function validateDraftShape(manifest: CourseManifest): void {
  parseAuthoringManifest(authoringManifest(manifest), manifest)
}

export function authoringContext(
  manifest: CourseManifest,
  target: AuthoringTarget,
  draftVersion: number
) {
  if (
    !target ||
    typeof target !== 'object' ||
    !['overview', 'module', 'lesson', 'project', 'block', 'flashcard'].includes(target.kind)
  ) {
    throw new Error('Invalid authoring target.')
  }
  const location = target.kind === 'overview' ? undefined : locateElement(manifest, target.ref)
  const effectiveTarget: AuthoringTarget =
    target.kind !== 'overview' && !location ? { kind: 'overview' } : target
  const nodes = courseNodes(manifest)
  const ref = effectiveTarget.kind === 'overview' ? null : effectiveTarget.ref
  const current = nodes.find((n) => n.id === ref)
  const ancestry: Array<{ ref: string; label: string }> = []
  let parent = current?.parentId
  while (parent) {
    const node = nodes.find((n) => n.id === parent)
    if (!node) break
    ancestry.unshift({ ref: node.id, label: node.label.slice(0, 160) })
    parent = node.parentId
  }
  const navigation = nodes.filter(
    (n) => n.id !== ref && ['module', 'project', 'lesson'].includes(n.kind)
  )
  const outline = (current ? [current, ...navigation] : navigation).map((n) => ({
    ref: n.id,
    parent: n.parentId,
    kind: n.kind,
    label: n.label.slice(0, 160)
  }))
  const authored = authoringManifest(manifest)
  const selected = ref ? findRef(authored, ref) : { ...authored, modules: undefined }
  const compact = {
    target: effectiveTarget,
    label: (current?.label ?? 'Course overview').slice(0, 160),
    draftVersion,
    course: {
      title: manifest.title.slice(0, 160),
      slug: manifest.slug.slice(0, 160),
      version: manifest.version
    },
    ancestry,
    outline: [] as typeof outline,
    outlineTruncated: false,
    selected: { ref, note: 'Use course_creator_read_course to inspect the selected element.' } as unknown
  }
  if (JSON.stringify(selected).length <= 4000) compact.selected = selected
  for (const node of outline) {
    compact.outline.push(node)
    if (JSON.stringify(compact).length > 7800) {
      compact.outline.pop()
      break
    }
  }
  compact.outlineTruncated = compact.outline.length < outline.length
  return compact
}

export function findRef(value: unknown, ref: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined
  if ((value as Record<string, unknown>).ref === ref) return value as Record<string, unknown>
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const found = findRef(item, ref)
        if (found) return found
      }
    } else if (child && typeof child === 'object') {
      const found = findRef(child, ref)
      if (found) return found
    }
  }
  return undefined
}

export { portableManifest }
