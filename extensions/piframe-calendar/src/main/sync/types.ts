/**
 * Pluggable sync adapter contracts for `piframe-calendar`.
 *
 * Re-exports `RemoteCalendarInfo` and `RemoteEventRecord` from `../../shared/types`
 * so adapters align directly with `CalendarStore.upsertFromRemote`.
 */

import type {
  CalendarEvent,
  McpCalendarPresetId,
  RemoteCalendarInfo,
  RemoteEventRecord
} from '../../shared/types'

export type { RemoteCalendarInfo, RemoteEventRecord }

export type CalendarSyncAuthLayer = 'mcp' | 'toolkit'

export class CalendarSyncAuthRequiredError extends Error {
  readonly code = 'CALENDAR_SYNC_AUTH_REQUIRED' as const
  readonly layer: CalendarSyncAuthLayer
  readonly connectUrl?: string

  constructor(
    message: string,
    options: {
      layer: CalendarSyncAuthLayer
      connectUrl?: string
      cause?: unknown
    }
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'CalendarSyncAuthRequiredError'
    this.layer = options.layer
    if (options.connectUrl) {
      this.connectUrl = options.connectUrl
    }
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface CalendarSyncProbeResult {
  ok: boolean
  authRequired?: boolean
  authLayer?: CalendarSyncAuthLayer
  connectUrl?: string
  detectedPreset?: McpCalendarPresetId
  toolsFound?: string[]
  matchedTools?: Record<string, string | null>
  error?: string
}

export interface CalendarPullChangesParams {
  remoteCalendarId: string
  syncToken?: string
  updatedMin?: string
  timeMin?: string
  timeMax?: string
}

export interface CalendarPullChangesResult {
  events: RemoteEventRecord[]
  nextSyncToken?: string
  fullSyncRequired?: boolean
}

export interface CalendarSyncAdapter {
  readonly providerKey: string
  probe(): Promise<CalendarSyncProbeResult>
  listRemoteCalendars(): Promise<RemoteCalendarInfo[]>
  pullChanges(params: CalendarPullChangesParams): Promise<CalendarPullChangesResult>
  createEvent(remoteCalendarId: string, event: CalendarEvent): Promise<RemoteEventRecord>
  updateEvent(
    remoteCalendarId: string,
    remoteEventId: string,
    event: CalendarEvent
  ): Promise<RemoteEventRecord>
  deleteEvent(remoteCalendarId: string, remoteEventId: string): Promise<void>
}
