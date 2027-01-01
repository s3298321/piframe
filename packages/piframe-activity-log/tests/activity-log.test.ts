import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createActivityLogTools,
  createActivityLogger,
  defaultResolveProjectPath,
  makeActivityLogEntry,
  resolveContainedLogPath,
  snippetForSummary
} from '../src/index'

describe('@piframe/activity-log', () => {
  let projectDir: string

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-activity-log-'))
  })

  afterEach(() => {
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('appends, reads, searches, and summarizes JSONL entries while ignoring malformed lines', () => {
    const logger = createActivityLogger<'created' | 'updated' | 'deleted', 'item' | 'note'>({
      relRoot: '.pi/piframe-extension-data/test-ext',
      seedEntityTypes: ['item', 'note']
    })

    logger.append(projectDir, [
      makeActivityLogEntry({
        timestamp: '2026-12-20T10:00:00.000Z',
        actor: 'user',
        action: 'created',
        entityType: 'item',
        entityId: 'i1',
        entityTitle: 'Alpha',
        summary: 'Created item Alpha',
        details: { tag: 'launch' }
      }),
      makeActivityLogEntry({
        timestamp: '2026-12-21T15:30:00.000Z',
        actor: 'agent',
        action: 'updated',
        entityType: 'item',
        entityId: 'i1',
        entityTitle: 'Alpha v2',
        summary: 'Updated title on item Alpha v2',
        changes: [{ field: 'title', from: 'Alpha', to: 'Alpha v2' }]
      })
    ])

    // Append a malformed line to confirm resilient parsing
    writeFileSync(logger.resolvePath(projectDir), '{"broken\n', { flag: 'a' })

    const entries = logger.read(projectDir)
    expect(entries).toHaveLength(2)

    const searched = logger.search(projectDir, { actor: 'agent', compact: true })
    expect(searched.totalMatched).toBe(1)
    expect(searched.entries[0]!.entityTitle).toBe('Alpha v2')
    expect('changes' in searched.entries[0]!).toBe(false)

    const summary = logger.summarize(projectDir)
    expect(summary.totalEntries).toBe(2)
    expect(summary.byActor).toEqual({ user: 1, agent: 1 })
    expect(summary.byAction).toEqual({ created: 1, updated: 1 })
    expect(summary.byEntityType).toEqual({ item: 2, note: 0 })
    expect(summary.topEntities[0]?.entityId).toBe('i1')
    expect(summary.topEntities[0]?.count).toBe(2)
  })

  it('rejects symlinked storage roots and escaping log files', () => {
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-outside-'))
    try {
      const parent = path.join(projectDir, '.pi', 'piframe-extension-data')
      mkdirSync(parent, { recursive: true })
      symlinkSync(outsideDir, path.join(parent, 'test-ext'))
      expect(() =>
        resolveContainedLogPath(projectDir, '.pi/piframe-extension-data/test-ext')
      ).toThrow(/symlink/i)
    } finally {
      rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('creates standardized Pi log search and summary tools with validation and filtering', async () => {
    const relRoot = '.pi/piframe-extension-data/demo-ext'
    const logger = createActivityLogger<'imported' | 'completed', 'course' | 'lesson'>({ relRoot })
    logger.log(projectDir, {
      timestamp: '2026-12-22T09:00:00.000Z',
      actor: 'user',
      action: 'imported',
      entityType: 'course',
      entityId: 'c1',
      entityTitle: 'Systems 101',
      summary: 'Imported course Systems 101'
    })
    logger.log(projectDir, {
      timestamp: '2026-12-23T11:00:00.000Z',
      actor: 'agent',
      action: 'completed',
      entityType: 'lesson',
      entityId: 'l1',
      entityTitle: 'Memory Layout',
      summary: 'Completed lesson Memory Layout'
    })

    ;(globalThis as { __PIFRAME__?: { getProjectPath?: () => string | null } }).__PIFRAME__ = {
      getProjectPath: () => projectDir
    }
    expect(defaultResolveProjectPath({ cwd: projectDir })).toBe(projectDir)
    expect(defaultResolveProjectPath(undefined)).toBe(projectDir)

    const [searchTool, summaryTool] = createActivityLogTools({
      toolPrefix: 'demo',
      extensionLabel: 'Demo',
      relRoot,
      actions: ['imported', 'completed'] as const,
      entityTypes: ['course', 'lesson'] as const,
      seedEntityTypes: ['course', 'lesson'] as const
    })

    expect(searchTool.name).toBe('demo_log_search')
    expect(summaryTool.name).toBe('demo_log_summary')

    const res = await searchTool.execute(
      'call-1',
      { query: 'Memory', since: '2026-12-23', until: '2026-12-23' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(res.isError).toBeFalsy()
    expect((res.details as { totalMatched: number }).totalMatched).toBe(1)

    const badAction = await searchTool.execute(
      'call-2',
      { action: 'bogus' },
      undefined,
      undefined,
      { cwd: projectDir }
    )
    expect(badAction.isError).toBe(true)

    const sumRes = await summaryTool.execute('call-3', {}, undefined, undefined, { cwd: projectDir })
    expect(sumRes.isError).toBeFalsy()
    expect((sumRes.details as { byActor: { user: number; agent: number } }).byActor).toEqual({
      user: 1,
      agent: 1
    })

    const [missingSearch, missingSummary] = createActivityLogTools({
      toolPrefix: 'demo',
      extensionLabel: 'Demo',
      relRoot,
      actions: ['imported', 'completed'] as const,
      entityTypes: ['course', 'lesson'] as const,
      resolveProject: () => null
    })
    const noProjectSearch = await missingSearch.execute('call-4', {}, undefined, undefined, {})
    expect(noProjectSearch.isError).toBe(true)
    expect(noProjectSearch.content[0]?.text).toBe('No active project found.')

    const noProjectSummary = await missingSummary.execute('call-5', {}, undefined, undefined, {})
    expect(noProjectSummary.isError).toBe(true)
    expect(noProjectSummary.content[0]?.text).toBe('No active project found.')

    expect(snippetForSummary('  hello   world  ', 8)).toBe('hello w…')
  })
})
