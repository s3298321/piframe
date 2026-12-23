import Ajv2020 from 'ajv/dist/2020'
import type { ErrorObject } from 'ajv'
import schema from './course-schema.json'
import type { CourseManifest, ExtraFile, ImageAttribution, ProjectModule } from '../shared/types'
import { MAX_CELL_BYTES } from '../shared/types'
import { assertSafeRelativePath } from './scaffold'

const ajv = new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true })
const validator = ajv.compile(schema)
export const courseSchema = schema

export function schemaAtLeast(version: string, minimum: string): boolean {
  const [a = 0, b = 0] = version.split('.').map(Number)
  const [c = 0, d = 0] = minimum.split('.').map(Number)
  return a > c || (a === c && b >= d)
}

function isHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function attributionIssues(attr: ImageAttribution): string[] {
  const issues: string[] = []
  if (!isHttpUrl(attr.source_url)) issues.push('source_url: must be an http or https URL')
  if (attr.author_url && !isHttpUrl(attr.author_url)) issues.push('author_url: must be an http or https URL')
  if (attr.license_url && !isHttpUrl(attr.license_url)) issues.push('license_url: must be an http or https URL')
  return issues
}

function validateProjectFiles(files: ExtraFile[]): string[] {
  const issues: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    try {
      const normalized = assertSafeRelativePath(file.path, 'starter file path')
      if (seen.has(normalized.toLowerCase())) {
        issues.push(`duplicate starter file path: ${file.path}`)
      }
      seen.add(normalized.toLowerCase())
    } catch (err) {
      issues.push((err as Error).message)
    }
  }
  return issues
}

function describeProjectLength(courseTitle: string, mod: ProjectModule): number {
  const p = mod.project
  let len = courseTitle.length + mod.title.length + p.definition.length
  for (const obj of p.objectives ?? []) len += obj.length
  for (const req of p.requirements) len += req.id.length + req.description.length
  for (const del of p.deliverables) {
    len += del.id.length + del.title.length + del.description.length
    for (const c of del.acceptance_criteria) len += c.length
  }
  return len
}

function describe(err: ErrorObject): string {
  const field =
    err.keyword === 'required' ? '/' + (err.params as { missingProperty: string }).missingProperty : ''
  const path = err.instancePath + field || '(root)'
  if (err.schemaPath.startsWith('#/allOf/0/then')) {
    return `${path}: Python cells and notebooks require schema_version 1.7 or later`
  }
  if (err.schemaPath.startsWith('#/allOf/1/then')) {
    return `${path}: LaTeX blocks require schema_version 1.9 or later`
  }
  if (err.instancePath === '/version' && err.keyword === 'pattern') {
    return '/version: use three numbers, MAJOR.MINOR.PATCH, such as 1.2.0'
  }
  if (err.keyword === 'enum' && err.instancePath.endsWith('/runtime/language')) {
    return `${path}: Only Python exercises are supported`
  }
  if (
    err.keyword === 'pattern' &&
    (err.instancePath.endsWith('/runtime/version') || err.instancePath === '/python_version')
  ) {
    return `${path}: Minimum Python version must be MAJOR.MINOR[.PATCH] or >=MAJOR.MINOR[.PATCH]`
  }
  if (err.keyword === 'additionalProperties') {
    return `${path}: unknown field "${(err.params as { additionalProperty: string }).additionalProperty}"`
  }
  if (err.keyword === 'oneOf') {
    return `${path}: does not match a supported module or block type`
  }
  return `${path}: ${err.message ?? 'invalid'}`
}

export function validateManifest(manifest: unknown): string[] {
  if (validator(manifest)) {
    const course = manifest as unknown as CourseManifest
    const issues: string[] = []
    if (course.notebook && !schemaAtLeast(course.schema_version, '1.7')) {
      issues.push('/notebook: notebooks require schema_version 1.7 or later')
    }
    const encoder = new TextEncoder()
    for (const [index, cell] of (course.notebook?.cells ?? []).entries()) {
      if (encoder.encode(cell.content).length > MAX_CELL_BYTES) {
        issues.push(`/notebook/cells/${index}/content: cell source exceeds the 1 MiB limit`)
      }
    }
    const slugs = new Set<string>()
    for (const [moduleIndex, mod] of course.modules.entries()) {
      if (slugs.has(mod.slug)) issues.push(`duplicate module slug: ${mod.slug}`)
      slugs.add(mod.slug)
      if (mod.type !== 'project') {
        for (const [lessonIndex, lesson] of mod.lessons.entries()) {
          const cardIds = new Set<string>()
          for (const [cardIndex, card] of (lesson.flashcards ?? []).entries()) {
            const p = `/modules/${moduleIndex}/lessons/${lessonIndex}/flashcards/${cardIndex}`
            if (!schemaAtLeast(course.schema_version, '1.4')) {
              issues.push(`${p}: flashcards require schema_version 1.4 or later`)
            }
            if (cardIds.has(card.id)) {
              issues.push(`${p}/id: duplicate flashcard id "${card.id}" in this lesson`)
            }
            cardIds.add(card.id)
          }
          const blockSlugs = new Set<string>()
          for (const [blockIndex, block] of lesson.blocks.entries()) {
            if (block.type === 'image' && block.attribution) {
              const p = `/modules/${moduleIndex}/lessons/${lessonIndex}/blocks/${blockIndex}/attribution`
              if (!schemaAtLeast(course.schema_version, '1.8')) {
                issues.push(`${p}: image credits require schema_version 1.8 or later`)
              }
              issues.push(...attributionIssues(block.attribution).map((issue) => `${p}/${issue}`))
            }
            if (block.type === 'python-cell' && !schemaAtLeast(course.schema_version, '1.7')) {
              issues.push(
                `/modules/${moduleIndex}/lessons/${lessonIndex}/blocks/${blockIndex}: Python cells require schema_version 1.7 or later`
              )
            }
            if (block.type === 'python-cell' && encoder.encode(block.content).length > MAX_CELL_BYTES) {
              issues.push(
                `/modules/${moduleIndex}/lessons/${lessonIndex}/blocks/${blockIndex}/content: cell source exceeds the 1 MiB limit`
              )
            }
            if (blockSlugs.has(block.slug)) {
              issues.push(
                `/modules/${moduleIndex}/lessons/${lessonIndex}/blocks/${blockIndex}/slug: duplicate block slug "${block.slug}" in this lesson`
              )
            }
            blockSlugs.add(block.slug)
          }
        }
        continue
      }
      if (!schemaAtLeast(course.schema_version, '1.3')) {
        issues.push('Project modules require schema_version 1.3 or later')
      }
      for (const [label, entries] of [
        ['requirement', mod.project.requirements],
        ['deliverable', mod.project.deliverables]
      ] as const) {
        const ids = new Set<string>()
        for (const entry of entries) {
          if (ids.has(entry.id)) issues.push(`${mod.slug}: duplicate ${label} id: ${entry.id}`)
          ids.add(entry.id)
        }
      }
      issues.push(...validateProjectFiles(mod.project.starter_files ?? []))
      if (describeProjectLength(course.title, mod) > 48_000) {
        issues.push(`${mod.slug}: project definition exceeds the 48000 character context limit`)
      }
    }
    return issues
  }

  const errors = validator.errors ?? []
  const seen = new Set<string>()
  const out: string[] = []
  for (const err of errors) {
    const msg = describe(err)
    if (!seen.has(msg)) {
      seen.add(msg)
      out.push(msg)
    }
  }
  return out.slice(0, 25)
}

export function isCourseManifest(value: unknown): value is CourseManifest {
  return validateManifest(value).length === 0
}
