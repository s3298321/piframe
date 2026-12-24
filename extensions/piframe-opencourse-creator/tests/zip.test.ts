import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractArchiveBuffer, extractArchiveFile } from '../src/main/unzip'
import { buildPortableCourseArchiveBytes } from '../src/main/zip-export'
import type { CourseDocument, CourseManifest } from '../src/shared/types'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'piframe-creator-zip-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSampleManifest(): CourseManifest {
  return {
    schema_version: '1.9',
    slug: 'sample-zip-course',
    title: 'Sample ZIP Course',
    version: '1.0.0',
    description: 'Testing zero-dependency ZIP export and import.',
    cover_image: 'assets/cover.png',
    modules: [
      {
        slug: 'intro',
        title: 'Introduction',
        lessons: [
          {
            slug: 'welcome',
            title: 'Welcome',
            blocks: [
              {
                slug: 'hello',
                type: 'markdown',
                content: 'Hello from a pure Node zlib archive.'
              },
              {
                slug: 'diagram',
                type: 'image',
                src: 'assets/cover.png',
                alt: 'Cover image'
              }
            ]
          }
        ]
      }
    ]
  }
}

describe('zero-dep ZIP export & streaming extraction (piframe-opencourse-creator)', () => {
  it('exports a portable ZIP without OS binaries and round-trips cleanly via buffer and file', async () => {
    const pkgDir = makeTempDir()
    mkdirSync(path.join(pkgDir, 'assets'), { recursive: true })
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02])
    writeFileSync(path.join(pkgDir, 'assets/cover.png'), pngBytes)
    writeFileSync(path.join(pkgDir, 'assets/unused.txt'), 'uncommitted file')
    writeFileSync(path.join(pkgDir, 'notes.md'), '# Notes\n\nSome markdown content.\n')

    const manifest = makeSampleManifest()
    const doc: CourseDocument = {
      version: 1,
      courseId: 'test-course-id',
      revision: 1,
      source: 'created',
      manifest,
      attachments: [
        {
          id: 'att-unused',
          entry: 'assets/unused.txt',
          files: ['assets/unused.txt'],
          managed: true
        }
      ],
      importedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }

    const { bytes, filename } = await buildPortableCourseArchiveBytes({
      document: doc,
      packageDir: pkgDir,
      enumeratePackageFiles: () => ['assets/cover.png', 'assets/unused.txt', 'notes.md']
    })

    expect(filename).toBe('sample-zip-course.zip')
    expect(bytes[0]).toBe(0x50) // 'P'
    expect(bytes[1]).toBe(0x4b) // 'K'

    // Extract from buffer
    const outBuf = makeTempDir()
    const resBuf = await extractArchiveBuffer(bytes, outBuf)
    expect(resBuf.error).toBeUndefined()
    expect(JSON.parse(readFileSync(path.join(outBuf, 'course.json'), 'utf8')).slug).toBe(
      'sample-zip-course'
    )
    expect(readFileSync(path.join(outBuf, 'assets/cover.png'))).toEqual(pngBytes)
    expect(readFileSync(path.join(outBuf, 'notes.md'), 'utf8')).toBe(
      '# Notes\n\nSome markdown content.\n'
    )
    expect(existsSync(path.join(outBuf, 'assets/unused.txt'))).toBe(false)

    // Extract from file
    const zipFile = path.join(makeTempDir(), filename)
    writeFileSync(zipFile, bytes)
    const outFile = makeTempDir()
    const resFile = await extractArchiveFile(zipFile, outFile)
    expect(resFile.error).toBeUndefined()
    expect(readFileSync(path.join(outFile, 'assets/cover.png'))).toEqual(pngBytes)
  })

  it('rejects export when a referenced attachment is missing', async () => {
    const pkgDir = makeTempDir()
    const manifest = makeSampleManifest()
    const doc: CourseDocument = {
      version: 1,
      courseId: 'test-course-id',
      revision: 1,
      source: 'created',
      manifest,
      attachments: [],
      importedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }

    await expect(
      buildPortableCourseArchiveBytes({
        document: doc,
        packageDir: pkgDir,
        enumeratePackageFiles: () => []
      })
    ).rejects.toThrow(/Missing attachment: assets\/cover\.png/)
  })
})
