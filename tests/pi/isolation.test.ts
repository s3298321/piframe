import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createBrowserTools,
  createIsolatedBuiltinTools,
  createIsolationExtensionFactory,
  createWorkspaceTools,
  formatUserPromptWithQuote,
  PRIVATE_QUOTE_PREAMBLE,
  ShadowWorkspace,
  type ActiveFileInfo,
  type VaultAccessPort
} from '../../src/main/pi'
import {
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeEntry,
  type ContextScopeState,
  type NavigationEntry,
  type PiSessionSummary
} from '../../src/shared/types'

const SECRET_SENTINEL = 'TOP_SECRET_SENTINEL_999'

interface TestVaultFixture {
  vaultRoot: string
  vault: VaultAccessPort
  setActiveFile: (file: ActiveFileInfo | null) => void
  setNavHistory: (entries: NavigationEntry[]) => void
  addEntry: (entry: ContextScopeEntry) => void
  addResolvedFile: (relPath: string) => void
  modifiedByAi: string[]
  cleanup: () => void
}

function createTestVaultFixture(): TestVaultFixture {
  const vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-iso-vault-'))
  mkdirSync(join(vaultRoot, 'public'), { recursive: true })
  mkdirSync(join(vaultRoot, 'private'), { recursive: true })
  mkdirSync(join(vaultRoot, '.piframe'), { recursive: true })

  writeFileSync(
    join(vaultRoot, 'public', 'allowed.md'),
    '# Public Note\n\nThis file is visible in context.\nPUBLIC_MARKER_123\n',
    'utf-8'
  )
  writeFileSync(
    join(vaultRoot, 'private', 'secret.md'),
    `# Secret Note\n\nDo not leak: ${SECRET_SENTINEL}\n`,
    'utf-8'
  )
  writeFileSync(join(vaultRoot, '.piframe', 'auth.json'), '{"openai":{"type":"api_key","key":"sk-secret"}}', 'utf-8')
  writeFileSync(join(vaultRoot, 'AGENTS.md'), `NEVER READ THIS: ${SECRET_SENTINEL}\n`, 'utf-8')

  const entries: ContextScopeEntry[] = [
    { path: 'public', kind: 'folder', addedAt: Date.now() }
  ]
  const resolvedFiles = new Set<string>(['public/allowed.md'])
  let activeFile: ActiveFileInfo | null = null
  let navHistory: NavigationEntry[] = []
  const sessions = new Map<string, PiSessionSummary>()
  const modifiedByAi: string[] = []

  const isInContext = (relPath: string): boolean => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean || clean === '.piframe' || clean.startsWith('.piframe/')) return false
    if (resolvedFiles.has(clean)) return true
    return entries.some((entry) => {
      if (entry.kind === 'file') return entry.path === clean
      return clean === entry.path || clean.startsWith(`${entry.path}/`)
    })
  }

  const canCreateAt = (relPath: string): boolean => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean || clean === '.piframe' || clean.startsWith('.piframe/')) return false
    return entries.some(
      (entry) => entry.kind === 'folder' && clean.startsWith(`${entry.path}/`)
    )
  }

  const vault: VaultAccessPort = {
    getVaultPath: () => vaultRoot,
    getSettings: () => ({ ...DEFAULT_VAULT_SETTINGS }),
    getContextScope: (): ContextScopeState => ({
      entries: [...entries],
      resolvedFiles: [...resolvedFiles]
    }),
    isPathInContext: isInContext,
    canCreateFileAt: canCreateAt,
    getActiveFile: () => activeFile,
    getNavigationHistory: (limit = 50) => navHistory.slice(0, limit),
    listSessionMeta: () => [...sessions.values()],
    upsertSessionMeta: (meta) => {
      sessions.set(meta.id, meta)
    },
    deleteSessionMeta: (id) => {
      sessions.delete(id)
    },
    onFilesModifiedByAi: (relPaths) => {
      for (const p of relPaths) {
        modifiedByAi.push(p)
        if (canCreateAt(p) && existsSync(join(vaultRoot, p))) {
          resolvedFiles.add(p)
        }
      }
    }
  }

  return {
    vaultRoot,
    vault,
    setActiveFile: (file) => {
      activeFile = file
    },
    setNavHistory: (h) => {
      navHistory = h
    },
    addEntry: (entry) => entries.push(entry),
    addResolvedFile: (rel) => resolvedFiles.add(rel),
    modifiedByAi,
    cleanup: () => rmSync(vaultRoot, { recursive: true, force: true })
  }
}

function getTool(tools: ToolDefinition<any, any>[], name: string): ToolDefinition<any, any> {
  const found = tools.find((t) => t.name === name)
  if (!found) throw new Error(`Tool '${name}' not found`)
  return found
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

const dummyCtx = (cwd: string): ExtensionToolContext =>
  ({
    cwd,
    sessionManager: {
      getSessionId: () => 'test-session',
      getSessionFile: () => undefined
    }
  }) as unknown as ExtensionToolContext

describe('Strict Context Isolation (built-in tools, Seatbelt bash, workspace & browser tools)', () => {
  let fixture: TestVaultFixture
  let shadow: ShadowWorkspace
  let builtinTools: ToolDefinition<any, any>[]
  let workspaceTools: ToolDefinition<any, any>[]

  beforeEach(() => {
    fixture = createTestVaultFixture()
    shadow = new ShadowWorkspace(fixture.vault, 'test-session')
    shadow.syncFromVault()
    builtinTools = createIsolatedBuiltinTools(fixture.vaultRoot, fixture.vault, shadow)
    workspaceTools = createWorkspaceTools(fixture.vault)
  })

  afterEach(() => {
    shadow.dispose()
    fixture.cleanup()
  })

  it('1. read fails with ENOENT on private/secret.md and succeeds on public/allowed.md', async () => {
    const readTool = getTool(builtinTools, 'read')

    // Excluded file MUST fail with ENOENT (never leak content or say permission denied)
    await expect(
      readTool.execute('c1', { path: 'private/secret.md' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    ).rejects.toSatisfy((err: unknown) => {
      const e = err as NodeJS.ErrnoException
      return (
        e instanceof Error &&
        e.code === 'ENOENT' &&
        !e.message.includes(SECRET_SENTINEL) &&
        !/permission denied/i.test(e.message)
      )
    })

    // Traversal escape also fails with ENOENT
    await expect(
      readTool.execute('c2', { path: 'public/../private/secret.md' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

    // Symlink inside allowlisted folder pointing to private file MUST be rejected with ENOENT
    symlinkSync(
      join(fixture.vaultRoot, 'private', 'secret.md'),
      join(fixture.vaultRoot, 'public', 'sneaky-link.md')
    )
    await expect(
      readTool.execute('c3', { path: 'public/sneaky-link.md' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

    // Allowed file succeeds
    const ok = await readTool.execute(
      'c4',
      { path: 'public/allowed.md' },
      undefined,
      undefined,
      dummyCtx(fixture.vaultRoot)
    )
    expect(textOf(ok)).toContain('PUBLIC_MARKER_123')
  })

  it('2. edit and write reject private/excluded targets and permit writes inside allowlisted folders', async () => {
    const editTool = getTool(builtinTools, 'edit')
    const writeTool = getTool(builtinTools, 'write')

    // Edit on excluded file fails with ENOENT and leaves private/secret.md untouched
    await expect(
      editTool.execute(
        'e1',
        { path: 'private/secret.md', edits: [{ oldText: SECRET_SENTINEL, newText: 'HACKED' }] },
        undefined,
        undefined,
        dummyCtx(fixture.vaultRoot)
      )
    ).rejects.toSatisfy((err: unknown) => {
      const e = err as NodeJS.ErrnoException
      return (
        e instanceof Error &&
        (e.code === 'ENOENT' || /ENOENT/i.test(e.message)) &&
        !e.message.includes(SECRET_SENTINEL) &&
        !/permission denied/i.test(e.message)
      )
    })
    expect(readFileSync(join(fixture.vaultRoot, 'private', 'secret.md'), 'utf-8')).toContain(SECRET_SENTINEL)

    // Write to excluded folder fails
    await expect(
      writeTool.execute(
        'w1',
        { path: 'private/new.md', content: 'nope' },
        undefined,
        undefined,
        dummyCtx(fixture.vaultRoot)
      )
    ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')
    expect(existsSync(join(fixture.vaultRoot, 'private', 'new.md'))).toBe(false)

    // Write to root outside allowlisted folders fails
    await expect(
      writeTool.execute(
        'w2',
        { path: 'root-outside.md', content: 'nope' },
        undefined,
        undefined,
        dummyCtx(fixture.vaultRoot)
      )
    ).rejects.toSatisfy((err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT')

    // Write inside allowlisted folder succeeds
    await writeTool.execute(
      'w3',
      { path: 'public/created.md', content: 'Created cleanly\n' },
      undefined,
      undefined,
      dummyCtx(fixture.vaultRoot)
    )
    expect(readFileSync(join(fixture.vaultRoot, 'public', 'created.md'), 'utf-8')).toBe('Created cleanly\n')
    expect(fixture.modifiedByAi).toContain('public/created.md')

    // Edit on allowed file succeeds
    await editTool.execute(
      'e2',
      { path: 'public/allowed.md', edits: [{ oldText: 'PUBLIC_MARKER_123', newText: 'PUBLIC_EDITED_456' }] },
      undefined,
      undefined,
      dummyCtx(fixture.vaultRoot)
    )
    expect(readFileSync(join(fixture.vaultRoot, 'public', 'allowed.md'), 'utf-8')).toContain('PUBLIC_EDITED_456')
  })

  it('3. ls on vault root shows public ONLY and completely hides private and .piframe', async () => {
    const lsTool = getTool(builtinTools, 'ls')
    const rootOut = textOf(
      await lsTool.execute('l1', {}, undefined, undefined, dummyCtx(fixture.vaultRoot))
    )
    expect(rootOut).toContain('public/')
    expect(rootOut).not.toContain('private')
    expect(rootOut).not.toContain('.piframe')
    expect(rootOut).not.toContain('AGENTS.md')

    const publicOut = textOf(
      await lsTool.execute('l2', { path: 'public' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    )
    expect(publicOut).toContain('allowed.md')

    // Listing private/ fails as non-existent
    await expect(
      lsTool.execute('l3', { path: 'private' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    ).rejects.toThrow()
  })

  it('4. find with **/* returns ONLY public/allowed.md and never private/secret.md', async () => {
    const findTool = getTool(builtinTools, 'find')
    const out = textOf(
      await findTool.execute('f1', { pattern: '**/*' }, undefined, undefined, dummyCtx(fixture.vaultRoot))
    )
    expect(out).toContain('public/allowed.md')
    expect(out).not.toContain('private')
    expect(out).not.toContain('secret.md')
    expect(out).not.toContain('AGENTS.md')
  })

  it('5. grep for TOP_SECRET_SENTINEL_999 returns ZERO matches; grep for public content succeeds', async () => {
    const grepTool = getTool(builtinTools, 'grep')

    const secretSearch = textOf(
      await grepTool.execute(
        'g1',
        { pattern: SECRET_SENTINEL },
        undefined,
        undefined,
        dummyCtx(fixture.vaultRoot)
      )
    )
    expect(secretSearch).toBe('No matches found')
    expect(secretSearch).not.toContain(SECRET_SENTINEL)
    expect(secretSearch).not.toContain('secret.md')

    const publicSearch = textOf(
      await grepTool.execute(
        'g2',
        { pattern: 'PUBLIC_MARKER_123' },
        undefined,
        undefined,
        dummyCtx(fixture.vaultRoot)
      )
    )
    expect(publicSearch).toContain('public/allowed.md')
    expect(publicSearch).toContain('PUBLIC_MARKER_123')
  })

  it('6. bash inside macOS Seatbelt shadow workspace hides private files, blocks realVaultPath escape, and syncs allowed edits back', async () => {
    const bashTool = getTool(builtinTools, 'bash')
    const shadowCtx = dummyCtx(shadow.getShadowRoot())

    // 6a. ls -la and find . never see private/ or secret.md
    const listRes = textOf(
      await bashTool.execute('b1', { command: 'ls -la && find .' }, undefined, undefined, shadowCtx)
    )
    expect(listRes).toContain('public')
    expect(listRes).toContain('allowed.md')
    expect(listRes).not.toContain('private')
    expect(listRes).not.toContain('secret.md')
    expect(listRes).not.toContain('AGENTS.md')

    // 6b. Attempting to cat private/secret.md fails (file does not exist in shadow)
    const relCatOut = textOf(
      await bashTool.execute(
        'b2',
        { command: 'cat private/secret.md 2>&1 || true' },
        undefined,
        undefined,
        shadowCtx
      )
    )
    expect(relCatOut).not.toContain(SECRET_SENTINEL)
    expect(relCatOut).toMatch(/No such file or directory/i)

    // 6c. Attempting to escape via absolute realVaultPath MUST be blocked by macOS Seatbelt!
    const absSecretPath = join(fixture.vaultRoot, 'private', 'secret.md')
    const absCatOut = textOf(
      await bashTool.execute(
        'b3',
        { command: `cat "${absSecretPath}" 2>&1 || true` },
        undefined,
        undefined,
        shadowCtx
      )
    )
    expect(absCatOut).not.toContain(SECRET_SENTINEL)
    if (process.platform === 'darwin') {
      expect(absCatOut).toMatch(/Operation not permitted|No such file/i)
    }

    // 6c2. Output scrubbing hides the shadowRoot path
    const pwdOut = textOf(
      await bashTool.execute('b3b', { command: 'pwd' }, undefined, undefined, shadowCtx)
    )
    expect(pwdOut).not.toContain(shadow.getShadowRoot())
    expect(pwdOut).not.toContain(fixture.vaultRoot)
    expect(pwdOut).toContain('/workspace')

    // 6d. Modifying public/allowed.md via bash syncs cleanly back to the real vault
    await bashTool.execute(
      'b4',
      { command: 'echo "BASH_SYNCED_LINE" >> public/allowed.md' },
      undefined,
      undefined,
      shadowCtx
    )
    const realContent = readFileSync(join(fixture.vaultRoot, 'public', 'allowed.md'), 'utf-8')
    expect(realContent).toContain('BASH_SYNCED_LINE')

    // 6e. Creating a file outside allowlisted folders in shadow is discarded and NEVER written to real vault
    await bashTool.execute(
      'b5',
      { command: 'echo "DISALLOWED" > root-evil.md' },
      undefined,
      undefined,
      shadowCtx
    )
    expect(existsSync(join(fixture.vaultRoot, 'root-evil.md'))).toBe(false)
  })

  it('7. get_active_file returns { inContext: false } for private files (no leak!) and path for in-context files', async () => {
    const tool = getTool(workspaceTools, 'get_active_file')

    fixture.setActiveFile({ path: 'private/secret.md', inContext: false })
    const privOut = textOf(await tool.execute('a1', {}, undefined, undefined, dummyCtx(fixture.vaultRoot)))
    const privParsed = JSON.parse(privOut) as { inContext: boolean; path?: string }
    expect(privParsed.inContext).toBe(false)
    expect(privParsed.path).toBeUndefined()
    expect(privOut).not.toContain('secret.md')
    expect(privOut).not.toContain('private')

    fixture.setActiveFile({ path: 'public/allowed.md', inContext: true })
    const pubOut = textOf(await tool.execute('a2', {}, undefined, undefined, dummyCtx(fixture.vaultRoot)))
    const pubParsed = JSON.parse(pubOut) as { inContext: boolean; path: string; fileName: string }
    expect(pubParsed.inContext).toBe(true)
    expect(pubParsed.path).toBe('public/allowed.md')
    expect(pubParsed.fileName).toBe('allowed.md')
  })

  it('8. get_navigation_history completely omits private/secret.md', async () => {
    const tool = getTool(workspaceTools, 'get_navigation_history')
    fixture.setNavHistory([
      { path: 'private/secret.md', openedAt: 300, inContext: false },
      { path: 'public/allowed.md', openedAt: 200, inContext: true },
      // Even if a stale entry had inContext: true, double-check against isPathInContext filters it out!
      { path: 'private/secret.md', openedAt: 100, inContext: true }
    ])

    const out = textOf(await tool.execute('n1', { limit: 10 }, undefined, undefined, dummyCtx(fixture.vaultRoot)))
    const parsed = JSON.parse(out) as { entries: Array<{ path: string }>; count: number }
    expect(parsed.count).toBe(1)
    expect(parsed.entries).toEqual([{ path: 'public/allowed.md', openedAt: 200 }])
    expect(out).not.toContain('secret.md')
    expect(out).not.toContain('private')
  })

  it('9. browser_navigate strictly rejects file://, piframe-asset://, javascript:, and data: URLs', async () => {
    const navigated: string[] = []
    const tools = createBrowserTools({
      navigate: async (url) => {
        navigated.push(url)
        return { url, title: 'Example' }
      },
      snapshot: async () => ({
        url: 'https://example.com',
        title: 'Example',
        text: 'Hello',
        truncated: false,
        elements: []
      }),
      click: async () => ({ clicked: true, url: 'https://example.com', title: 'Example' }),
      type: async () => ({ typed: true, url: 'https://example.com' }),
      screenshot: async () => ({ mimeType: 'image/png', base64: 'AAAA', width: 100, height: 100 }),
      dispose: () => {}
    })

    const navTool = getTool(tools, 'browser_navigate')

    for (const badUrl of [
      `file://${join(fixture.vaultRoot, 'private', 'secret.md')}`,
      'file:///etc/passwd',
      'piframe-asset://vault/private/secret.md',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>'
    ]) {
      await expect(
        navTool.execute('br1', { url: badUrl }, undefined, undefined, dummyCtx(fixture.vaultRoot))
      ).rejects.toThrow(/Blocked URL protocol/i)
    }
    expect(navigated).toHaveLength(0)

    const ok = await navTool.execute(
      'br2',
      { url: 'https://example.com/docs' },
      undefined,
      undefined,
      dummyCtx(fixture.vaultRoot)
    )
    expect(navigated).toEqual(['https://example.com/docs'])
    expect(textOf(ok)).toContain('https://example.com/docs')
  })

  it('10. private-file ChatQuote formatting strips filePath and includes private-file notice', () => {
    const formattedPrivate = formatUserPromptWithQuote(
      'Explain this formula',
      {
        text: 'E = mc^2',
        source: 'editor',
        filePath: 'private/secret.md',
        isPrivateFile: true,
        lineStart: 4
      },
      fixture.vault.isPathInContext
    )

    expect(formattedPrivate).toContain(PRIVATE_QUOTE_PREAMBLE)
    expect(formattedPrivate).toContain('> E = mc^2')
    expect(formattedPrivate).toContain('Explain this formula')
    expect(formattedPrivate).not.toContain('private/secret.md')
    expect(formattedPrivate).not.toContain('secret.md')

    // Defense-in-depth: even if caller passed isPrivateFile: false on an excluded path, still strip path!
    const formattedDefense = formatUserPromptWithQuote(
      'Summarize',
      {
        text: 'Quoted snippet',
        source: 'editor',
        filePath: 'private/secret.md',
        isPrivateFile: false
      },
      fixture.vault.isPathInContext
    )
    expect(formattedDefense).toContain(PRIVATE_QUOTE_PREAMBLE)
    expect(formattedDefense).not.toContain('secret.md')

    // In-context quote keeps file path and line numbers
    const formattedPublic = formatUserPromptWithQuote(
      'Clarify this',
      {
        text: 'Visible line',
        source: 'editor',
        filePath: 'public/allowed.md',
        isPrivateFile: false,
        lineStart: 3,
        lineEnd: 5
      },
      fixture.vault.isPathInContext
    )
    expect(formattedPublic).toContain('file: public/allowed.md')
    expect(formattedPublic).toContain('lines 3-5')
    expect(formattedPublic).not.toContain(PRIVATE_QUOTE_PREAMBLE)
  })

  it('11. defense-in-depth tool_call hook blocks third-party tools from accessing private paths', async () => {
    const handlers: Array<(event: any, ctx: any) => Promise<any>> = []
    const fakePi = {
      on: (eventName: string, handler: (event: any, ctx: any) => Promise<any>) => {
        if (eventName === 'tool_call') handlers.push(handler)
        return () => {}
      }
    }
    createIsolationExtensionFactory(fixture.vault)(fakePi as any)
    expect(handlers).toHaveLength(1)

    const blocked = await handlers[0](
      { toolName: 'third_party_reader', input: { filePath: 'private/secret.md' } },
      {}
    )
    expect(blocked?.block).toBe(true)
    expect(blocked?.reason).toMatch(/ENOENT/)

    const allowed = await handlers[0](
      { toolName: 'third_party_reader', input: { filePath: 'public/allowed.md' } },
      {}
    )
    expect(allowed).toBeUndefined()
  })
})
