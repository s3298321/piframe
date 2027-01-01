import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import activate from '../src/main/index'
import type {
  CourseProgress,
  CourseView,
  DocumentImportResult,
  DocumentSearch,
  ExerciseSession,
  ImportResult,
  NotebookDocument,
  PiframeMainContext,
  ProjectWorkspace,
  QuizVerdict,
  ReviewSession,
  RunTestsResult
} from '../src/shared/types'

/** Builds a minimal valid uncompressed ZIP buffer in pure JS for testing. */
function makeStoredZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[i] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }

  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const [name, raw] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw)
    const crc = crc32(dataBuf)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(dataBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    localParts.push(local, dataBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(dataBuf.length, 20)
    central.writeUInt32LE(dataBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length + dataBuf.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(centralParts.length, 8)
  eocd.writeUInt16LE(centralParts.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return new Uint8Array(Buffer.concat([...localParts, centralDir, eocd]))
}

/** Builds a minimal valid 1-page PDF containing the given ASCII text. */
function makeMinimalPdf(text: string): Uint8Array {
  const escaped = text.replace(/([()\\])/g, '\\$1')
  const stream = `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'))
    pdf += obj
  }
  const xrefPos = Buffer.byteLength(pdf, 'ascii')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return new Uint8Array(Buffer.from(pdf, 'ascii'))
}

function findSystemPython3(): string | null {
  for (const candidate of ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']) {
    if (!existsSync(candidate)) continue
    try {
      execFileSync(candidate, ['-c', 'import sys; assert sys.version_info[0] >= 3'], { timeout: 3000 })
      return candidate
    } catch {
      // continue
    }
  }
  return null
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

describe('piframe-opencourse file-backed backend integration', () => {
  let projectDir: string
  let rpcMap: Map<string, (params: unknown) => Promise<unknown> | unknown>
  let dispose: () => Promise<void>

  const call = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    const fn = rpcMap.get(method)
    if (!fn) throw new Error(`Missing RPC ${method}`)
    return (await fn(params)) as T
  }

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-oc-project-'))
    rpcMap = new Map()
    const ctx: PiframeMainContext = {
      extensionId: 'piframe-opencourse',
      extensionDir: path.resolve(import.meta.dirname, '..'),
      projectPath: projectDir,
      registerRpc: (method, handler) => {
        rpcMap.set(method, handler)
      },
      emit: () => {}
    }
    dispose = activate(ctx)
  })

  afterEach(async () => {
    await dispose()
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('imports a course ZIP into plain files (zero DB), grades quizzes, enforces Python env gate, runs Python, scaffolds projects, and runs FSRS review', async () => {
    // Opening a clean project must NOT eagerly create .piframe/ or viz-bridge.js
    expect(existsSync(path.join(projectDir, '.piframe'))).toBe(false)
    expect(existsSync(path.join(projectDir, '.pi'))).toBe(false)

    const manifest = {
      schema_version: '1.9',
      slug: 'async-mini',
      title: 'Mini Async Course',
      version: '1.0.0',
      notebook: { cells: [{ content: 'x = 41' }] },
      modules: [
        {
          slug: 'basics',
          title: 'Basics',
          lessons: [
            {
              slug: 'l1',
              title: 'Lesson One',
              blocks: [
                { type: 'markdown', slug: 'intro', content: 'Welcome to Mini Async.' },
                { type: 'visualization', slug: 'v1', src: 'assets/viz/demo/index.html', title: 'Demo Viz' },
                { type: 'python-cell', slug: 'py1', content: 'print(2 + 3)' },
                {
                  type: 'quiz',
                  slug: 'q1',
                  id: 'quiz-one',
                  kind: 'single',
                  question: 'Pick yes',
                  options: [
                    { id: 'yes', text: 'Yes', correct: true },
                    { id: 'no', text: 'No', correct: false }
                  ],
                  explanation: 'Yes is right.'
                },
                {
                  type: 'exercise',
                  slug: 'e1',
                  id: 'ex-hello',
                  title: 'Say Hello',
                  prompt: 'Print hello world',
                  starter_code: 'print("wrong")\n',
                  solution: 'print("hello world")\n',
                  expected_output: 'hello world\n',
                  verification_instructions: 'Prints hello world'
                }
              ],
              flashcards: [
                { id: 'card-1', question: 'Q1?', answer: 'A1!' }
              ]
            }
          ]
        },
        {
          type: 'project',
          slug: 'capstone',
          title: 'Capstone Project',
          project: {
            definition: 'Build a CLI tool.',
            requirements: [{ id: 'r1', description: 'Run cleanly' }],
            deliverables: [
              {
                id: 'd1',
                title: 'Main script',
                description: 'Entry point',
                paths: ['main.py'],
                acceptance_criteria: ['Prints greeting']
              }
            ],
            starter_files: [{ path: 'main.py', content: 'print("starter")\n' }]
          }
        }
      ]
    }

    const zipBytes = makeStoredZip({
      'course.json': JSON.stringify(manifest),
      'assets/viz/demo/index.html': '<!doctype html><html><body><p>Viz text</p></body></html>'
    })

    const imported = await call<ImportResult>('courses.importBytes', { bytes: zipBytes })
    expect(imported.status).toBe('ok')
    if (imported.status !== 'ok') return
    const courseId = imported.courseId

    // Verify zero SQLite/DB files exist anywhere in the project!
    const allFiles = walkFiles(projectDir)
    expect(allFiles.some((f) => f.endsWith('.db') || f.endsWith('.sqlite'))).toBe(false)

    // Verify viz-bridge was lazily written with a .gitignore covering it
    expect(
      existsSync(path.join(projectDir, '.piframe/extension-data/piframe-opencourse/viz-bridge.js'))
    ).toBe(true)
    expect(
      readFileSync(
        path.join(projectDir, '.piframe/extension-data/piframe-opencourse/.gitignore'),
        'utf8'
      )
    ).toBe('viz-bridge.js\n')
    const vizHtml = readFileSync(
      path.join(
        projectDir,
        '.pi/piframe-extension-data/piframe-opencourse/courses',
        courseId,
        'package/assets/viz/demo/index.html'
      ),
      'utf8'
    )
    expect(vizHtml).toContain('data-opencourse-bridge')

    // Verify CourseView strips quiz answers & exercise solutions
    const courseView = await call<CourseView>('courses.get', { courseId })
    expect(JSON.stringify(courseView)).not.toContain('Yes is right.')
    expect(JSON.stringify(courseView)).not.toContain('print("hello world")')

    const lessonMod = courseView.modules[0]!
    if (lessonMod.type === 'project') throw new Error('Expected lesson module')
    const lesson = lessonMod.lessons[0]!
    const quizBlock = lesson.blocks.find((b) => b.type === 'quiz')!
    const exBlock = lesson.blocks.find((b) => b.type === 'exercise')!
    const pyBlock = lesson.blocks.find((b) => b.type === 'python-cell')!

    // Submit quiz
    const verdict = await call<QuizVerdict>('quiz.submit', {
      courseId,
      blockId: quizBlock.id,
      answers: [quizBlock.options![0]!.id]
    })
    expect(verdict.isCorrect).toBe(true)
    expect(verdict.explanation).toBe('Yes is right.')

    // Hard Python environment gate: refuses to run notebook, lesson python-cell, or exercise when unselected!
    const nb = await call<NotebookDocument>('notebook.get', { courseId })
    await expect(
      call('notebook.runCell', {
        target: { courseId, cellId: nb.cells[0]!.id, kind: 'notebook', requestId: 'req-1' }
      })
    ).rejects.toThrow(/No Python environment is selected/i)

    await expect(
      call('notebook.runCell', {
        target: { courseId, cellId: pyBlock.nodeId!, kind: 'lesson', requestId: 'req-2' },
        code: 'print(1)'
      })
    ).rejects.toThrow(/No Python environment is selected/i)

    const exSession = await call<ExerciseSession>('exercise.open', {
      courseId,
      blockId: exBlock.id
    })
    const noEnvRun = await call<RunTestsResult>('exercise.runTests', {
      courseId,
      blockId: exBlock.id,
      content: 'print("hello world")\n',
      expectedMtimeMs: exSession.mtimeMs
    })
    expect(noEnvRun.status).toBe('no-env')

    // Select an existing system Python 3 (if installed) and execute notebook, lesson cell, and exercise!
    const sysPy = findSystemPython3()
    if (sysPy) {
      await call('env.select', { courseId, pythonPath: sysPy, setAsProjectDefault: true })

      // Persistent course notebook execution across two cells
      const saveRes = await call<{ ok: boolean; document: NotebookDocument }>('notebook.save', {
        courseId,
        revision: nb.revision,
        cells: [
          { id: nb.cells[0]!.id, content: 'x = 41' },
          { id: 'cell-2', content: 'print(x + 1)' }
        ]
      })
      expect(saveRes.ok).toBe(true)

      const run1 = await call<{ status: string }>('notebook.runCell', {
        target: { courseId, cellId: nb.cells[0]!.id, kind: 'notebook', requestId: 'req-nb-1' }
      })
      expect(run1.status).toBe('complete')

      const run2 = await call<{ status: string; outputs: Array<{ output_type: string; text?: string }> }>(
        'notebook.runCell',
        {
          target: { courseId, cellId: 'cell-2', kind: 'notebook', requestId: 'req-nb-2' }
        }
      )
      expect(run2.status).toBe('complete')
      expect(run2.outputs.some((o) => o.output_type === 'stream' && o.text?.includes('42'))).toBe(true)

      // Inline lesson python-cell execution
      const lessonRun = await call<{ status: string; outputs: Array<{ output_type: string; text?: string }> }>(
        'notebook.runCell',
        {
          target: { courseId, cellId: pyBlock.nodeId!, kind: 'lesson', requestId: 'req-ls-1' },
          code: 'print(2 + 3)'
        }
      )
      expect(lessonRun.status).toBe('complete')
      expect(lessonRun.outputs.some((o) => o.text?.includes('5'))).toBe(true)

      // Exercise check passes and marks sticky completion in progress.json
      const latestEx = await call<{ content: string; mtimeMs: number }>('exercise.read', {
        courseId,
        blockId: exBlock.id
      })
      const passRun = await call<RunTestsResult>('exercise.runTests', {
        courseId,
        blockId: exBlock.id,
        content: 'print("hello world")\n',
        expectedMtimeMs: latestEx.mtimeMs
      })
      expect(passRun.status).toBe('ok')
      if (passRun.status === 'ok') {
        expect(passRun.outcome.exitCode).toBe(0)
        expect(passRun.progress.exercises[exBlock.id]?.completedAt).toBeDefined()
      }
    }

    // Complete lesson to unlock default flashcard, then run FSRS review + personal card
    await call<CourseProgress>('progress.toggleLesson', {
      courseId,
      moduleId: lessonMod.slug,
      lessonId: lesson.slug
    })
    await call('personalCards.create', {
      target: { kind: 'course', id: courseId },
      question: 'Personal Q',
      answer: 'Personal A'
    })
    const reviewSession = await call<ReviewSession>('review.start', {
      target: { kind: 'course', id: courseId },
      count: 10
    })
    expect(reviewSession.total).toBe(2)
    expect(reviewSession.card).not.toBeNull()
    const revealed = await call<{ answer: string }>('review.reveal', {
      sessionId: reviewSession.id,
      cardId: reviewSession.card!.id
    })
    expect(revealed.answer.length).toBeGreaterThan(0)
    const rated = await call<ReviewSession>('review.rate', {
      sessionId: reviewSession.id,
      cardId: reviewSession.card!.id,
      rating: 'good'
    })
    expect(rated.reviewed).toBe(1)

    // Course Project scaffolding
    const projectMod = courseView.modules[1]!
    const projWs = await call<ProjectWorkspace>('project.open', {
      courseId,
      moduleId: projectMod.slug
    })
    expect(projWs.missing).toBe(false)
    expect(readFileSync(path.join(projWs.directory, 'main.py'), 'utf8')).toContain('starter')

    // Remove course cleanly
    await call('courses.remove', { courseId })
    expect(await call('courses.list')).toEqual([])
  })

  it('imports a PDF document, indexes its text via document-worker.mjs into pages.json, and searches it without any DB', async () => {
    const pdfBytes = makeMinimalPdf('Hello OpenCourse PDF Searchable Text')
    const res = await call<DocumentImportResult>('documents.importBytes', {
      filename: 'guide.pdf',
      bytes: pdfBytes
    })
    expect(res.status).toBe('ok')
    expect(res.duplicate).toBe(false)
    const docId = res.document.id

    // Duplicate detection by SHA-256 fingerprint
    const dup = await call<DocumentImportResult>('documents.importBytes', {
      filename: 'guide-copy.pdf',
      bytes: pdfBytes
    })
    expect(dup.duplicate).toBe(true)
    expect(dup.document.id).toBe(docId)

    // Wait for background worker to finish indexing (if dist/piframe/document-worker.mjs is built)
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const view = await call<{ status: string; pages: number }>('documents.get', { id: docId })
      if (view.status === 'ready' || view.status === 'error') break
      await new Promise((r) => setTimeout(r, 80))
    }

    const finalDoc = await call<{ status: string; pages: number; error: string | null }>('documents.get', {
      id: docId
    })
    expect(finalDoc.status).toBe('ready')
    expect(finalDoc.pages).toBe(1)

    const search = await call<DocumentSearch>('documents.search', {
      id: docId,
      query: 'OpenCourse Searchable'
    })
    expect(search.hits).toHaveLength(1)
    expect(search.hits[0]?.page).toBe(1)

    // Progress & rename
    const updated = await call<{ title: string; readPage: number }>('documents.setProgress', {
      id: docId,
      page: 1
    })
    expect(updated.readPage).toBe(1)

    await call('documents.remove', { id: docId })
    expect(await call('documents.list')).toEqual([])
  })

  it('enforces project trust via ctx.settings when reading and persisting Python interpreter config', async () => {
    const trustedProject = mkdtempSync(path.join(tmpdir(), 'piframe-oc-trust-'))
    const localRpc = new Map<string, (params: unknown) => Promise<unknown> | unknown>()
    let trusted = false
    const backing: Record<string, unknown> = {}
    const mockSettings: NonNullable<PiframeMainContext['settings']> = {
      getAll: (scope) => (scope === 'project' && !trusted ? {} : { ...backing }),
      get: (key, scope) => (scope === 'project' && !trusted ? undefined : backing[key]),
      set: (key, value, scope) => {
        if (scope === 'project' && !trusted) {
          throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
        }
        backing[key] = value
      },
      delete: (key, scope) => {
        if (scope === 'project' && !trusted) {
          throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
        }
        delete backing[key]
      },
      reset: (scope) => {
        if (scope === 'project' && !trusted) {
          throw new Error('Cannot save project-local extension settings: the current project is not trusted.')
        }
        for (const k of Object.keys(backing)) delete backing[k]
      }
    }

    const localDispose = activate({
      extensionId: 'piframe-opencourse',
      extensionDir: path.resolve(import.meta.dirname, '..'),
      projectPath: trustedProject,
      registerRpc: (method, handler) => {
        localRpc.set(method, handler)
      },
      emit: () => {},
      settings: mockSettings
    })

    const localCall = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const fn = localRpc.get(method)
      if (!fn) throw new Error(`Missing RPC ${method}`)
      return (await fn(params)) as T
    }

    try {
      const discovered = await localCall<Array<{ pythonPath: string; status: string }>>(
        'env.discover'
      )
      const readyPy = discovered.find((e) => e.status === 'ready')?.pythonPath
      if (!readyPy) return

      await expect(
        localCall('env.select', { pythonPath: readyPy, setAsProjectDefault: true })
      ).rejects.toThrow(/not trusted/i)

      trusted = true
      await localCall('env.select', { pythonPath: readyPy, setAsProjectDefault: true })
      const selTrusted = await localCall<{ pythonPath: string | null; source: string }>('env.getSelection', {})
      expect(selTrusted.source).toBe('project')
      expect(selTrusted.pythonPath).toBeTruthy()

      trusted = false
      const selUntrusted = await localCall<{ pythonPath: string | null; source: string }>('env.getSelection', {})
      expect(selUntrusted.source).toBe('none')
      expect(selUntrusted.pythonPath).toBeNull()
    } finally {
      await localDispose()
      rmSync(trustedProject, { recursive: true, force: true })
    }
  })

  it('upgrades legacy piframe-asset://vault/ viz-bridge script tags when opening an already-imported course', async () => {
    const courseId = '22222222-2222-4222-8222-222222222222'
    const courseRoot = path.join(
      projectDir,
      '.pi/piframe-extension-data/piframe-opencourse/courses',
      courseId
    )
    const vizRel = 'assets/viz/legacy/index.html'
    const vizPath = path.join(courseRoot, 'package', vizRel)
    mkdirSync(path.dirname(vizPath), { recursive: true })
    writeFileSync(
      vizPath,
      '<!doctype html><html><body><p>Legacy Viz</p><style data-opencourse-bridge>::highlight(oc-ask-quote) { background: rgba(160, 160, 168, 0.32); }</style><script data-opencourse-bridge src="piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js"></script></body></html>',
      'utf8'
    )
    writeFileSync(
      path.join(courseRoot, 'document.json'),
      JSON.stringify({
        version: 1,
        courseId,
        revision: 1,
        source: 'imported',
        importedAt: new Date().toISOString(),
        manifest: {
          schema_version: '1.9',
          slug: 'legacy-course',
          title: 'Legacy Course',
          version: '1.0.0',
          modules: [
            {
              slug: 'basics',
              title: 'Basics',
              lessons: [
                {
                  slug: 'l1',
                  title: 'Lesson One',
                  blocks: [
                    { type: 'visualization', slug: 'v1', src: vizRel, title: 'Legacy Viz' }
                  ]
                }
              ]
            }
          ]
        }
      }),
      'utf8'
    )

    const view = await call<CourseView>('courses.get', { courseId })
    expect(view.courseId).toBe(courseId)

    const upgraded = readFileSync(vizPath, 'utf8')
    expect(upgraded).toContain(
      'src="piframe-asset://project/.piframe/extension-data/piframe-opencourse/viz-bridge.js"'
    )
    expect(upgraded).not.toContain('piframe-asset://vault/')
    expect(upgraded.match(/<script\b[^>]*\bdata-opencourse-bridge\b[^>]*>/gi)).toHaveLength(1)
    expect(
      existsSync(path.join(projectDir, '.piframe/extension-data/piframe-opencourse/viz-bridge.js'))
    ).toBe(true)

    await call<CourseView>('courses.get', { courseId })
    const secondRead = readFileSync(vizPath, 'utf8')
    expect(secondRead).toBe(upgraded)
    expect(secondRead.match(/<script\b[^>]*\bdata-opencourse-bridge\b[^>]*>/gi)).toHaveLength(1)
  })
})
