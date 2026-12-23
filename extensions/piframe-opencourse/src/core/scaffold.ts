import type { ExerciseBlock, ProjectModule } from '../shared/types'
import { displayTestCommand, PYTHON_LAYOUT } from './toolchains/python'

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function assertSafeSegment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value) || value === '.' || value === '..' || value.includes('/')) {
    throw new Error(`unsafe ${what}: ${JSON.stringify(value)}`)
  }
  return value
}

export function assertSafeRelativePath(value: string, what: string): string {
  const segments = value.split('/')
  if (!segments.length) throw new Error(`unsafe ${what}: ${JSON.stringify(value)}`)
  for (const segment of segments) assertSafeSegment(segment, what)
  if (value.toLowerCase().endsWith('.command')) {
    throw new Error(`unsafe ${what}: ${JSON.stringify(value)}`)
  }
  return value
}

export interface ExerciseScaffoldPlan {
  learnerFile: string
  /** Regenerated on every open (tests, README, extra_files). */
  files: Array<{ relPath: string; content: string }>
  /** Written only if absent so learner edits are never overwritten. */
  preserveFiles: Array<{ relPath: string; content: string }>
  testCommand: string
  hasTests: boolean
  canRun: boolean
}

export function planExerciseScaffold(
  exercise: ExerciseBlock,
  lessonTitle: string
): ExerciseScaffoldPlan {
  const testCommand = displayTestCommand(exercise)
  const hasTests = Boolean(exercise.tests)
  const canRun = hasTests || exercise.expected_output !== undefined
  const extraPaths = (exercise.extra_files ?? []).map((file) =>
    assertSafeRelativePath(file.path, 'extra file path')
  )

  const hints = (exercise.hints ?? []).map((h, i) => `${i + 1}. ${h}`).join('\n')
  const readme = [
    `# ${exercise.title}`,
    '',
    `From the lesson: ${lessonTitle}`,
    '',
    '## Task',
    '',
    exercise.prompt,
    '',
    '## How to verify',
    '',
    exercise.verification_instructions,
    '',
    '```',
    testCommand,
    '```',
    '',
    ...(hints ? ['## Hints', '', hints, ''] : []),
    '## Files',
    '',
    `- \`${PYTHON_LAYOUT.learnerFile}\` — your work. Re-opening this exercise never overwrites it.`,
    ...(exercise.tests ? [`- \`${PYTHON_LAYOUT.testFile}\` — the checks. Regenerated each time.`] : []),
    ...extraPaths.map((p) => `- \`${p}\` — provided by the course. Regenerated each time.`),
    ''
  ].join('\n')

  const files: Array<{ relPath: string; content: string }> = [
    { relPath: 'README.md', content: readme }
  ]
  if (exercise.tests) {
    files.push({ relPath: PYTHON_LAYOUT.testFile, content: exercise.tests })
  }
  for (const [i, file] of (exercise.extra_files ?? []).entries()) {
    files.push({ relPath: extraPaths[i]!, content: file.content })
  }

  const preserveFiles = [
    {
      relPath: PYTHON_LAYOUT.learnerFile,
      content: exercise.starter_code ?? PYTHON_LAYOUT.emptyStarter
    }
  ]

  return {
    learnerFile: PYTHON_LAYOUT.learnerFile,
    files,
    preserveFiles,
    testCommand,
    hasTests,
    canRun
  }
}

export function planProjectStarterFiles(
  mod: ProjectModule
): Array<{ path: string; content: string }> {
  const result: Array<{ path: string; content: string }> = []
  for (const file of mod.project.starter_files ?? []) {
    const safePath = assertSafeRelativePath(file.path, 'starter file path')
    result.push({ path: safePath, content: file.content })
  }
  return result
}
