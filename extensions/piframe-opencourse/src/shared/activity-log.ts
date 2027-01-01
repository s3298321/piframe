import {
  createActivityLogger,
  snippetForSummary,
  type ActivityLogActor,
  type ActivityLogEntry,
  type ActivityLogFieldChange
} from '@piframe/activity-log'
import { OPENCOURSE_REL_ROOT } from './types'

export const OPENCOURSE_LOG_ENTITY_TYPES = [
  'course',
  'lesson',
  'quiz',
  'exercise',
  'project',
  'notebook',
  'document',
  'flashcard',
  'review_session',
  'python_env'
] as const

export type OpenCourseLogEntityType = (typeof OPENCOURSE_LOG_ENTITY_TYPES)[number]

export const OPENCOURSE_LOG_ACTIONS = [
  'course_imported',
  'course_deleted',
  'lesson_completed',
  'lesson_uncompleted',
  'quiz_submitted',
  'exercise_completed',
  'exercise_uncompleted',
  'exercise_solution_viewed',
  'exercise_code_saved',
  'exercise_reset',
  'exercise_tests_run',
  'project_opened',
  'project_completed',
  'project_uncompleted',
  'notebook_saved',
  'notebook_cell_executed',
  'notebook_outputs_cleared',
  'document_imported',
  'document_deleted',
  'document_renamed',
  'document_updated',
  'document_progress_updated',
  'review_started',
  'review_rated',
  'review_completed',
  'flashcard_created',
  'flashcard_deleted',
  'flashcard_reset',
  'flashcards_proposed',
  'python_env_selected',
  'python_env_added',
  'python_env_removed'
] as const

export type OpenCourseLogAction = (typeof OPENCOURSE_LOG_ACTIONS)[number]

export type OpenCourseLogEntry = ActivityLogEntry<OpenCourseLogAction, OpenCourseLogEntityType>

export const opencourseActivityLogger = createActivityLogger<
  OpenCourseLogAction,
  OpenCourseLogEntityType
>({
  relRoot: OPENCOURSE_REL_ROOT,
  seedEntityTypes: OPENCOURSE_LOG_ENTITY_TYPES
})

export function logOpenCourseActivity(
  projectPath: string,
  input: {
    actor: ActivityLogActor
    action: OpenCourseLogAction
    entityType: OpenCourseLogEntityType
    entityId: string
    entityTitle: string
    summary: string
    changes?: ActivityLogFieldChange[]
    details?: Record<string, unknown>
  }
): void {
  try {
    opencourseActivityLogger.log(projectPath, input)
  } catch {
    // Do not fail a committed user/agent operation if logging encounters an IO error.
  }
}

export { snippetForSummary }
