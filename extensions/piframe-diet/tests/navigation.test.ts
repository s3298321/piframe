import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HostNavigationBridge } from '@piframe/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DietStore } from '../src/main/store'
import type { DietGlobalBridge } from '../src/shared/types'
import { createDietTools, type PiToolDefinition } from '../index'

function getNavTool(): PiToolDefinition {
  const tool = createDietTools().find((t) => t.name === 'diet_navigate')
  if (!tool) throw new Error('diet_navigate tool not found')
  return tool
}

describe('diet_navigate tool', () => {
  let tmpDir: string
  let savedPiframe: HostNavigationBridge | undefined
  let savedDiet: DietGlobalBridge | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-diet-nav-'))
    savedPiframe = (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    savedDiet = (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
    delete (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    delete (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
  })

  afterEach(() => {
    if (savedPiframe !== undefined) {
      ;(globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__ = savedPiframe
    } else {
      delete (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
    }
    if (savedDiet !== undefined) {
      ;(globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__ = savedDiet
    } else {
      delete (globalThis as { __PIFRAME_DIET__?: DietGlobalBridge }).__PIFRAME_DIET__
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns graceful unavailable error when host navigation bridge is absent (CLI mode)', async () => {
    const tool = getNavTool()
    const res = await tool.execute('call-1', { tab: 'inventory' }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('Diet navigation requires the piframe desktop app')
    expect(res.details).toMatchObject({ reason: 'host_unavailable' })
  })

  it('navigates to requested tab, validated recipeId, and validated batchId via host bridge', async () => {
    const store = new DietStore(tmpDir)
    const recipe = store.createRecipe({
      title: 'Tofu Stir Fry',
      ingredients: [{ primary: { label: 'Tofu', quantity: 200, unit: 'g' } }]
    })
    const { batch } = store.createBatch({
      title: 'Weekday Prep',
      dishes: [{ recipeId: recipe.id, portions: 2 }]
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

    // Navigate to inventory tab
    const invRes = await tool.execute('call-inv', { tab: 'inventory' }, undefined, undefined, {
      cwd: tmpDir,
      ui: { piframe: { sessionId: 'sess-1' } }
    })
    expect(invRes.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-diet',
        workspaceId: 'diet',
        action: 'navigate',
        payload: { tab: 'inventory' }
      },
      { sessionId: 'sess-1' }
    )

    // Navigate to recipe (inferring cookbook tab when omitted)
    const recRes = await tool.execute('call-rec', { recipeId: recipe.id }, undefined, undefined, {
      cwd: tmpDir
    })
    expect(recRes.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-diet',
        workspaceId: 'diet',
        action: 'navigate',
        payload: { tab: 'cookbook', recipeId: recipe.id }
      },
      undefined
    )

    // Navigate to batch with explicit tab
    const batRes = await tool.execute(
      'call-bat',
      { tab: 'batches', batchId: batch.id },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(batRes.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-diet',
        workspaceId: 'diet',
        action: 'navigate',
        payload: { tab: 'batches', batchId: batch.id }
      },
      undefined
    )
  })

  it('returns isError: true when referenced recipeId or batchId does not exist or tab is invalid', async () => {
    const navigateWorkspace = vi.fn()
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

    const missingRecipe = await tool.execute(
      'call-missing-recipe',
      { tab: 'cookbook', recipeId: 'rcp-nonexistent' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(missingRecipe.isError).toBe(true)
    expect((missingRecipe.details as { code?: string }).code).toBe('ENOTFOUND')

    const missingBatch = await tool.execute(
      'call-missing-batch',
      { tab: 'batches', batchId: 'bat-nonexistent' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(missingBatch.isError).toBe(true)
    expect((missingBatch.details as { code?: string }).code).toBe('ENOTFOUND')

    const invalidTab = await tool.execute(
      'call-invalid-tab',
      { tab: 'groceries' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(invalidTab.isError).toBe(true)
    expect(navigateWorkspace).not.toHaveBeenCalled()
  })

  it('forwards tab: "regime" with valid date and rejects invalid calendar dates', async () => {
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

    const regimeRes = await tool.execute(
      'call-regime',
      { tab: 'regime', date: '2026-12-30' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(regimeRes.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-diet',
        workspaceId: 'diet',
        action: 'navigate',
        payload: { tab: 'regime', date: '2026-12-30' }
      },
      undefined
    )

    const inferredRes = await tool.execute(
      'call-regime-inferred',
      { date: '2026-12-31' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(inferredRes.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-diet',
        workspaceId: 'diet',
        action: 'navigate',
        payload: { tab: 'regime', date: '2026-12-31' }
      },
      undefined
    )

    navigateWorkspace.mockClear()
    const invalidDate = await tool.execute(
      'call-invalid-date',
      { tab: 'regime', date: '2026-02-31' },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(invalidDate.isError).toBe(true)
    expect((invalidDate.details as { code?: string }).code).toBe('EVALIDATION')
    expect(navigateWorkspace).not.toHaveBeenCalled()

    const nonStringDate = await tool.execute(
      'call-nonstring-date',
      { tab: 'regime', date: 20261230 },
      undefined,
      undefined,
      { cwd: tmpDir }
    )
    expect(nonStringDate.isError).toBe(true)
    expect((nonStringDate.details as { code?: string }).code).toBe('EVALIDATION')
    expect(navigateWorkspace).not.toHaveBeenCalled()
  })
})
