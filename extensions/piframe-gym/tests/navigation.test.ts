import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HostNavigationBridge } from '@piframe/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGymTools, type PiToolDefinition } from '../index'
import { GymStore } from '../src/main/store'
import type { GymGlobalBridge } from '../src/shared/types'

function getNavTool(): PiToolDefinition {
  const tool = createGymTools().find((t) => t.name === 'gym_navigate')
  if (!tool) throw new Error('gym_navigate tool not found')
  return tool
}

describe('gym_navigate tool', () => {
  let tmpDir: string
  let savedPiframe: HostNavigationBridge | undefined
  let savedGym: GymGlobalBridge | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-nav-'))
    savedPiframe = (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    savedGym = globalThis.__PIFRAME_GYM__
    delete (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    delete globalThis.__PIFRAME_GYM__
  })

  afterEach(() => {
    if (savedPiframe !== undefined) {
      ;(globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__ = savedPiframe
    } else {
      delete (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    }
    if (savedGym !== undefined) {
      globalThis.__PIFRAME_GYM__ = savedGym
    } else {
      delete globalThis.__PIFRAME_GYM__
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns graceful unavailable error in CLI mode', async () => {
    const tool = getNavTool()
    const res = await tool.execute('c1', { view: 'progress' }, undefined, undefined, { cwd: tmpDir })
    expect(res.isError).toBe(true)
    expect(res.details).toMatchObject({ reason: 'host_unavailable' })
  })

  it('dispatches valid view, date, programId, and exerciseId payloads and rejects invalid ones', async () => {
    const store = new GymStore(tmpDir)
    const prog = store.createProgram({
      name: 'Upper Lower',
      days: [
        {
          name: 'Upper A',
          exercises: [
            { exerciseId: 'barbell-bench-press', targetSets: 3, repRangeMin: 8, repRangeMax: 12 }
          ]
        }
      ]
    })

    const navigateWorkspace = vi.fn().mockResolvedValue({ ok: true, state: { ok: true } })
    ;(globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__ = {
      apiVersion: 1,
      getVaultPath: () => tmpDir,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: vi.fn(),
        openWorkspace: vi.fn(),
        navigateWorkspace
      }
    }

    const tool = getNavTool()

    const rDay = await tool.execute('c1', { view: 'day', date: '2026-12-30' }, undefined, undefined, {
      cwd: tmpDir,
      ui: { piframe: { sessionId: 'sess-1' } }
    })
    expect(rDay.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-gym',
        workspaceId: 'gym',
        action: 'navigate',
        payload: { view: 'day', date: '2026-12-30' }
      },
      { sessionId: 'sess-1' }
    )

    const rProg = await tool.execute('c2', { programId: prog.program.id }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(rProg.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-gym',
        workspaceId: 'gym',
        action: 'navigate',
        payload: { view: 'programs', programId: prog.program.id }
      },
      undefined
    )

    const rEx = await tool.execute('c3', { exerciseId: 'barbell-bench-press' }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(rEx.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-gym',
        workspaceId: 'gym',
        action: 'navigate',
        payload: { view: 'exercises', exerciseId: 'barbell-bench-press' }
      },
      undefined
    )

    const badView = await tool.execute('c4', { view: 'unknown' }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(badView.isError).toBe(true)

    const badDate = await tool.execute('c5', { date: '2026-02-30' }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(badDate.isError).toBe(true)
  })
})
