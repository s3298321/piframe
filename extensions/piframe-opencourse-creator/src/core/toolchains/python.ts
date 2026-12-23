import type {
  CourseManifest,
  CreatorCourseOverview,
  ExerciseBlock,
  OutputMatch,
  ResolvedRuntime,
  RuntimeSpec
} from '../../shared/types'
import { safeFlags, tokenizeCommand } from './argv'
import { DEFAULT_MATCH, type OutputExpectation } from './output'

export const DEFAULT_LANGUAGE = 'python'
export const DEFAULT_TEST_COMMAND = 'pytest -q'

export interface RunStep {
  label: string
  argv: string[]
  stdin?: string
  expect?: OutputExpectation
}

export type TestPlan =
  | { kind: 'ok'; steps: RunStep[] }
  | { kind: 'unsupported'; command: string; reason: string }

export const PYTHON_LAYOUT = {
  learnerFile: 'exercise.py',
  testFile: 'test_exercise.py',
  solutionFile: 'solution.py',
  emptyStarter: '# your code here\n',
  indentUnit: '    ',
  staleArtifacts: ['__pycache__', '.pytest_cache']
} as const

export function resolveRuntime(
  course: Pick<CourseManifest | CreatorCourseOverview, 'runtime' | 'python_version'>,
  exercise?: ExerciseBlock
): ResolvedRuntime {
  const base: RuntimeSpec = course.runtime ?? {}
  const own: RuntimeSpec = exercise?.runtime ?? {}
  const legacyPackages = exercise?.packages ?? []

  return {
    language: own.language ?? base.language ?? DEFAULT_LANGUAGE,
    version: own.version ?? base.version ?? course.python_version,
    packages: [...new Set([...(base.packages ?? []), ...(own.packages ?? []), ...legacyPackages])],
    flags: own.flags ?? base.flags ?? []
  }
}

export function outputMatch(exercise: ExerciseBlock): OutputMatch {
  return exercise.match ?? DEFAULT_MATCH
}

export function displayTestCommand(exercise: ExerciseBlock): string {
  if (!exercise.tests) return `python ${PYTHON_LAYOUT.learnerFile}`
  return exercise.test_command ?? DEFAULT_TEST_COMMAND
}

/**
 * Plans execution steps for a Python exercise using the user-selected existing Python interpreter.
 * Never invokes a shell; passes argv directly.
 */
export function planPythonExercise(options: {
  pythonPath: string
  runtime: ResolvedRuntime
  exercise: ExerciseBlock
}): TestPlan {
  const { pythonPath, runtime, exercise } = options
  if (runtime.language !== 'python') {
    return {
      kind: 'unsupported',
      command: '',
      reason: `Only Python exercises are supported (got ${runtime.language}).`
    }
  }
  const flags = safeFlags(runtime.flags)
  if (!flags.ok) {
    return { kind: 'unsupported', command: runtime.flags.join(' '), reason: flags.reason }
  }

  const hasTests = Boolean(exercise.tests)
  if (!hasTests) {
    if (exercise.expected_output === undefined) {
      return {
        kind: 'unsupported',
        command: '',
        reason: 'This exercise has neither a test suite nor an expected output contract.'
      }
    }
    return {
      kind: 'ok',
      steps: [
        {
          label: 'run',
          argv: [pythonPath, PYTHON_LAYOUT.learnerFile],
          stdin: exercise.stdin,
          expect: { stdout: exercise.expected_output, match: outputMatch(exercise) }
        }
      ]
    }
  }

  const command = exercise.test_command ?? DEFAULT_TEST_COMMAND
  const parsed = tokenizeCommand(command)
  if (!parsed.ok) return { kind: 'unsupported', command, reason: parsed.reason }
  const { tokens } = parsed
  if (tokens[0] !== 'pytest') {
    return { kind: 'unsupported', command, reason: `only pytest runs in-app, got ${tokens[0]}` }
  }

  const argv = [pythonPath, '-m', ...tokens]
  if (!tokens.includes('no:cacheprovider')) argv.push('-p', 'no:cacheprovider')
  return { kind: 'ok', steps: [{ label: 'checks', argv }] }
}

export function runtimeLabel(course: Pick<CreatorCourseOverview | CourseManifest, 'modules' | 'runtime' | 'python_version'>): string | undefined {
  const hasExercise = course.modules.some(
    (mod) =>
      mod.type !== 'project' &&
      mod.lessons.some((lesson) => lesson.blocks.some((block) => block.type === 'exercise'))
  )
  if (!hasExercise) return undefined
  const { version } = resolveRuntime(course)
  return version ? `Python ${version.replace(/^>=\s*/, '')}` : 'Python'
}
