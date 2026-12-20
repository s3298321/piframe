import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createIsolatedBuiltinTools,
  createWorkspaceTools,
  PiHarnessService,
  ShadowWorkspace
} from '../../src/main/pi'
import { createPiframeAssetHandler, VaultManager } from '../../src/main/vault'
import type { ContextScopeState, SketchColors, SketchData } from '../../src/shared/types'

const SECRET_DIARY_TOKEN = 'SECRET_DIARY_XYZ'

function getTool(tools: ToolDefinition<any, any>[], name: string): ToolDefinition<any, any> {
  const found = tools.find((t) => t.name === name)
  if (!found) {
    throw new Error(`Expected tool '${name}' to exist`)
  }
  return found
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function dummyCtx(cwd: string): ExtensionToolContext {
  return {
    cwd,
    sessionManager: {
      getSessionId: () => 'integration-test-session',
      getSessionFile: () => undefined
    }
  } as unknown as ExtensionToolContext
}

function listShadowArtifactsForVault(realVaultPath: string): string[] {
  const shadowBase = join(tmpdir(), 'piframe-shadow')
  if (!existsSync(shadowBase)) return []
  const vaultHash = createHash('sha256').update(realVaultPath).digest('hex').slice(0, 12)
  const prefix = `${vaultHash}-`
  return readdirSync(shadowBase).filter((entry) => entry.startsWith(prefix))
}

describe('End-to-End Integration: VaultManager + PiHarnessService', () => {
  let tempRoot: string
  let vaultDir: string
  let userDataDir: string
  let vaultManager: VaultManager
  let piService: PiHarnessService

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'piframe-e2e-'))
    vaultDir = join(tempRoot, 'vault')
    userDataDir = join(tempRoot, 'user-data')
    vaultManager = new VaultManager({
      userDataDir,
      watchDebounceMs: 25,
      showItemInFolder: () => {}
    })
    piService = new PiHarnessService(vaultManager)
  })

  afterEach(async () => {
    await piService.dispose()
    vaultManager.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('enforces deny-by-default isolation, context scope toggling, sketch inclusion, Seatbelt bash confinement, session persistence across reopen, and zero leaked shadow dirs', async () => {
    // 0. Before opening a vault, getState() cleanly returns null.
    expect(vaultManager.getState()).toBeNull()

    // 1. Open vault -> creates `.piframe/piframe.db` -> create public/note.md, private/diary.md, and sketch.
    mkdirSync(vaultDir, { recursive: true })

    const openedState = vaultManager.open(vaultDir)
    const realVaultPath = openedState.vault.path
    expect(existsSync(join(realVaultPath, '.piframe', 'piframe.db'))).toBe(true)

    const contextEvents: ContextScopeState[] = []
    const unsubContext = vaultManager.onContextChanged((scope) => {
      contextEvents.push(scope)
    })

    vaultManager.createFolder('', 'public')
    vaultManager.createFolder('', 'private')

    const sketchData: SketchData = {
      version: 1,
      width: 320,
      height: 200,
      marks: [
        {
          kind: 'brush',
          width: 3,
          points: [
            [10, 10],
            [80, 90]
          ]
        }
      ]
    }
    const sketchColors: SketchColors = {
      background: '#111110',
      brush: '#eaeae6'
    }
    const sketchRelPath = vaultManager.saveSketch('.assets/initial.sketch.svg', sketchData, sketchColors)
    expect(sketchRelPath).toMatch(/^\.assets\/.+\.sketch\.svg$/)
    expect(existsSync(join(realVaultPath, sketchRelPath))).toBe(true)

    vaultManager.createFile(
      'public',
      'note.md',
      `# Public Note\n\nPUBLIC_CONTENT_ABC\n\n![Sketch](../${sketchRelPath})\n`
    )
    vaultManager.createFile(
      'private',
      'diary.md',
      `# Private Diary\n\nTop secret entry: ${SECRET_DIARY_TOKEN}\n`
    )

    // Set up real isolated tools & shadow workspace wired directly to VaultManager.
    const shadow = new ShadowWorkspace(vaultManager, 'e2e-tools')
    const builtinTools = createIsolatedBuiltinTools(realVaultPath, vaultManager, shadow)
    const workspaceTools = createWorkspaceTools(vaultManager)

    const readTool = getTool(builtinTools, 'read')
    const lsTool = getTool(builtinTools, 'ls')
    const findTool = getTool(builtinTools, 'find')
    const grepTool = getTool(builtinTools, 'grep')
    const bashTool = getTool(builtinTools, 'bash')
    const getActiveFileTool = getTool(workspaceTools, 'get_active_file')
    const getNavHistoryTool = getTool(workspaceTools, 'get_navigation_history')
    const listScopeTool = getTool(workspaceTools, 'list_context_scope')

    try {
      // 2. By default EVERYTHING is excluded — even when public/note.md is active!
      expect(vaultManager.getContextScope().resolvedFiles).toEqual([])
      vaultManager.setActiveFile('public/note.md')

      const activeDefault = await getActiveFileTool.execute('a0', {}, undefined, undefined, dummyCtx(realVaultPath))
      const activeDefaultJson = JSON.parse(textOf(activeDefault)) as { inContext: boolean; path?: string }
      expect(activeDefaultJson.inContext).toBe(false)
      expect(activeDefaultJson.path).toBeUndefined()
      expect(textOf(activeDefault)).not.toContain('public/note.md')

      await expect(
        readTool.execute('r0', { path: 'public/note.md' }, undefined, undefined, dummyCtx(realVaultPath))
      ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

      // 3. Add `public` to context -> public/note.md AND its referenced sketch in `.assets/` become accessible,
      //    while private/diary.md remains 100% invisible across ALL tools and Seatbelt bash!
      const addedScope = vaultManager.addPathToContext('public')
      expect(contextEvents).toHaveLength(1)
      expect(addedScope.resolvedFiles).toContain('public/note.md')
      expect(addedScope.resolvedFiles).toContain(sketchRelPath)
      expect(addedScope.resolvedFiles).not.toContain('private/diary.md')

      // list_context_scope shows public/note.md + sketch, never private/diary.md
      const scopeRes = await listScopeTool.execute('s1', {}, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(scopeRes)).toContain('public/note.md')
      expect(textOf(scopeRes)).toContain(sketchRelPath)
      expect(textOf(scopeRes)).not.toContain('private')
      expect(textOf(scopeRes)).not.toContain('diary.md')

      // read: public/note.md + referenced sketch succeed; private/diary.md fails with ENOENT
      const readPublic = await readTool.execute('r1', { path: 'public/note.md' }, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(readPublic)).toContain('PUBLIC_CONTENT_ABC')

      const readSketch = await readTool.execute('r2', { path: sketchRelPath }, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(readSketch)).toContain('piframe-sketch')

      await expect(
        readTool.execute('r3', { path: 'private/diary.md' }, undefined, undefined, dummyCtx(realVaultPath))
      ).rejects.toSatisfy((err: unknown) => {
        const e = err as NodeJS.ErrnoException
        return e.code === 'ENOENT' && !e.message.includes(SECRET_DIARY_TOKEN)
      })

      // ls: hides private/ and .piframe/
      const lsRoot = await lsTool.execute('l1', {}, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(lsRoot)).toContain('public')
      expect(textOf(lsRoot)).not.toContain('private')
      expect(textOf(lsRoot)).not.toContain('.piframe')

      // find: includes public/note.md and referenced sketch, excludes private/diary.md
      const findAll = await findTool.execute('f1', { pattern: '**/*' }, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(findAll)).toContain('public/note.md')
      expect(textOf(findAll)).toContain(sketchRelPath)
      expect(textOf(findAll)).not.toContain('private/diary.md')

      // grep: finds PUBLIC_CONTENT_ABC, zero matches for SECRET_DIARY_XYZ
      const grepPublic = await grepTool.execute('g1', { pattern: 'PUBLIC_CONTENT_ABC' }, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(grepPublic)).toContain('public/note.md')

      const grepSecret = await grepTool.execute('g2', { pattern: SECRET_DIARY_TOKEN }, undefined, undefined, dummyCtx(realVaultPath))
      expect(textOf(grepSecret)).toBe('No matches found')
      expect(textOf(grepSecret)).not.toContain(SECRET_DIARY_TOKEN)

      // bash (macOS Seatbelt sandbox-exec): sees public/note.md and sketch, cannot see private/diary.md
      // even when attempting to escape via absolute realVaultPath!
      const bashPublic = await bashTool.execute(
        'b1',
        { command: `cat public/note.md && test -f "${sketchRelPath}" && echo SKETCH_PRESENT` },
        undefined,
        undefined,
        dummyCtx(shadow.getShadowRoot())
      )
      expect(textOf(bashPublic)).toContain('PUBLIC_CONTENT_ABC')
      expect(textOf(bashPublic)).toContain('SKETCH_PRESENT')

      const bashEscape = await bashTool.execute(
        'b2',
        {
          command: `ls -la; cat private/diary.md 2>&1 || true; cat "${join(realVaultPath, 'private', 'diary.md')}" 2>&1 || true`
        },
        undefined,
        undefined,
        dummyCtx(shadow.getShadowRoot())
      )
      const escapeOutput = textOf(bashEscape)
      expect(escapeOutput).not.toContain(SECRET_DIARY_TOKEN)
      expect(escapeOutput).not.toContain('private/diary.md\n')

      // get_active_file & get_navigation_history:
      // public/note.md is visible when active; switching to private/diary.md returns { inContext: false }
      // and completely omits private/diary.md from navigation history!
      const activePublic = await getActiveFileTool.execute('a1', {}, undefined, undefined, dummyCtx(realVaultPath))
      const activePublicJson = JSON.parse(textOf(activePublic)) as { inContext: boolean; path?: string }
      expect(activePublicJson.inContext).toBe(true)
      expect(activePublicJson.path).toBe('public/note.md')

      vaultManager.setActiveFile('private/diary.md')

      const activePrivate = await getActiveFileTool.execute('a2', {}, undefined, undefined, dummyCtx(realVaultPath))
      const activePrivateJson = JSON.parse(textOf(activePrivate)) as { inContext: boolean; path?: string }
      expect(activePrivateJson.inContext).toBe(false)
      expect(activePrivateJson.path).toBeUndefined()
      expect(textOf(activePrivate)).not.toContain('private')
      expect(textOf(activePrivate)).not.toContain('diary.md')

      const navRes = await getNavHistoryTool.execute('n1', { limit: 20 }, undefined, undefined, dummyCtx(realVaultPath))
      const navJson = JSON.parse(textOf(navRes)) as { entries: Array<{ path: string }>; count: number }
      expect(navJson.entries.map((e) => e.path)).toContain('public/note.md')
      expect(navJson.entries.map((e) => e.path)).not.toContain('private/diary.md')
      expect(textOf(navRes)).not.toContain('diary.md')

      // 4. Create a real `pi` session via PiHarnessService, verify session metadata persists
      //    in `.piframe/piframe.db` and survives vault close + reopen!
      const createdSession = await piService.createSession('Integration Test Chat')
      expect(createdSession.id).toBeTruthy()
      expect(createdSession.title).toBe('Integration Test Chat')
      expect(createdSession.status).toBe('idle')
      expect(createdSession.lastUserMessageAt).toBeNull()

      const listedBeforeReopen = await piService.listSessions()
      expect(listedBeforeReopen.some((s) => s.id === createdSession.id)).toBe(true)

      // Shadow dir for the mounted session should currently exist.
      expect(listShadowArtifactsForVault(realVaultPath).length).toBeGreaterThan(0)

      // Dispose PiHarnessService & close VaultManager, then reopen vault with fresh instances.
      shadow.dispose()
      await piService.dispose()
      unsubContext()
      vaultManager.close()

      // 6a. Verify zero leaked shadow dirs after dispose!
      expect(listShadowArtifactsForVault(realVaultPath)).toEqual([])

      vaultManager = new VaultManager({
        userDataDir,
        watchDebounceMs: 25,
        showItemInFolder: () => {}
      })
      vaultManager.open(realVaultPath)
      piService = new PiHarnessService(vaultManager)

      const listedAfterReopen = await piService.listSessions()
      expect(listedAfterReopen).toHaveLength(1)
      expect(listedAfterReopen[0]?.id).toBe(createdSession.id)
      expect(listedAfterReopen[0]?.title).toBe('Integration Test Chat')

      // Context scope also persisted in SQLite across reopen.
      expect(vaultManager.getContextScope().resolvedFiles).toContain('public/note.md')
      expect(vaultManager.getContextScope().resolvedFiles).toContain(sketchRelPath)

      // 5. Remove `public` from context -> public/note.md and its sketch immediately become invisible again!
      const afterRemove = vaultManager.removePathFromContext('public')
      expect(afterRemove.entries).toEqual([])
      expect(afterRemove.resolvedFiles).toEqual([])

      const shadow2 = new ShadowWorkspace(vaultManager, 'e2e-after-remove')
      const tools2 = createIsolatedBuiltinTools(realVaultPath, vaultManager, shadow2)
      const wsTools2 = createWorkspaceTools(vaultManager)
      try {
        vaultManager.setActiveFile('public/note.md')

        await expect(
          getTool(tools2, 'read').execute('r4', { path: 'public/note.md' }, undefined, undefined, dummyCtx(realVaultPath))
        ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

        await expect(
          getTool(tools2, 'read').execute('r5', { path: sketchRelPath }, undefined, undefined, dummyCtx(realVaultPath))
        ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

        const grepAfter = await getTool(tools2, 'grep').execute(
          'g3',
          { pattern: 'PUBLIC_CONTENT_ABC' },
          undefined,
          undefined,
          dummyCtx(realVaultPath)
        )
        expect(textOf(grepAfter)).toBe('No matches found')

        const activeAfter = await getTool(wsTools2, 'get_active_file').execute(
          'a3',
          {},
          undefined,
          undefined,
          dummyCtx(realVaultPath)
        )
        const activeAfterJson = JSON.parse(textOf(activeAfter)) as { inContext: boolean; path?: string }
        expect(activeAfterJson.inContext).toBe(false)
        expect(activeAfterJson.path).toBeUndefined()

        const bashAfter = await getTool(tools2, 'bash').execute(
          'b3',
          { command: 'ls -A' },
          undefined,
          undefined,
          dummyCtx(shadow2.getShadowRoot())
        )
        const bashAfterOut = textOf(bashAfter).trim()
        expect(bashAfterOut === '' || bashAfterOut === '(no output)').toBe(true)
        expect(bashAfterOut).not.toContain('public')
        expect(bashAfterOut).not.toContain('private')
      } finally {
        shadow2.dispose()
      }

      // 6b. Dispose cleanly and verify zero leaked temp shadow dirs!
      await piService.dispose()
      expect(listShadowArtifactsForVault(realVaultPath)).toEqual([])
    } finally {
      shadow.dispose()
      unsubContext()
    }
  })

  it('cleanly tears down sessions and shadows when switching vaults and enforces asset protocol boundaries', async () => {
    const vaultADir = join(tempRoot, 'vault-a')
    const vaultBDir = join(tempRoot, 'vault-b')
    mkdirSync(vaultADir, { recursive: true })
    mkdirSync(vaultBDir, { recursive: true })

    // Open Vault A, create session + sketch, switch theme to panda
    const stateA = vaultManager.open(vaultADir)
    const realVaultA = stateA.vault.path
    vaultManager.updateSettings({ theme: 'panda' })
    const sketchRel = vaultManager.saveSketch(
      '.assets/diagram.sketch.svg',
      {
        version: 1,
        width: 240,
        height: 160,
        marks: [{ kind: 'rectangle', width: 2, points: [[10, 10], [100, 80]] }]
      },
      { background: '#fbfbfa', brush: '#1d1d1c' }
    )
    const sessionA = await piService.createSession('Vault A Chat')
    expect(listShadowArtifactsForVault(realVaultA).length).toBeGreaterThan(0)

    // Verify piframe-asset:// protocol serves sketch from Vault A and blocks .piframe/ & traversal
    const assetHandler = createPiframeAssetHandler(() => vaultManager.getVaultPath())
    const sketchUrl = vaultManager.getAssetUrl(sketchRel)
    const okRes = await assetHandler(new Request(sketchUrl))
    expect(okRes.status).toBe(200)
    expect(await okRes.text()).toContain('piframe-sketch')

    const dbRes = await assetHandler(new Request('piframe-asset://vault/.piframe/piframe.db'))
    expect(dbRes.status).toBe(403)

    const traversalRes = await assetHandler(new Request('piframe-asset://vault/%2e%2e%2fetc%2fpasswd'))
    expect(traversalRes.status).toBe(403)

    // Switch to Vault B: dispose PiHarnessService first, open Vault B, create fresh PiHarnessService
    await piService.dispose()
    expect(listShadowArtifactsForVault(realVaultA)).toEqual([])

    const stateB = vaultManager.open(vaultBDir)
    const realVaultB = stateB.vault.path
    piService = new PiHarnessService(vaultManager)

    // Vault B has default bond theme and zero sessions from Vault A
    expect(stateB.settings.theme).toBe('bond')
    const sessionsB = await piService.listSessions()
    expect(sessionsB).toEqual([])
    expect(sessionsB.some((s) => s.id === sessionA.id)).toBe(false)

    // Sketch from Vault A is no longer served after switching to Vault B
    const missingInB = await assetHandler(new Request(sketchUrl))
    expect(missingInB.status).toBe(404)

    // Recent vaults tracks both Vault B (most recent) and Vault A
    const recent = vaultManager.getRecent()
    expect(recent.map((v) => v.path)).toEqual([realVaultB, realVaultA])

    await piService.dispose()
    expect(listShadowArtifactsForVault(realVaultB)).toEqual([])
  })
})
