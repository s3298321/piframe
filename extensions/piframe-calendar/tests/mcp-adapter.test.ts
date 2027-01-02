import { describe, expect, it, vi } from 'vitest'
import { createMcpCalendarSyncAdapter } from '../src/main/sync/mcp-adapter'
import { buildSchemaMappedArgs, detectMcpPreset } from '../src/main/sync/presets'
import { CalendarSyncAuthRequiredError } from '../src/main/sync/types'
import type {
  CalendarEvent,
  ExtensionBackendMcpApi,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor
} from '../src/shared/types'

function jsonTextResult(payload: unknown, isError = false): ExtensionMcpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError
  }
}

function structuredResult(payload: unknown, isError = false): ExtensionMcpToolCallResult {
  return {
    content: [],
    structuredContent: payload,
    isError
  }
}

function makeMockMcp(
  tools: ExtensionMcpToolDescriptor[],
  callToolImpl: ExtensionBackendMcpApi['callTool']
): ExtensionBackendMcpApi {
  return {
    listServers: vi.fn(() => []),
    listTools: vi.fn(async () => tools),
    callTool: vi.fn(callToolImpl)
  }
}

function makeSampleEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt_local_1',
    calendarId: 'work',
    title: 'Design Review',
    start: '2026-12-30T10:00:00Z',
    end: '2026-12-30T11:30:00Z',
    allDay: false,
    timezone: 'UTC',
    location: 'Room 4B',
    description: 'Walk through sync adapter edge cases.',
    status: 'confirmed',
    attendees: [{ email: 'alice@example.com', name: 'Alice' }],
    ...overrides
  }
}

const DIRECT_TOOLS: ExtensionMcpToolDescriptor[] = [
  {
    name: 'GOOGLECALENDAR_LIST_CALENDARS',
    inputSchema: {
      type: 'object',
      properties: {
        page_token: { type: 'string' },
        max_results: { type: 'number' }
      }
    }
  },
  {
    name: 'GOOGLECALENDAR_EVENTS_LIST',
    inputSchema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string' },
        sync_token: { type: 'string' },
        updated_min: { type: 'string' },
        time_min: { type: 'string' },
        time_max: { type: 'string' },
        page_token: { type: 'string' },
        single_events: { type: 'boolean' },
        show_deleted: { type: 'boolean' }
      }
    }
  },
  {
    name: 'GOOGLECALENDAR_CREATE_EVENT',
    inputSchema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string' },
        summary: { type: 'string' },
        description: { type: 'string' },
        location: { type: 'string' },
        start_datetime: { type: 'string' },
        event_duration_hour: { type: 'number' },
        event_duration_minutes: { type: 'number' },
        timezone: { type: 'string' },
        attendees: { type: 'array', items: { type: 'string' } }
      }
    }
  },
  {
    name: 'GOOGLECALENDAR_PATCH_EVENT',
    inputSchema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string' },
        event_id: { type: 'string' },
        summary: { type: 'string' },
        description: { type: 'string' },
        location: { type: 'string' },
        start_datetime: { type: 'string' },
        end_datetime: { type: 'string' },
        timezone: { type: 'string' }
      }
    }
  },
  {
    name: 'GOOGLECALENDAR_DELETE_EVENT',
    inputSchema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string' },
        event_id: { type: 'string' }
      }
    }
  }
]

describe('detectMcpPreset', () => {
  it('auto-detects composio-google-calendar when direct GOOGLECALENDAR_* tools are present', () => {
    expect(detectMcpPreset(DIRECT_TOOLS)).toBe('composio-google-calendar')
  })

  it('auto-detects composio-tool-router when COMPOSIO_MULTI_EXECUTE_TOOL is present without direct tools', () => {
    expect(
      detectMcpPreset([
        { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: {} } },
        { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } }
      ])
    ).toBe('composio-tool-router')
  })

  it('prefers direct composio-google-calendar over tool router when both exist', () => {
    expect(
      detectMcpPreset([
        ...DIRECT_TOOLS,
        { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } }
      ])
    ).toBe('composio-google-calendar')
  })

  it('returns null when no known preset tools match', () => {
    expect(
      detectMcpPreset([
        { name: 'custom_list', inputSchema: { type: 'object', properties: {} } }
      ])
    ).toBeNull()
  })
})

describe('buildSchemaMappedArgs', () => {
  it('maps duration hours and minutes accurately when end_datetime is absent', () => {
    const args = buildSchemaMappedArgs(
      'createEvent',
      DIRECT_TOOLS[2].inputSchema,
      {
        calendarId: 'primary',
        event: makeSampleEvent({
          start: '2026-12-30T10:00:00+02:00',
          end: '2026-12-30T10:00:00Z'
        })
      }
    )

    expect(args.calendar_id).toBe('primary')
    expect(args.start_datetime).toBe('2026-12-30T10:00:00+02:00')
    expect(args.event_duration_hour).toBe(2)
    expect(args.event_duration_minutes).toBe(0)
    expect(args.end_datetime).toBeUndefined()
    expect(args.attendees).toEqual(['alice@example.com'])
  })

  it('passes end_datetime instead of duration fields when end_datetime exists in inputSchema', () => {
    const args = buildSchemaMappedArgs(
      'createEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          summary: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' },
          event_duration_hour: { type: 'number' },
          event_duration_minutes: { type: 'number' }
        }
      },
      {
        calendarId: 'primary',
        event: makeSampleEvent()
      }
    )

    expect(args.start_datetime).toBe('2026-12-30T10:00:00Z')
    expect(args.end_datetime).toBe('2026-12-30T11:30:00Z')
    expect(args.event_duration_hour).toBeUndefined()
    expect(args.event_duration_minutes).toBeUndefined()
  })

  it('omits timeMin/timeMax/updatedMin/singleEvents/showDeleted when syncToken is present', () => {
    const args = buildSchemaMappedArgs('listEvents', DIRECT_TOOLS[1].inputSchema, {
      calendarId: 'primary',
      syncToken: 'tok_abc',
      updatedMin: '2026-12-01T00:00:00Z',
      timeMin: '2026-09-01T00:00:00Z',
      timeMax: '2027-09-01T00:00:00Z'
    })

    expect(args).toEqual({
      calendar_id: 'primary',
      sync_token: 'tok_abc'
    })
  })
})

describe('createMcpCalendarSyncAdapter', () => {
  it('auto-detects composio-google-calendar, lists calendars, paginates events, parses all-day/timed/exceptions, and maps 410 sync token error', async () => {
    let callCount = 0
    const mcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName, args) => {
      if (toolName === 'GOOGLECALENDAR_LIST_CALENDARS') {
        return structuredResult({
          data: {
            items: [
              {
                id: 'primary',
                summary: 'Primary Work',
                backgroundColor: '#2563eb',
                timeZone: 'America/New_York',
                primary: true,
                accessRole: 'owner'
              }
            ]
          }
        })
      }

      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        callCount += 1
        if (args?.sync_token === 'expired-token') {
          return jsonTextResult(
            {
              successful: false,
              error: '410 Sync token is no longer valid, a full sync is required.'
            },
            true
          )
        }
        if (!args?.page_token) {
          return jsonTextResult({
            data: {
              items: [
                {
                  id: 'g_all_day',
                  summary: 'Winter Offsite',
                  status: 'confirmed',
                  start: { date: '2026-12-20' },
                  end: { date: '2026-12-22' },
                  updated: '2026-12-10T12:00:00Z',
                  etag: '"e1"',
                  htmlLink: 'https://calendar.google.com/event?eid=1',
                  recurrence: ['RRULE:FREQ=YEARLY;BYMONTH=12', 'EXDATE;VALUE=DATE:20271220']
                },
                {
                  id: 'g_normal_desc',
                  summary: 'Review connection_required UX copy',
                  description: 'Also discuss COMPOSIO_MANAGE_CONNECTIONS screen',
                  status: 'confirmed',
                  start: { dateTime: '2026-12-21T09:00:00Z', timeZone: 'UTC' },
                  end: { dateTime: '2026-12-21T10:00:00Z', timeZone: 'UTC' }
                }
              ],
              nextPageToken: 'page-2'
            }
          })
        }
        return jsonTextResult({
          response_data: {
            items: [
              {
                id: 'g_exc_1',
                summary: 'Standup (Moved)',
                status: 'confirmed',
                recurringEventId: 'g_series_1',
                originalStartTime: { dateTime: '2026-12-22T09:00:00Z' },
                start: { dateTime: '2026-12-22T11:00:00Z' },
                end: { dateTime: '2026-12-22T11:30:00Z' },
                updated: '2026-12-11T08:00:00Z'
              },
              {
                id: 'g_deleted_1',
                status: 'cancelled'
              }
            ],
            nextSyncToken: 'sync-next-42'
          }
        })
      }

      throw new Error(`Unexpected tool call: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    expect(adapter.providerKey).toBe('mcp:composio')

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-google-calendar')
    expect(probe.matchedTools).toMatchObject({
      listCalendars: 'GOOGLECALENDAR_LIST_CALENDARS',
      listEvents: 'GOOGLECALENDAR_EVENTS_LIST',
      createEvent: 'GOOGLECALENDAR_CREATE_EVENT',
      updateEvent: 'GOOGLECALENDAR_PATCH_EVENT',
      deleteEvent: 'GOOGLECALENDAR_DELETE_EVENT'
    })

    const calendars = await adapter.listRemoteCalendars()
    expect(calendars).toEqual([
      {
        id: 'primary',
        name: 'Primary Work',
        color: '#2563eb',
        timezone: 'America/New_York',
        primary: true,
        accessRole: 'owner'
      }
    ])

    const pulled = await adapter.pullChanges({
      remoteCalendarId: 'primary',
      timeMin: '2026-09-01T00:00:00Z',
      timeMax: '2027-09-01T00:00:00Z'
    })

    expect(callCount).toBe(2)
    expect(pulled.nextSyncToken).toBe('sync-next-42')
    expect(pulled.fullSyncRequired).toBeFalsy()
    expect(pulled.events).toHaveLength(4)

    expect(pulled.events[0]).toMatchObject({
      remoteId: 'g_all_day',
      calendarId: 'primary',
      title: 'Winter Offsite',
      allDay: true,
      start: '2026-12-20',
      end: '2026-12-22',
      status: 'confirmed',
      deleted: false,
      etag: '"e1"',
      htmlLink: 'https://calendar.google.com/event?eid=1',
      updatedAt: '2026-12-10T12:00:00Z',
      recurrence: {
        rrule: 'FREQ=YEARLY;BYMONTH=12',
        exdates: ['2027-12-20']
      }
    })

    // Must not falsely flag normal event titles/descriptions as toolkit auth errors.
    expect(pulled.events[1].title).toBe('Review connection_required UX copy')

    // Detached exception parsing.
    expect(pulled.events[2]).toMatchObject({
      remoteId: 'g_exc_1',
      recurringEventId: 'g_series_1',
      originalStartTime: '2026-12-22T09:00:00Z',
      start: '2026-12-22T11:00:00Z',
      end: '2026-12-22T11:30:00Z'
    })

    // Cancelled delta item without start/end.
    expect(pulled.events[3]).toMatchObject({
      remoteId: 'g_deleted_1',
      status: 'cancelled',
      deleted: true
    })

    const expired = await adapter.pullChanges({
      remoteCalendarId: 'primary',
      syncToken: 'expired-token'
    })
    expect(expired).toEqual({ events: [], fullSyncRequired: true })
  })

  it('caps pagination at 20 pages', async () => {
    let pageCalls = 0
    const mcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName) => {
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        pageCalls += 1
        return jsonTextResult({
          data: {
            items: [
              {
                id: `evt_${pageCalls}`,
                summary: `Event ${pageCalls}`,
                start: { dateTime: '2026-12-30T10:00:00Z' },
                end: { dateTime: '2026-12-30T11:00:00Z' }
              }
            ],
            nextPageToken: `token_${pageCalls}`
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    const pulled = await adapter.pullChanges({ remoteCalendarId: 'primary' })
    expect(pageCalls).toBe(20)
    expect(pulled.events).toHaveLength(20)
    expect(pulled.nextSyncToken).toBeUndefined()
  })

  it('omits nextSyncToken when pullChanges truncates at 20 pages and keeps it when page 20 finishes', async () => {
    let pageCalls = 0
    const truncatedMcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName) => {
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        pageCalls += 1
        return jsonTextResult({
          data: {
            items: [
              {
                id: `evt_t_${pageCalls}`,
                summary: `Event ${pageCalls}`,
                start: { dateTime: '2026-12-30T10:00:00Z' },
                end: { dateTime: '2026-12-30T11:00:00Z' }
              }
            ],
            nextSyncToken: `sync_page_${pageCalls}`,
            nextPageToken: `token_${pageCalls}`
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const truncatedAdapter = createMcpCalendarSyncAdapter({
      mcp: truncatedMcp,
      serverName: 'composio',
      preset: 'auto'
    })
    const truncated = await truncatedAdapter.pullChanges({ remoteCalendarId: 'primary' })
    expect(pageCalls).toBe(20)
    expect(truncated.events).toHaveLength(20)
    expect(truncated.nextSyncToken).toBeUndefined()

    let completeCalls = 0
    const completeMcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName) => {
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        completeCalls += 1
        return jsonTextResult({
          data: {
            items: [
              {
                id: `evt_c_${completeCalls}`,
                summary: `Event ${completeCalls}`,
                start: { dateTime: '2026-12-30T10:00:00Z' },
                end: { dateTime: '2026-12-30T11:00:00Z' }
              }
            ],
            ...(completeCalls < 20
              ? { nextPageToken: `complete_token_${completeCalls}` }
              : { nextSyncToken: 'sync_final_20' })
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const completeAdapter = createMcpCalendarSyncAdapter({
      mcp: completeMcp,
      serverName: 'composio',
      preset: 'auto'
    })
    const complete = await completeAdapter.pullChanges({ remoteCalendarId: 'primary' })
    expect(completeCalls).toBe(20)
    expect(complete.events).toHaveLength(20)
    expect(complete.nextSyncToken).toBe('sync_final_20')
  })

  it('computes event_duration_hour and event_duration_minutes when end_datetime is absent, and passes end_datetime when present', async () => {
    let lastCreateArgs: Record<string, unknown> | undefined
    const mcpDuration = makeMockMcp(DIRECT_TOOLS, async (_server, toolName, args) => {
      if (toolName === 'GOOGLECALENDAR_CREATE_EVENT') {
        lastCreateArgs = args
        return jsonTextResult({
          data: {
            id: 'created_dur_1',
            summary: 'Design Review',
            start: { dateTime: '2026-12-30T10:00:00Z' },
            end: { dateTime: '2026-12-30T11:30:00Z' }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapterDuration = createMcpCalendarSyncAdapter({
      mcp: mcpDuration,
      serverName: 'composio',
      preset: 'auto'
    })

    const created = await adapterDuration.createEvent('primary', makeSampleEvent())
    expect(lastCreateArgs).toMatchObject({
      calendar_id: 'primary',
      summary: 'Design Review',
      start_datetime: '2026-12-30T10:00:00Z',
      event_duration_hour: 1,
      event_duration_minutes: 30
    })
    expect(lastCreateArgs?.end_datetime).toBeUndefined()
    expect(created.remoteId).toBe('created_dur_1')

    const endSchemaTools = DIRECT_TOOLS.map((tool) =>
      tool.name === 'GOOGLECALENDAR_CREATE_EVENT'
        ? {
            ...tool,
            inputSchema: {
              type: 'object',
              properties: {
                calendar_id: { type: 'string' },
                summary: { type: 'string' },
                start_datetime: { type: 'string' },
                end_datetime: { type: 'string' },
                timezone: { type: 'string' }
              }
            }
          }
        : tool
    )

    let endCreateArgs: Record<string, unknown> | undefined
    const mcpEnd = makeMockMcp(endSchemaTools, async (_server, toolName, args) => {
      if (toolName === 'GOOGLECALENDAR_CREATE_EVENT') {
        endCreateArgs = args
        return jsonTextResult({
          data: {
            id: 'created_end_1',
            summary: 'Design Review',
            start: { dateTime: '2026-12-30T10:00:00Z' },
            end: { dateTime: '2026-12-30T11:30:00Z' }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapterEnd = createMcpCalendarSyncAdapter({
      mcp: mcpEnd,
      serverName: 'composio',
      preset: 'auto'
    })

    await adapterEnd.createEvent('primary', makeSampleEvent())
    expect(endCreateArgs).toMatchObject({
      calendar_id: 'primary',
      start_datetime: '2026-12-30T10:00:00Z',
      end_datetime: '2026-12-30T11:30:00Z'
    })
    expect(endCreateArgs?.event_duration_hour).toBeUndefined()
    expect(endCreateArgs?.event_duration_minutes).toBeUndefined()
  })

  it('auto-detects composio-tool-router, discovers session_id + schemas via COMPOSIO_SEARCH_TOOLS, executes via COMPOSIO_MULTI_EXECUTE_TOOL, and re-acquires expired sessions', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: { queries: { type: 'array' } } } },
      { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: { tools: { type: 'array' }, session_id: { type: 'string' } } } }
    ]

    let searchCount = 0
    const executeCalls: Array<Record<string, unknown> | undefined> = []

    const mcp = makeMockMcp(routerTools, async (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        searchCount += 1
        return jsonTextResult({
          data: {
            session: { id: `sess_${searchCount}` },
            tool_schemas: {
              GOOGLECALENDAR_LIST_CALENDARS: {
                tool_slug: 'GOOGLECALENDAR_LIST_CALENDARS',
                input_schema: { type: 'object', properties: {} }
              },
              GOOGLECALENDAR_EVENTS_LIST: {
                tool_slug: 'GOOGLECALENDAR_EVENTS_LIST',
                input_schema: {
                  type: 'object',
                  properties: {
                    calendar_id: { type: 'string' },
                    sync_token: { type: 'string' },
                    time_min: { type: 'string' },
                    time_max: { type: 'string' }
                  }
                }
              },
              GOOGLECALENDAR_CREATE_EVENT: {
                tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
                input_schema: {
                  type: 'object',
                  properties: {
                    calendar_id: { type: 'string' },
                    summary: { type: 'string' },
                    start_datetime: { type: 'string' },
                    event_duration_hour: { type: 'number' },
                    event_duration_minutes: { type: 'number' }
                  }
                }
              },
              GOOGLECALENDAR_PATCH_EVENT: {
                tool_slug: 'GOOGLECALENDAR_PATCH_EVENT',
                input_schema: {
                  type: 'object',
                  properties: {
                    calendar_id: { type: 'string' },
                    event_id: { type: 'string' },
                    summary: { type: 'string' }
                  }
                }
              },
              GOOGLECALENDAR_DELETE_EVENT: {
                tool_slug: 'GOOGLECALENDAR_DELETE_EVENT',
                input_schema: {
                  type: 'object',
                  properties: {
                    calendar_id: { type: 'string' },
                    event_id: { type: 'string' }
                  }
                }
              }
            }
          }
        })
      }

      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        executeCalls.push(args)
        const toolsArg = (args?.tools ?? []) as Array<{ tool_slug: string; arguments: Record<string, unknown> }>
        const slug = toolsArg[0]?.tool_slug
        if (slug === 'GOOGLECALENDAR_EVENTS_LIST') {
          return jsonTextResult({
            data: {
              results: [
                {
                  tool_slug: slug,
                  response: {
                    successful: true,
                    data: {
                      items: [
                        {
                          id: 'tr_evt_1',
                          summary: 'Router Event',
                          start: { dateTime: '2026-12-30T14:00:00Z' },
                          end: { dateTime: '2026-12-30T15:00:00Z' }
                        }
                      ],
                      nextSyncToken: 'tr-sync-1'
                    }
                  }
                }
              ]
            }
          })
        }
        if (slug === 'GOOGLECALENDAR_CREATE_EVENT') {
          if (args?.session_id === 'sess_1') {
            return jsonTextResult({
              successful: false,
              error: 'Session sess_1 expired or not found'
            })
          }
          return jsonTextResult({
            data: {
              results: [
                {
                  tool_slug: slug,
                  response: {
                    successful: true,
                    data: {
                      id: 'tr_created_1',
                      summary: 'Design Review',
                      start: { dateTime: '2026-12-30T10:00:00Z' },
                      end: { dateTime: '2026-12-30T11:30:00Z' }
                    }
                  }
                }
              ]
            }
          })
        }
      }

      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'rube',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-tool-router')
    expect(searchCount).toBe(1)

    const pulled = await adapter.pullChanges({
      remoteCalendarId: 'primary',
      timeMin: '2026-09-01T00:00:00Z',
      timeMax: '2027-09-01T00:00:00Z'
    })
    expect(pulled.nextSyncToken).toBe('tr-sync-1')
    expect(pulled.events).toHaveLength(1)
    expect(pulled.events[0].remoteId).toBe('tr_evt_1')
    expect(executeCalls[0]).toEqual({
      session_id: 'sess_1',
      tools: [
        {
          tool_slug: 'GOOGLECALENDAR_EVENTS_LIST',
          arguments: {
            calendar_id: 'primary',
            time_min: '2026-09-01T00:00:00Z',
            time_max: '2027-09-01T00:00:00Z'
          }
        }
      ]
    })

    // First create triggers expired session -> re-runs COMPOSIO_SEARCH_TOOLS -> retries with sess_2!
    const created = await adapter.createEvent('primary', makeSampleEvent())
    expect(searchCount).toBe(2)
    expect(created.remoteId).toBe('tr_created_1')
    expect(executeCalls[1]?.session_id).toBe('sess_1')
    expect(executeCalls[2]).toEqual({
      session_id: 'sess_2',
      tools: [
        {
          tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
          arguments: {
            calendar_id: 'primary',
            summary: 'Design Review',
            start_datetime: '2026-12-30T10:00:00Z',
            event_duration_hour: 1,
            event_duration_minutes: 30
          }
        }
      ]
    })
  })

  it('throws CalendarSyncAuthRequiredError with layer=toolkit and connectUrl when Tool Router returns HTTP 200 connection_required payload', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: {} } },
      { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } }
    ]

    const mcp = makeMockMcp(routerTools, async (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonTextResult({
          data: {
            session_id: 'sess_auth',
            tool_schemas: {}
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        return jsonTextResult({
          data: {
            results: [
              {
                tool_slug: 'GOOGLECALENDAR_EVENTS_LIST',
                response: {
                  successful: false,
                  error: 'connection_required: Call COMPOSIO_MANAGE_CONNECTIONS to connect Google Calendar.',
                  data: {
                    status: 'connection_required',
                    connect_url: 'https://app.composio.dev/connect/gcal-123'
                  }
                }
              }
            ]
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'rube',
      preset: 'auto'
    })

    let caught: unknown
    try {
      await adapter.pullChanges({ remoteCalendarId: 'primary' })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(CalendarSyncAuthRequiredError)
    const authErr = caught as CalendarSyncAuthRequiredError
    expect(authErr.layer).toBe('toolkit')
    expect(authErr.connectUrl).toBe('https://app.composio.dev/connect/gcal-123')
  })

  it('reports toolkit authRequired in probe() when COMPOSIO_SEARCH_TOOLS shows googlecalendar unconnected', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: {} } },
      { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } }
    ]

    const mcp = makeMockMcp(routerTools, async () =>
      jsonTextResult({
        data: {
          session_id: 'sess_1',
          toolkit_connection_statuses: [
            {
              toolkit: 'googlecalendar',
              has_active_connection: false,
              redirect_url: 'https://app.composio.dev/connect/gcal-probe'
            }
          ]
        }
      })
    )

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'rube',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.authRequired).toBe(true)
    expect(probe.authLayer).toBe('toolkit')
    expect(probe.connectUrl).toBe('https://app.composio.dev/connect/gcal-probe')
    expect(probe.detectedPreset).toBe('composio-tool-router')
  })

  it('invokes user-configured custom preset tools with schema-mapped args', async () => {
    const customTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'list_events',
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string' },
            timeMin: { type: 'string' },
            timeMax: { type: 'string' },
            syncToken: { type: 'string' }
          }
        }
      },
      {
        name: 'create_event',
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            location: { type: 'string' },
            start: { type: 'string' },
            end: { type: 'string' }
          }
        }
      },
      {
        name: 'update_event',
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string' },
            id: { type: 'string' },
            title: { type: 'string' },
            start: { type: 'string' },
            end: { type: 'string' }
          }
        }
      },
      {
        name: 'delete_event',
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string' },
            id: { type: 'string' }
          }
        }
      }
    ]

    const calls: Array<{ name: string; args?: Record<string, unknown> }> = []
    const mcp = makeMockMcp(customTools, async (_server, toolName, args) => {
      calls.push({ name: toolName, args })
      if (toolName === 'list_events') {
        return jsonTextResult({
          events: [
            {
              id: 'c_1',
              title: 'Custom Event',
              start: '2026-12-31T08:00:00Z',
              end: '2026-12-31T09:00:00Z'
            }
          ]
        })
      }
      if (toolName === 'create_event') {
        return jsonTextResult({
          id: 'c_new',
          title: 'Design Review',
          start: '2026-12-30T10:00:00Z',
          end: '2026-12-30T11:30:00Z'
        })
      }
      if (toolName === 'update_event') {
        return jsonTextResult({
          id: 'c_new',
          title: 'Updated Review',
          start: '2026-12-30T10:00:00Z',
          end: '2026-12-30T11:30:00Z'
        })
      }
      if (toolName === 'delete_event') {
        return jsonTextResult({ ok: true })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'custom-cal',
      preset: 'custom',
      customTools: {
        listEvents: 'list_events',
        createEvent: 'create_event',
        updateEvent: 'update_event',
        deleteEvent: 'delete_event'
      }
    })

    const pulled = await adapter.pullChanges({
      remoteCalendarId: 'cal-1',
      timeMin: '2026-12-01T00:00:00Z',
      timeMax: '2027-01-01T00:00:00Z'
    })
    expect(pulled.events[0]).toMatchObject({
      remoteId: 'c_1',
      title: 'Custom Event',
      allDay: false
    })

    const created = await adapter.createEvent('cal-1', makeSampleEvent())
    expect(created.remoteId).toBe('c_new')

    const updated = await adapter.updateEvent(
      'cal-1',
      'c_new',
      makeSampleEvent({ title: 'Updated Review' })
    )
    expect(updated.title).toBe('Updated Review')

    await adapter.deleteEvent('cal-1', 'c_new')

    expect(calls).toEqual([
      {
        name: 'list_events',
        args: {
          calendarId: 'cal-1',
          timeMin: '2026-12-01T00:00:00Z',
          timeMax: '2027-01-01T00:00:00Z'
        }
      },
      {
        name: 'create_event',
        args: {
          calendarId: 'cal-1',
          title: 'Design Review',
          description: 'Walk through sync adapter edge cases.',
          location: 'Room 4B',
          start: '2026-12-30T10:00:00Z',
          end: '2026-12-30T11:30:00Z'
        }
      },
      {
        name: 'update_event',
        args: {
          calendarId: 'cal-1',
          id: 'c_new',
          title: 'Updated Review',
          start: '2026-12-30T10:00:00Z',
          end: '2026-12-30T11:30:00Z'
        }
      },
      {
        name: 'delete_event',
        args: {
          calendarId: 'cal-1',
          id: 'c_new'
        }
      }
    ])
  })

  it('maps MCP transport code MCP_AUTH_REQUIRED to CalendarSyncAuthRequiredError with layer=mcp', async () => {
    const authError = Object.assign(new Error('MCP server "composio" requires authorization.'), {
      code: 'MCP_AUTH_REQUIRED'
    })

    const mcp: ExtensionBackendMcpApi = {
      listServers: vi.fn(() => []),
      listTools: vi.fn(async () => {
        throw authError
      }),
      callTool: vi.fn(async () => {
        throw authError
      })
    }

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.authRequired).toBe(true)
    expect(probe.authLayer).toBe('mcp')

    let caught: unknown
    try {
      await adapter.listRemoteCalendars()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(CalendarSyncAuthRequiredError)
    expect((caught as CalendarSyncAuthRequiredError).layer).toBe('mcp')
    expect((caught as CalendarSyncAuthRequiredError).connectUrl).toBeUndefined()
  })

  it('does not misclassify transient network errors with URLs as toolkit auth errors and unwraps nested event payloads', async () => {
    const mcpNetErr = makeMockMcp(DIRECT_TOOLS, async () =>
      jsonTextResult({
        successful: false,
        error: 'Upstream connect timeout calling https://api.composio.dev/health'
      })
    )

    const netAdapter = createMcpCalendarSyncAdapter({
      mcp: mcpNetErr,
      serverName: 'composio',
      preset: 'auto'
    })

    await expect(netAdapter.pullChanges({ remoteCalendarId: 'primary' })).rejects.not.toBeInstanceOf(
      CalendarSyncAuthRequiredError
    )

    const mcpNested = makeMockMcp(DIRECT_TOOLS, async (_server, toolName) => {
      if (toolName === 'GOOGLECALENDAR_CREATE_EVENT') {
        return jsonTextResult({
          data: {
            event: {
              id: 'nested_evt_1',
              summary: 'Design Review',
              start_datetime: '2026-12-30T10:00:00Z',
              end_datetime: '2026-12-30T11:30:00Z'
            }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const nestedAdapter = createMcpCalendarSyncAdapter({
      mcp: mcpNested,
      serverName: 'composio',
      preset: 'auto'
    })

    const created = await nestedAdapter.createEvent('primary', makeSampleEvent())
    expect(created).toMatchObject({
      remoteId: 'nested_evt_1',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:30:00Z',
      allDay: false
    })
  })

  it('does not trigger toolkit auth on active connections with guidance, success messages, or connection-timeout errors', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: {} } },
      { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } }
    ]

    const mcpActive = makeMockMcp(routerTools, async (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonTextResult({
          data: {
            session_id: 'sess_active',
            toolkit_connection_statuses: [
              { toolkit: 'googlecalendar', has_active_connection: true }
            ],
            recommended_action: 'Use COMPOSIO_MANAGE_CONNECTIONS only if a toolkit is inactive.',
            message: 'Successfully connected to Google Calendar'
          }
        })
      }
      return jsonTextResult({
        successful: true,
        message: 'Successfully connected to Google Calendar',
        data: { results: [{ tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', response: { successful: true, data: { items: [] } } }] }
      })
    })

    const activeAdapter = createMcpCalendarSyncAdapter({
      mcp: mcpActive,
      serverName: 'rube',
      preset: 'auto'
    })
    const probe = await activeAdapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.authRequired).toBeUndefined()

    const mcpTimeout = makeMockMcp(DIRECT_TOOLS, async () =>
      jsonTextResult({
        successful: false,
        error: 'Failed to connect to Google Calendar: ETIMEDOUT'
      })
    )
    const timeoutAdapter = createMcpCalendarSyncAdapter({
      mcp: mcpTimeout,
      serverName: 'composio',
      preset: 'auto'
    })
    await expect(timeoutAdapter.pullChanges({ remoteCalendarId: 'primary' })).rejects.not.toBeInstanceOf(
      CalendarSyncAuthRequiredError
    )
  })

  it('maps nested Google API v3 410 error envelopes to fullSyncRequired=true', async () => {
    const mcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName, args) => {
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST' && args?.sync_token === 'stale-1') {
        return jsonTextResult({ error: { code: 410, message: 'Gone' } }, true)
      }
      return jsonTextResult({ successful: false, data: { status_code: 410, message: 'Gone' } })
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    expect(
      await adapter.pullChanges({ remoteCalendarId: 'primary', syncToken: 'stale-1' })
    ).toEqual({ events: [], fullSyncRequired: true })
    expect(
      await adapter.pullChanges({ remoteCalendarId: 'primary', syncToken: 'stale-2' })
    ).toEqual({ events: [], fullSyncRequired: true })
  })

  it('parses inbound start_date/end_date all-day payloads', async () => {
    const mcp = makeMockMcp(DIRECT_TOOLS, async () =>
      jsonTextResult({
        data: {
          items: [
            {
              id: 'all_day_snake',
              summary: 'Company Retreat',
              start_date: '2026-12-28',
              end_date: '2026-12-30'
            }
          ]
        }
      })
    )

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    const pulled = await adapter.pullChanges({ remoteCalendarId: 'primary' })
    expect(pulled.events[0]).toMatchObject({
      remoteId: 'all_day_snake',
      title: 'Company Retreat',
      start: '2026-12-28',
      end: '2026-12-30',
      allDay: true
    })
  })

  it('preserves cleared description, location, and attendees on updateEvent and unwraps nullable anyOf schemas', () => {
    const args = buildSchemaMappedArgs(
      'updateEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' },
          summary: { type: 'string' },
          description: { type: 'string' },
          location: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' },
          attendees: {
            anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }]
          },
          recurrence: {
            anyOf: [{ type: 'string' }, { type: 'null' }]
          }
        }
      },
      {
        calendarId: 'primary',
        eventId: 'evt_r_1',
        event: makeSampleEvent({
          description: '',
          location: '',
          attendees: [],
          recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=MO' }
        })
      }
    )

    expect(args.description).toBe('')
    expect(args.location).toBe('')
    expect(args.attendees).toEqual([])
    expect(args.recurrence).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO')

    const createArgs = buildSchemaMappedArgs(
      'createEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          summary: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' },
          attendees: {
            anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }]
          }
        }
      },
      {
        calendarId: 'primary',
        event: makeSampleEvent({ attendees: [{ email: 'bob@example.com', name: 'Bob' }] })
      }
    )

    expect(createArgs.attendees).toEqual(['bob@example.com'])
  })

  it('sends explicit clear values for undefined location, attendees, and recurrence on updateEvent when present in schema', () => {
    const arrayRecurrenceArgs = buildSchemaMappedArgs(
      'updateEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' },
          summary: { type: 'string' },
          location: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' },
          attendees: { type: 'array', items: { type: 'string' } },
          recurrence: { type: 'array', items: { type: 'string' } }
        }
      },
      {
        calendarId: 'primary',
        eventId: 'evt_clear_1',
        event: makeSampleEvent({
          location: undefined,
          attendees: undefined,
          recurrence: undefined
        })
      }
    )

    expect(arrayRecurrenceArgs.location).toBe('')
    expect(arrayRecurrenceArgs.attendees).toEqual([])
    expect(arrayRecurrenceArgs.recurrence).toEqual([])

    const stringRecurrenceArgs = buildSchemaMappedArgs(
      'updateEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' },
          summary: { type: 'string' },
          location: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' },
          recurrence: { anyOf: [{ type: 'string' }, { type: 'null' }] }
        }
      },
      {
        calendarId: 'primary',
        eventId: 'evt_clear_2',
        event: makeSampleEvent({
          location: undefined,
          attendees: undefined,
          recurrence: undefined
        })
      }
    )

    expect(stringRecurrenceArgs.location).toBe('')
    expect(stringRecurrenceArgs.recurrence).toBe('')
    expect('attendees' in stringRecurrenceArgs).toBe(false)

    // Schema without those fields must still omit them on updateEvent.
    const minimalArgs = buildSchemaMappedArgs(
      'updateEvent',
      {
        type: 'object',
        properties: {
          calendar_id: { type: 'string' },
          event_id: { type: 'string' },
          summary: { type: 'string' },
          start_datetime: { type: 'string' },
          end_datetime: { type: 'string' }
        }
      },
      {
        calendarId: 'primary',
        eventId: 'evt_clear_3',
        event: makeSampleEvent({
          location: undefined,
          attendees: undefined,
          recurrence: undefined
        })
      }
    )

    expect('location' in minimalArgs).toBe(false)
    expect('attendees' in minimalArgs).toBe(false)
    expect('recurrence' in minimalArgs).toBe(false)
  })

  it('fails probe() with preset mismatch guidance when composio-google-calendar is selected against a tool-router server', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: { type: 'object', properties: {} } },
      { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', inputSchema: { type: 'object', properties: {} } },
      { name: 'COMPOSIO_MANAGE_CONNECTIONS', inputSchema: { type: 'object', properties: {} } }
    ]

    const mcp = makeMockMcp(routerTools, async () => {
      throw new Error('Should not execute tools when preset mismatches')
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-google-calendar'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.detectedPreset).toBe('composio-google-calendar')
    expect(probe.error).toMatch(/composio-tool-router/i)
    expect(probe.error).toMatch(/auto-detect/i)
  })

  it('calls COMPOSIO_MANAGE_CONNECTIONS to obtain connectUrl when COMPOSIO_SEARCH_TOOLS reports googlecalendar unconnected without a URL', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'COMPOSIO_SEARCH_TOOLS',
        inputSchema: { type: 'object', properties: { queries: { type: 'array' } } }
      },
      {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        inputSchema: { type: 'object', properties: {} }
      },
      {
        name: 'COMPOSIO_MANAGE_CONNECTIONS',
        inputSchema: {
          type: 'object',
          properties: {
            toolkits: { type: 'array', items: { type: 'string' } },
            session_id: { type: 'string' }
          }
        }
      }
    ]

    const calls: Array<{ name: string; args?: Record<string, unknown> }> = []
    const mcp = makeMockMcp(routerTools, async (_server, toolName, args) => {
      calls.push({ name: toolName, args })
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonTextResult({
          data: {
            session_id: 'sess_no_url',
            toolkit_connection_statuses: [
              {
                toolkit: 'googlecalendar',
                has_active_connection: false
              }
            ]
          }
        })
      }
      if (toolName === 'COMPOSIO_MANAGE_CONNECTIONS') {
        return jsonTextResult({
          data: {
            results: {
              googlecalendar: {
                status: 'initiated',
                redirect_url: 'https://connect.composio.dev/link/ln_gcal_123'
              }
            }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.authRequired).toBe(true)
    expect(probe.authLayer).toBe('toolkit')
    expect(probe.connectUrl).toBe('https://connect.composio.dev/link/ln_gcal_123')
    expect(calls.map((c) => c.name)).toEqual([
      'COMPOSIO_SEARCH_TOOLS',
      'COMPOSIO_MANAGE_CONNECTIONS'
    ])
    expect(calls[1].args).toEqual({
      toolkits: ['googlecalendar'],
      session_id: 'sess_no_url'
    })
  })

  it('formats offset-bearing exdates and rdates as valid RFC 5545 with TZID or UTC', () => {
    const schema = {
      type: 'object',
      properties: {
        calendar_id: { type: 'string' },
        summary: { type: 'string' },
        start_datetime: { type: 'string' },
        end_datetime: { type: 'string' },
        timezone: { type: 'string' },
        recurrence: { type: 'array', items: { type: 'string' } }
      }
    }

    const withTzArgs = buildSchemaMappedArgs('createEvent', schema, {
      calendarId: 'primary',
      event: makeSampleEvent({
        start: '2027-03-31T09:00:00+02:00',
        end: '2027-03-31T17:00:00+02:00',
        timezone: 'Europe/Paris',
        recurrence: {
          rrule: 'FREQ=WEEKLY;BYDAY=WE,TH,FR;UNTIL=20270531T215959Z',
          exdates: ['2027-05-06T09:00:00+02:00', '2027-05-14T07:00:00Z'],
          rdates: ['2027-05-04T09:00:00+02:00'],
          timezone: 'Europe/Paris'
        }
      })
    })

    expect(withTzArgs.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=WE,TH,FR;UNTIL=20270531T215959Z',
      'EXDATE;TZID=Europe/Paris:20270506T090000,20270514T090000',
      'RDATE;TZID=Europe/Paris:20270504T090000'
    ])

    const utcArgs = buildSchemaMappedArgs('createEvent', schema, {
      calendarId: 'primary',
      event: makeSampleEvent({
        start: '2027-03-31T09:00:00+02:00',
        end: '2027-03-31T17:00:00+02:00',
        timezone: undefined,
        recurrence: {
          rrule: 'FREQ=WEEKLY;BYDAY=WE,TH,FR',
          exdates: ['2027-05-06T09:00:00+02:00']
        }
      })
    })

    expect(utcArgs.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=WE,TH,FR',
      'EXDATE:20270506T070000Z'
    ])

    const allDayArgs = buildSchemaMappedArgs('createEvent', schema, {
      calendarId: 'primary',
      event: makeSampleEvent({
        allDay: true,
        start: '2027-01-01',
        end: '2027-01-02',
        timezone: 'Europe/Paris',
        recurrence: {
          rrule: 'FREQ=YEARLY',
          exdates: ['2028-01-01']
        }
      })
    })

    expect(allDayArgs.recurrence).toEqual([
      'RRULE:FREQ=YEARLY',
      'EXDATE;VALUE=DATE:20280101'
    ])
  })

  it('surfaces nested per-tool error, 410 sync-token expiry, and toolkit auth errors from COMPOSIO_MULTI_EXECUTE_TOOL wrapper failures', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'COMPOSIO_SEARCH_TOOLS',
        inputSchema: { type: 'object', properties: { queries: { type: 'array' } } }
      },
      {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        inputSchema: { type: 'object', properties: { tools: { type: 'array' }, session_id: { type: 'string' } } }
      }
    ]

    let nextCreatePayload: Record<string, unknown> = {}
    let nextListPayload: Record<string, unknown> = {}

    const mcp = makeMockMcp(routerTools, async (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonTextResult({
          data: {
            session_id: 'sess_err',
            tool_schemas: {
              GOOGLECALENDAR_EVENTS_LIST: {
                tool_slug: 'GOOGLECALENDAR_EVENTS_LIST',
                input_schema: {
                  type: 'object',
                  properties: { calendar_id: { type: 'string' }, sync_token: { type: 'string' } }
                }
              },
              GOOGLECALENDAR_CREATE_EVENT: {
                tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
                input_schema: {
                  type: 'object',
                  properties: {
                    calendar_id: { type: 'string' },
                    summary: { type: 'string' },
                    start_datetime: { type: 'string' },
                    end_datetime: { type: 'string' }
                  }
                }
              }
            }
          }
        })
      }

      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const slug = (args?.tools as Array<{ tool_slug: string }>)[0]?.tool_slug
        if (slug === 'GOOGLECALENDAR_CREATE_EVENT') {
          return jsonTextResult(nextCreatePayload)
        }
        if (slug === 'GOOGLECALENDAR_EVENTS_LIST') {
          return jsonTextResult(nextListPayload)
        }
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'auto'
    })

    // 1. Nested response.error surfaces instead of generic "1 out of 1 tools failed"
    nextCreatePayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
            response: {
              successful: false,
              error: 'Google Calendar API 400: Invalid recurrence rule'
            }
          }
        ]
      }
    }
    await expect(adapter.createEvent('primary', makeSampleEvent())).rejects.toThrow(
      'Google Calendar API 400: Invalid recurrence rule'
    )

    // 2. Nested results[0].error (without response) surfaces
    nextCreatePayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
            error: 'Invalid arguments: recurrence must be RFC 5545'
          }
        ]
      }
    }
    await expect(adapter.createEvent('primary', makeSampleEvent())).rejects.toThrow(
      'Invalid arguments: recurrence must be RFC 5545'
    )

    // 3. Nested 410 sync token expiry triggers fullSyncRequired instead of generic error
    nextListPayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GOOGLECALENDAR_EVENTS_LIST',
            response: {
              successful: false,
              error: '410 Sync token is no longer valid, a full sync is required.'
            }
          }
        ]
      }
    }
    await expect(
      adapter.pullChanges({ remoteCalendarId: 'primary', syncToken: 'stale_tok' })
    ).resolves.toEqual({ events: [], fullSyncRequired: true })

    // 4. Nested toolkit auth failure surfaces CalendarSyncAuthRequiredError
    nextCreatePayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
            response: {
              successful: false,
              error: 'No active connection for googlecalendar'
            }
          }
        ]
      }
    }
    await expect(adapter.createEvent('primary', makeSampleEvent())).rejects.toThrow(
      CalendarSyncAuthRequiredError
    )

    // 5. Fallback to outer wrapper error when inner result carries no error text
    nextCreatePayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GOOGLECALENDAR_CREATE_EVENT',
            response: { successful: false }
          }
        ]
      }
    }
    await expect(adapter.createEvent('primary', makeSampleEvent())).rejects.toThrow(
      '1 out of 1 tools failed'
    )
  })

  it('parses TZID-qualified EXDATE from remote recurrence into an offset-bearing ISO timestamp', async () => {
    const mcp = makeMockMcp(DIRECT_TOOLS, async (_server, toolName) => {
      if (toolName === 'GOOGLECALENDAR_EVENTS_LIST') {
        return jsonTextResult({
          items: [
            {
              id: 'g_tzid_exdate',
              summary: 'Office time',
              start: { dateTime: '2027-03-31T09:00:00+02:00', timeZone: 'Europe/Paris' },
              end: { dateTime: '2027-03-31T17:00:00+02:00', timeZone: 'Europe/Paris' },
              recurrence: [
                'RRULE:FREQ=WEEKLY;BYDAY=WE,TH,FR;UNTIL=20270531T215959Z',
                'EXDATE;TZID=Europe/Paris:20270506T090000'
              ]
            }
          ]
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpCalendarSyncAdapter({
      mcp,
      serverName: 'gcal',
      preset: 'auto'
    })

    const pulled = await adapter.pullChanges({ remoteCalendarId: 'primary' })
    expect(pulled.events).toHaveLength(1)
    expect(pulled.events[0].recurrence).toEqual({
      rrule: 'FREQ=WEEKLY;BYDAY=WE,TH,FR;UNTIL=20270531T215959Z',
      exdates: ['2027-05-06T09:00:00+02:00'],
      timezone: 'Europe/Paris'
    })
  })
})
