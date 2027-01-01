import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { currentFormat, portableManifest, validateIdentities } from '../src/core/course-document'
import { validateManifest } from '../src/core/schema'
import { CreatorService } from '../src/main/creator-service'
import type { CourseDocument } from '../src/shared/types'

const CREATOR_FIXTURE_PROJECT = path.resolve(import.meta.dirname, '../dev-fixtures/project')
const OPENCOURSE_FIXTURE_PROJECT = path.resolve(
  import.meta.dirname,
  '../../piframe-opencourse/dev-fixtures/project'
)

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-opencourse-creator dev-fixtures', () => {
  it('loads both seeded created courses with valid manifests and RFC 4122 v4 node identities', () => {
    expect(existsSync(CREATOR_FIXTURE_PROJECT)).toBe(true)
    expect(existsSync(OPENCOURSE_FIXTURE_PROJECT)).toBe(true)

    const project = mkdtempSync(path.join(tmpdir(), 'piframe-occ-fix-'))
    tempDirs.push(project)
    cpSync(OPENCOURSE_FIXTURE_PROJECT, project, { recursive: true })
    cpSync(CREATOR_FIXTURE_PROJECT, project, { recursive: true })

    const service = new CreatorService(project, path.resolve(import.meta.dirname, '../resources'))
    const courses = service.listCourses()
    const ids = courses.map((c) => c.courseId).sort()
    expect(ids).toEqual([
      '10000001-0000-4000-8000-000000000001',
      '20000001-0000-4000-8000-000000000001'
    ])
    expect(courses.map((c) => c.slug).sort()).toEqual(['draft-python-cli', 'intro-local'])

    for (const courseId of ids) {
      const docPath = path.join(
        project,
        `.pi/piframe-extension-data/piframe-opencourse/courses/${courseId}/document.json`
      )
      const doc = JSON.parse(readFileSync(docPath, 'utf8')) as CourseDocument
      expect(doc.source).toBe('created')
      expect(doc.manifest).not.toBeNull()
      expect(validateManifest(currentFormat(portableManifest(doc.manifest!)))).toEqual([])
      expect(validateIdentities(doc.manifest!)).toEqual([])
    }
  })
})
