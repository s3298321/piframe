/**
 * Activity log configuration and helpers for `piframe-opencourse-creator`.
 *
 * Stored in `<project>/.pi/piframe-extension-data/piframe-opencourse-creator/activity.jsonl`
 * so both the piframe desktop Course Creator UI and vanilla `pi` CLI authoring tools
 * append to and query the exact same append-only audit log.
 */
import {
  createActivityLogger,
  snippetForSummary,
  type ActivityLogEntry,
  type ActivityLogEntryInput
} from '@piframe/activity-log'

export const CREATOR_ACTIVITY_REL_ROOT = '.pi/piframe-extension-data/piframe-opencourse-creator'

export const CREATOR_LOG_ENTITY_TYPES = [
  'course',
  'module',
  'lesson',
  'block',
  'flashcard',
  'project',
  'asset',
  'element'
] as const

export type CreatorLogEntityType = (typeof CREATOR_LOG_ENTITY_TYPES)[number]

export const CREATOR_LOG_ACTIONS = [
  'course_created',
  'course_saved',
  'course_deleted',
  'course_exported',
  'draft_discarded',
  'course_replaced',
  'element_added',
  'element_updated',
  'element_moved',
  'element_duplicated',
  'element_deleted',
  'asset_uploaded',
  'asset_written',
  'image_imported'
] as const

export type CreatorLogAction = (typeof CREATOR_LOG_ACTIONS)[number]

export type CreatorActivityEntry = ActivityLogEntry<CreatorLogAction, CreatorLogEntityType>
export type CreatorActivityInput = ActivityLogEntryInput<CreatorLogAction, CreatorLogEntityType>

export const creatorActivityLogger = createActivityLogger<CreatorLogAction, CreatorLogEntityType>({
  relRoot: CREATOR_ACTIVITY_REL_ROOT,
  seedEntityTypes: CREATOR_LOG_ENTITY_TYPES
})

export function logCreatorActivity(projectPath: string, input: CreatorActivityInput): void {
  try {
    creatorActivityLogger.log(projectPath, input)
  } catch {
    // Logging must never break course authoring operations.
  }
}

export { snippetForSummary }
