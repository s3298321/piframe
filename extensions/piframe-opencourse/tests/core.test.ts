import { describe, expect, it } from 'vitest'
import { identifyManifest } from '../src/core/course-document'
import { searchDocumentPages } from '../src/core/documents/search'
import { grade } from '../src/core/grading'
import { classifyEntry, stripCommonRoot } from '../src/core/import'
import { buildCourse, toCourseView } from '../src/core/manifest'
import {
  emptyProgress,
  recordExerciseRun,
  summarizeLibraryProgress,
  toggleLesson
} from '../src/core/progress'
import { deserializeCard, reviewQueue, scheduleCard, serializeCard, summarizeReview } from '../src/core/review'
import { validateManifest } from '../src/core/schema'
import { planPythonExercise, resolveRuntime } from '../src/core/toolchains/python'
import { injectVizBridge, parseVizMessage, VIZ_SOURCE } from '../src/core/vizbridge'
import type { CourseManifest, ExerciseBlock, QuizBlock } from '../src/shared/types'

function sampleManifest(): CourseManifest {
  return {
    schema_version: '1.9',
    slug: 'demo-course',
    title: 'Demo Course',
    version: '1.0.0',
    subject: 'Computer Science',
    notebook: { cells: [{ content: 'x = 1\nprint(x)' }] },
    modules: [
      {
        slug: 'mod-1',
        title: 'Module 1',
        lessons: [
          {
            slug: 'lesson-1',
            title: 'Intro',
            blocks: [
              { type: 'markdown', slug: 'b1', content: '# Hello' },
              { type: 'latex', slug: 'b2', content: 'E = mc^2' },
              { type: 'python-cell', slug: 'b3', content: 'print(2 + 2)' },
              {
                type: 'quiz',
                slug: 'q1',
                id: 'quiz-1',
                kind: 'single',
                question: 'What is 2+2?',
                options: [
                  { id: 'a', text: '3', correct: false },
                  { id: 'b', text: '4', correct: true }
                ],
                explanation: 'SECRET_EXPLANATION_4'
              },
              {
                type: 'exercise',
                slug: 'e1',
                id: 'ex-1',
                title: 'Print hi',
                prompt: 'Print hi',
                starter_code: 'print("todo")',
                solution: 'SECRET_SOLUTION_HI',
                expected_output: 'hi\n',
                verification_instructions: 'Output must be hi'
              }
            ],
            flashcards: [
              { id: 'fc-1', question: 'What is 2+2?', answer: 'SECRET_FLASHCARD_4' }
            ]
          }
        ]
      }
    ]
  }
}

describe('piframe-opencourse pure core', () => {
  it('validates v1.9 manifest and strips spoilers from CourseView', () => {
    const manifest = sampleManifest()
    expect(validateManifest(manifest)).toEqual([])

    let counter = 0
    const identified = identifyManifest(
      manifest,
      () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
    )
    const course = buildCourse(identified, '/tmp/pkg', (rel) => `piframe-asset://project/${rel}`, 'cid-1')
    const view = toCourseView(course)
    const serialized = JSON.stringify(view)

    expect(serialized).not.toContain('SECRET_EXPLANATION_4')
    expect(serialized).not.toContain('SECRET_SOLUTION_HI')
    expect(serialized).not.toContain('SECRET_FLASHCARD_4')
    expect(view.hasNotebook).toBe(true)
    expect(view.hasPythonContent).toBe(true)
  })

  it('rejects zip-slip, symlinks, and disallowed file extensions in archives', () => {
    expect(classifyEntry('../evil.json', { isSymlink: false, size: 10 }).kind).toBe('reject')
    expect(classifyEntry('/abs/path.json', { isSymlink: false, size: 10 }).kind).toBe('reject')
    expect(classifyEntry('assets/link.png', { isSymlink: true, size: 10 }).kind).toBe('reject')
    expect(classifyEntry('run.command', { isSymlink: false, size: 10 }).kind).toBe('reject')
    expect(classifyEntry('__MACOSX/._course.json', { isSymlink: false, size: 10 }).kind).toBe('skip')
    expect(classifyEntry('assets/viz/index.html', { isSymlink: false, size: 500 }).kind).toBe('file')
    expect(stripCommonRoot(['my-course/course.json', 'my-course/assets/a.png'])).toBe('my-course')
    expect(stripCommonRoot(['course.json', 'assets/a.png'])).toBeNull()
  })

  it('grades single, multiple, and normalized text quizzes', () => {
    const textQuiz: QuizBlock = {
      type: 'quiz',
      slug: 'q',
      id: 'q',
      kind: 'text',
      question: 'Keyword?',
      answers: ['await']
    }
    expect(grade(textQuiz, ['The `await`!']).isCorrect).toBe(true)
    expect(grade(textQuiz, ['async']).isCorrect).toBe(false)

    const multiQuiz: QuizBlock = {
      type: 'quiz',
      slug: 'q2',
      id: 'q2',
      kind: 'multiple',
      question: 'Pick evens',
      options: [
        { id: '1', text: '1', correct: false },
        { id: '2', text: '2', correct: true },
        { id: '4', text: '4', correct: true }
      ]
    }
    expect(grade(multiQuiz, ['4', '2']).isCorrect).toBe(true)
    expect(grade(multiQuiz, ['2']).isCorrect).toBe(false)
  })

  it('tracks sticky exercise completion and library progress', () => {
    const manifest = sampleManifest()
    const course = buildCourse(manifest, '/tmp', (r) => r, 'c1')
    const view = toCourseView(course)
    let p = emptyProgress('c1')

    p = recordExerciseRun(p, 'ex-1', true)
    expect(p.exercises['ex-1']?.completedAt).toBeDefined()
    p = recordExerciseRun(p, 'ex-1', false)
    // Sticky completion stays true even after a later failing run
    expect(p.exercises['ex-1']?.completedAt).toBeDefined()
    expect(p.exercises['ex-1']?.lastRun?.passed).toBe(false)

    p = toggleLesson(p, 'mod-1', 'lesson-1')
    const lib = summarizeLibraryProgress(view, p)
    expect(lib.progressPercent).toBe(100)
    expect(lib.progressStatus).toBe('completed')
  })

  it('schedules FSRS flashcards and prioritizes due then new cards', () => {
    const now = new Date('2026-01-01T12:00:00Z')
    const scheduled = scheduleCard(undefined, 'good', now)
    const roundtripped = deserializeCard(serializeCard(scheduled.card))
    expect(roundtripped.reps).toBe(1)

    const overdue = {
      ...roundtripped,
      due: new Date('2025-12-31T12:00:00Z')
    }
    const queue = reviewQueue(
      [
        { id: 'new-1', order: 0, eligible: true },
        { id: 'due-1', order: 1, eligible: true, state: overdue },
        { id: 'locked-1', order: 2, eligible: false }
      ],
      10,
      now
    )
    expect(queue).toEqual(['due-1', 'new-1'])

    const summary = summarizeReview(
      [
        { id: 'new-1', order: 0, eligible: true },
        { id: 'due-1', order: 1, eligible: true, state: overdue }
      ],
      now
    )
    expect(summary.due).toBe(1)
    expect(summary.new).toBe(1)
  })

  it('plans Python exercises safely and rejects shell metacharacters', () => {
    const manifest = sampleManifest()
    const ex: ExerciseBlock = {
      type: 'exercise',
      slug: 'e',
      id: 'e',
      title: 'Test',
      prompt: 'Do it',
      tests: 'def test_ok(): assert True',
      test_command: 'pytest -q; rm -rf /',
      verification_instructions: 'Run pytest'
    }
    const bad = planPythonExercise({
      pythonPath: '/usr/bin/python3',
      runtime: resolveRuntime(manifest, ex),
      exercise: ex
    })
    expect(bad.kind).toBe('unsupported')

    const good = planPythonExercise({
      pythonPath: '/usr/bin/python3',
      runtime: resolveRuntime(manifest, { ...ex, test_command: 'pytest -q' }),
      exercise: { ...ex, test_command: 'pytest -q' }
    })
    expect(good.kind).toBe('ok')
    if (good.kind === 'ok') {
      expect(good.steps[0]?.argv).toEqual([
        '/usr/bin/python3',
        '-m',
        'pytest',
        '-q',
        '-p',
        'no:cacheprovider'
      ])
    }
  })

  it('performs file-based full-text PDF search and validates viz-bridge messages', () => {
    const res = searchDocumentPages(
      {
        '1': 'Introduction to distributed consensus and Raft.',
        '2': 'Raft elects a leader using randomized timeouts. Raft replicates logs.'
      },
      'raft leader',
      { indexedPages: 2, pages: 2, complete: true }
    )
    expect(res.hits).toHaveLength(1)
    expect(res.hits[0]?.page).toBe(2)

    const patched = injectVizBridge('<html><body><div>viz</div></body></html>')
    expect(patched).toContain('data-opencourse-bridge')
    expect(patched).toContain('piframe-asset://project/.piframe/extension-data/piframe-opencourse/viz-bridge.js')

    expect(
      parseVizMessage({
        source: VIZ_SOURCE,
        type: 'selection',
        text: 'highlighted',
        rect: { left: 10, top: 20, width: 50, height: 12 }
      })
    ).toEqual({ text: 'highlighted', rect: { left: 10, top: 20, width: 50, height: 12 } })
    expect(parseVizMessage({ source: 'other', type: 'selection', text: 'x' })).toBeNull()
  })

  it('upgrades legacy piframe-asset://vault viz-bridge script src to project without duplicating tags', () => {
    const legacy =
      '<html><body><div>viz</div><style data-opencourse-bridge>::highlight(oc-ask-quote) { background: rgba(160, 160, 168, 0.32); }</style><script data-opencourse-bridge src="piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js"></script></body></html>'
    const upgraded = injectVizBridge(legacy)
    expect(upgraded).toContain(
      'src="piframe-asset://project/.piframe/extension-data/piframe-opencourse/viz-bridge.js"'
    )
    expect(upgraded).not.toContain('piframe-asset://vault/')
    expect(upgraded.match(/<script\b[^>]*data-opencourse-bridge\b/gi)).toHaveLength(1)
  })
})
