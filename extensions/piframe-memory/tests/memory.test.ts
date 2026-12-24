import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import piframeMemoryExtension, {
  buildMemorySystemPromptSection,
  createPiframeMemoryExtension,
  deleteMemory,
  editMemory,
  getMemoryCommandCompletions,
  getMemoryStats,
  listMemories,
  MAX_INDEX_ENTRIES,
  MEMORY_DELETE_TOOL_NAME,
  MEMORY_EDIT_TOOL_NAME,
  MEMORY_LIST_TOOL_NAME,
  MEMORY_PROMPT_SECTION_NAME,
  MEMORY_READ_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  MEMORY_WRITE_TOOL_NAME,
  parseMemoryDocument,
  readMemory,
  resolveMemoryLocation,
  searchMemories,
  serializeMemoryDocument,
  writeMemory,
  type PiBeforeAgentStartEvent,
  type PiExtensionAPI,
  type PiExtensionContext,
  type PiSourceInfo,
  type PiToolDefinition
} from '../index'

interface MockPiHarness {
  pi: PiExtensionAPI
  tools: Map<string, PiToolDefinition<any, any>>
  commands: Map<
    string,
    {
      description?: string
      getArgumentCompletions?: (prefix: string) => any
      handler: (args: string, ctx: PiExtensionContext) => Promise<void> | void
    }
  >
  handlers: Map<string, Array<(event: any, ctx: PiExtensionContext) => Promise<any> | any>>
}

function createMockPi(sourceInfo?: PiSourceInfo): MockPiHarness {
  const tools = new Map<string, PiToolDefinition<any, any>>()
  const commands = new Map<
    string,
    {
      description?: string
      getArgumentCompletions?: (prefix: string) => any
      handler: (args: string, ctx: PiExtensionContext) => Promise<void> | void
    }
  >()
  const handlers = new Map<
    string,
    Array<(event: any, ctx: PiExtensionContext) => Promise<any> | any>
  >()

  const pi: PiExtensionAPI = {
    registerTool: (tool) => {
      tools.set(tool.name, tool)
    },
    registerCommand: (name, opts) => {
      commands.set(name, opts)
    },
    on: (event, handler) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {
        const cur = handlers.get(event)
        if (!cur) return
        const idx = cur.indexOf(handler)
        if (idx >= 0) cur.splice(idx, 1)
      }
    },
    getAllTools: () =>
      [...tools.values()].map((t) => ({
        name: t.name,
        ...(sourceInfo ? { sourceInfo } : {})
      }))
  }

  return { pi, tools, commands, handlers }
}

describe('piframe-memory extension', () => {
  let tmpDir: string
  let agentDir: string
  let vaultDir: string
  let memoryRoot: string

  beforeEach(() => {
    tmpDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-memory-')))
    agentDir = path.join(tmpDir, 'agent')
    vaultDir = path.join(tmpDir, 'vault')
    memoryRoot = path.join(tmpDir, 'store')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(vaultDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  describe('frontmatter serialization & hand-edit resilience', () => {
    it('round-trips frontmatter with special YAML characters, quotes, and tags', () => {
      const meta = {
        title: 'API: Auth #1 — "Strict" Rules',
        category: 'knowledge' as const,
        summary: 'Notes: keep tokens out of git; check [config] & true/false flags',
        tags: ['auth:v2', 'true', 'node-js', 'node-js'],
        status: 'active' as const,
        created: '2026-12-20T10:00:00.000Z',
        updated: '2026-12-23T05:00:00.000Z'
      }
      const body = '## Notes\n- Use OAuth device flow.\n- Never store raw keys.'
      const serialized = serializeMemoryDocument(meta, body)
      const parsed = parseMemoryDocument(serialized, {
        category: 'knowledge',
        slug: 'api-auth',
        createdIso: '2026-01-01T00:00:00.000Z',
        updatedIso: '2026-01-01T00:00:00.000Z'
      })

      expect(parsed.metadata).toEqual({
        ...meta,
        tags: ['auth:v2', 'true', 'node-js']
      })
      expect(parsed.content).toBe(body)
    })

    it('gracefully parses hand-edited Markdown files without frontmatter', () => {
      const raw = '# Weekend Woodworking\n\n- Building a walnut desk with dovetail joints.\n- Prefers hand tools.\n'
      const parsed = parseMemoryDocument(raw, {
        category: 'user',
        slug: 'woodworking',
        createdIso: '2026-12-01T00:00:00.000Z',
        updatedIso: '2026-12-02T00:00:00.000Z'
      })

      expect(parsed.metadata.title).toBe('Weekend Woodworking')
      expect(parsed.metadata.summary).toBe('Building a walnut desk with dovetail joints.')
      expect(parsed.metadata.category).toBe('user')
      expect(parsed.metadata.status).toBe('active')
      expect(parsed.metadata.tags).toEqual([])
      expect(parsed.metadata.created).toBe('2026-12-01T00:00:00.000Z')
      expect(parsed.metadata.updated).toBe('2026-12-02T00:00:00.000Z')
      expect(parsed.content).toContain('walnut desk')
    })

    it('supports inline YAML tag lists written by hand', () => {
      const raw = [
        '---',
        'title: Custom Hand Edit',
        'summary: Inline tags test',
        'tags: [TypeScript, "pi-sdk", Electron]',
        'status: archived',
        '---',
        '',
        'Body text.'
      ].join('\n')
      const parsed = parseMemoryDocument(raw, {
        category: 'projects',
        slug: 'hand-edit',
        createdIso: '2026-12-01T00:00:00.000Z',
        updatedIso: '2026-12-02T00:00:00.000Z'
      })
      expect(parsed.metadata.tags).toEqual(['typescript', 'pi-sdk', 'electron'])
      expect(parsed.metadata.status).toBe('archived')
      expect(parsed.content).toBe('Body text.')
    })
  })

  describe('strict install-scope resolution', () => {
    it('resolves project scope to <cwd>/.pi/piframe-extension-data/piframe-memory', () => {
      const harness = createMockPi({
        scope: 'project',
        origin: 'package',
        path: '/some/pkg/index.ts'
      })
      piframeMemoryExtension(harness.pi)

      const loc = resolveMemoryLocation(harness.pi, { cwd: vaultDir })
      expect(loc).toEqual({
        scope: 'project',
        rootDir: path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-memory'),
        reason: 'tool-source-info'
      })
    })

    it('resolves global user package scope honoring PI_CODING_AGENT_DIR', () => {
      const harness = createMockPi({
        scope: 'user',
        origin: 'package',
        path: '/some/pkg/index.ts'
      })
      piframeMemoryExtension(harness.pi)

      const loc = resolveMemoryLocation(
        harness.pi,
        { cwd: vaultDir },
        { env: { PI_CODING_AGENT_DIR: agentDir } }
      )
      expect(loc).toEqual({
        scope: 'user',
        rootDir: path.join(agentDir, 'piframe-extension-data', 'piframe-memory'),
        reason: 'tool-source-info'
      })
    })

    it('resolves global top-level user scope using sourceInfo.baseDir', () => {
      const customAgent = path.join(tmpDir, 'custom-agent')
      const harness = createMockPi({
        scope: 'user',
        origin: 'top-level',
        baseDir: customAgent,
        path: path.join(customAgent, 'extensions', 'piframe-memory', 'index.ts')
      })
      piframeMemoryExtension(harness.pi)

      const loc = resolveMemoryLocation(harness.pi, { cwd: vaultDir })
      expect(loc).toEqual({
        scope: 'user',
        rootDir: path.join(customAgent, 'piframe-extension-data', 'piframe-memory'),
        reason: 'tool-source-info'
      })
    })

    it('resolves temporary scope based on module path inside .pi/extensions vs global fallback', () => {
      const projectExtFile = path.join(vaultDir, '.pi', 'extensions', 'piframe-memory', 'index.ts')
      const harness = createMockPi({
        scope: 'temporary',
        origin: 'top-level',
        path: projectExtFile
      })
      piframeMemoryExtension(harness.pi)

      const projectLoc = resolveMemoryLocation(harness.pi, { cwd: vaultDir })
      expect(projectLoc).toEqual({
        scope: 'project',
        rootDir: path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-memory'),
        reason: 'module-path'
      })

      const externalHarness = createMockPi({
        scope: 'temporary',
        origin: 'top-level',
        path: '/opt/dev/piframe-memory/index.ts'
      })
      piframeMemoryExtension(externalHarness.pi)

      const fallbackLoc = resolveMemoryLocation(
        externalHarness.pi,
        { cwd: vaultDir },
        { agentDirOverride: agentDir }
      )
      expect(fallbackLoc).toEqual({
        scope: 'user',
        rootDir: path.join(agentDir, 'piframe-extension-data', 'piframe-memory'),
        reason: 'default'
      })
    })
  })

  describe('filesystem store CRUD, search, and safety', () => {
    it('does not create storage directory on read/list/stats before first write', () => {
      expect(existsSync(memoryRoot)).toBe(false)
      expect(listMemories(memoryRoot)).toEqual([])
      expect(readMemory(memoryRoot, 'user/profile')).toBeNull()
      expect(getMemoryStats(memoryRoot).total).toBe(0)
      expect(existsSync(memoryRoot)).toBe(false)
    })

    it('supports create, read, replace, append, targeted edit, metadata update, and delete', () => {
      const t1 = new Date('2026-12-20T10:00:00.000Z')
      const t2 = new Date('2026-12-21T12:00:00.000Z')
      const t3 = new Date('2026-12-22T14:00:00.000Z')

      // Create
      const created = writeMemory(memoryRoot, {
        category: 'user',
        slug: 'profile',
        title: 'User Profile',
        summary: 'Background and preferences',
        tags: ['Profile', 'Prefs'],
        content: '## Style\n- Concise responses.',
        now: () => t1
      })
      expect(created.action).toBe('created')
      expect(created.entry.id).toBe('user/profile')
      expect(created.entry.metadata.created).toBe(t1.toISOString())
      expect(created.entry.metadata.updated).toBe(t1.toISOString())
      expect(existsSync(path.join(memoryRoot, 'user', 'profile.md'))).toBe(true)

      // Append preserves created, title, summary, tags
      const appended = writeMemory(memoryRoot, {
        category: 'user',
        slug: 'profile',
        mode: 'append',
        content: '## Tools\n- Uses Vitest and TypeScript.',
        now: () => t2
      })
      expect(appended.action).toBe('appended')
      expect(appended.entry.metadata.created).toBe(t1.toISOString())
      expect(appended.entry.metadata.updated).toBe(t2.toISOString())
      expect(appended.entry.metadata.title).toBe('User Profile')
      expect(appended.entry.metadata.tags).toEqual(['profile', 'prefs'])
      expect(appended.entry.content).toBe(
        '## Style\n- Concise responses.\n\n## Tools\n- Uses Vitest and TypeScript.'
      )

      // Targeted edit + metadata update
      const edited = editMemory(memoryRoot, {
        id: 'user/profile',
        oldText: '- Concise responses.',
        newText: '- Concise, direct technical responses.',
        summary: 'Core background, communication style, and tooling.',
        now: () => t3
      })
      expect(edited.metadata.created).toBe(t1.toISOString())
      expect(edited.metadata.updated).toBe(t3.toISOString())
      expect(edited.metadata.summary).toBe('Core background, communication style, and tooling.')
      expect(edited.content).toContain('- Concise, direct technical responses.')

      // Verify plaintext file on disk is readable Markdown with frontmatter
      const rawDisk = readFileSync(path.join(memoryRoot, 'user', 'profile.md'), 'utf-8')
      expect(rawDisk.startsWith('---\n')).toBe(true)
      expect(rawDisk).toContain('title: User Profile')
      expect(rawDisk).toContain('- Concise, direct technical responses.')

      // Read back
      const loaded = readMemory(memoryRoot, 'user/profile')
      expect(loaded?.content).toBe(edited.content)
      expect(loaded?.metadata).toEqual(edited.metadata)

      // Delete
      const del1 = deleteMemory(memoryRoot, 'user/profile')
      expect(del1.deleted).toBe(true)
      expect(readMemory(memoryRoot, 'user/profile')).toBeNull()

      const del2 = deleteMemory(memoryRoot, 'user/profile')
      expect(del2.deleted).toBe(false)
    })

    it('rejects ambiguous or missing oldText in editMemory', () => {
      writeMemory(memoryRoot, {
        category: 'knowledge',
        slug: 'notes',
        title: 'Notes',
        summary: 'Duplicate bullet test',
        content: '- item\n- item'
      })

      expect(() =>
        editMemory(memoryRoot, { id: 'knowledge/notes', oldText: 'missing', newText: 'x' })
      ).toThrow(/Could not find/)

      expect(() =>
        editMemory(memoryRoot, { id: 'knowledge/notes', oldText: '- item', newText: '- done' })
      ).toThrow(/multiple occurrences/)
    })

    it('ranks search matches across title, tags, summary, and body and respects archive filter', () => {
      writeMemory(memoryRoot, {
        category: 'projects',
        slug: 'piframe',
        title: 'Piframe Workspace',
        summary: 'Electron desktop app built on Pi SDK',
        tags: ['electron', 'pi'],
        content: 'Uses custom protocol piframe-ext:// and Vitest.'
      })
      writeMemory(memoryRoot, {
        category: 'knowledge',
        slug: 'electron-ipc',
        title: 'Electron IPC Patterns',
        summary: 'Preload bridge conventions',
        tags: ['electron'],
        content: 'Keep preload thin and validate all IPC payloads.'
      })
      writeMemory(memoryRoot, {
        category: 'events',
        slug: '2025-old-migration',
        title: 'Old Electron Migration',
        summary: 'Archived migration log',
        tags: ['electron'],
        status: 'archived',
        content: 'Migrated from Webpack to Vite.'
      })

      const activeOnly = searchMemories(memoryRoot, { query: 'electron ipc' })
      expect(activeOnly.map((m) => m.entry.id)).toEqual([
        'knowledge/electron-ipc',
        'projects/piframe'
      ])
      expect(activeOnly[0]?.excerpts.length).toBeGreaterThan(0)

      const excludedArchive = searchMemories(memoryRoot, { query: 'webpack' })
      expect(excludedArchive).toEqual([])

      const withArchive = searchMemories(memoryRoot, {
        query: 'webpack',
        includeArchived: true
      })
      expect(withArchive.map((m) => m.entry.id)).toEqual(['events/2025-old-migration'])
    })

    it('rejects invalid categories, invalid slugs, path traversal, and escaping symlinks', () => {
      expect(() =>
        writeMemory(memoryRoot, {
          category: '../escape',
          slug: 'bad',
          title: 'Bad',
          summary: 'Bad',
          content: 'x'
        })
      ).toThrow(/Invalid category/)

      expect(() =>
        writeMemory(memoryRoot, {
          category: 'user',
          slug: '../secret',
          title: 'Bad',
          summary: 'Bad',
          content: 'x'
        })
      ).toThrow(/Invalid slug/)

      expect(() => readMemory(memoryRoot, 'user/../../etc/passwd')).toThrow(/Invalid memory id/)

      // Symlink pointing outside memoryRoot must be ignored on list and rejected on read
      const outsideFile = path.join(tmpDir, 'outside.md')
      writeFileSync(outsideFile, '# Secret Outside File\n', 'utf-8')
      mkdirSync(path.join(memoryRoot, 'user'), { recursive: true })
      symlinkSync(outsideFile, path.join(memoryRoot, 'user', 'sneaky.md'))

      expect(listMemories(memoryRoot)).toEqual([])
      expect(() => readMemory(memoryRoot, 'user/sneaky')).toThrow(/symlink outside memory root/)
    })
  })

  describe('extension hooks, tools, system prompt section, and /memory command', () => {
    it('registers all 6 tools, before_agent_start hook, and /memory command', async () => {
      const harness = createMockPi({
        scope: 'project',
        origin: 'package',
        path: '/pkg/index.ts'
      })
      const fixedNow = () => new Date('2026-12-23T05:00:00.000Z')
      createPiframeMemoryExtension({ now: fixedNow })(harness.pi)

      expect([...harness.tools.keys()]).toEqual([
        MEMORY_LIST_TOOL_NAME,
        MEMORY_READ_TOOL_NAME,
        MEMORY_SEARCH_TOOL_NAME,
        MEMORY_WRITE_TOOL_NAME,
        MEMORY_EDIT_TOOL_NAME,
        MEMORY_DELETE_TOOL_NAME
      ])

      // Verify annotations & execution modes
      for (const readName of [
        MEMORY_LIST_TOOL_NAME,
        MEMORY_READ_TOOL_NAME,
        MEMORY_SEARCH_TOOL_NAME
      ]) {
        const tool = harness.tools.get(readName)!
        expect(tool.annotations?.readOnlyHint).toBe(true)
        expect(tool.executionMode).toBe('parallel')
      }
      expect(harness.tools.get(MEMORY_DELETE_TOOL_NAME)!.annotations?.destructiveHint).toBe(true)
      expect(harness.tools.get(MEMORY_WRITE_TOOL_NAME)!.executionMode).toBe('sequential')
      expect(harness.tools.get(MEMORY_EDIT_TOOL_NAME)!.executionMode).toBe('sequential')

      expect(harness.commands.has('memory')).toBe(true)
      expect(harness.handlers.get('before_agent_start')).toHaveLength(1)

      const ctx: PiExtensionContext = { cwd: vaultDir }

      // Empty prompt section before any writes
      const beforeStart = harness.handlers.get('before_agent_start')![0]!
      const ev1: PiBeforeAgentStartEvent = {
        type: 'before_agent_start',
        systemPromptOptions: { sections: {} }
      }
      await beforeStart(ev1, ctx)
      const emptySection = ev1.systemPromptOptions?.sections?.[MEMORY_PROMPT_SECTION_NAME] ?? ''
      expect(emptySection).toContain('scope: project/vault')
      expect(emptySection).toContain('0 active entries')
      expect(existsSync(path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-memory'))).toBe(false)

      // Write via tool
      const writeRes = await harness.tools.get(MEMORY_WRITE_TOOL_NAME)!.execute(
        'c1',
        {
          category: 'projects',
          slug: 'piframe-memory',
          title: 'piframe-memory Extension',
          summary: 'Plaintext structured memory extension for Pi and piframe.',
          tags: ['pi', 'memory'],
          content: '## Architecture\nStores Markdown files with frontmatter.'
        },
        undefined,
        undefined,
        ctx
      )
      expect(writeRes.isError).toBeUndefined()
      expect(writeRes.content[0]?.text).toContain('Created memory entry projects/piframe-memory')

      // Read via tool
      const readRes = await harness.tools.get(MEMORY_READ_TOOL_NAME)!.execute(
        'c2',
        { id: 'projects/piframe-memory' },
        undefined,
        undefined,
        ctx
      )
      expect(readRes.isError).toBeUndefined()
      expect(readRes.content[0]?.text).toContain('Stores Markdown files with frontmatter.')

      // Prompt section now includes the entry deterministically
      const ev2: PiBeforeAgentStartEvent = {
        type: 'before_agent_start',
        systemPromptOptions: { sections: {} }
      }
      const ev3: PiBeforeAgentStartEvent = {
        type: 'before_agent_start',
        systemPromptOptions: { sections: {} }
      }
      await beforeStart(ev2, ctx)
      await beforeStart(ev3, ctx)
      const popSection = ev2.systemPromptOptions?.sections?.[MEMORY_PROMPT_SECTION_NAME] ?? ''
      expect(popSection).toBe(ev3.systemPromptOptions?.sections?.[MEMORY_PROMPT_SECTION_NAME])
      expect(popSection).toContain('[projects]')
      expect(popSection).toContain(
        '- projects/piframe-memory — piframe-memory Extension (updated 2026-12-23) [pi, memory]: Plaintext structured memory extension for Pi and piframe.'
      )

      // Archive via memory_edit -> omitted from active index, reported in archived count
      const editRes = await harness.tools.get(MEMORY_EDIT_TOOL_NAME)!.execute(
        'c3',
        { id: 'projects/piframe-memory', status: 'archived' },
        undefined,
        undefined,
        ctx
      )
      expect(editRes.isError).toBeUndefined()

      const ev4: PiBeforeAgentStartEvent = {
        type: 'before_agent_start',
        systemPromptOptions: { sections: {} }
      }
      await beforeStart(ev4, ctx)
      const archivedSection = ev4.systemPromptOptions?.sections?.[MEMORY_PROMPT_SECTION_NAME] ?? ''
      expect(archivedSection).toContain('0 active entries')
      expect(archivedSection).toContain('1 archived/superseded entry')

      // `/memory` slash command variants
      const notices: string[] = []
      const cmdCtx: PiExtensionContext = {
        cwd: vaultDir,
        ui: { notify: (msg) => notices.push(msg) }
      }
      const cmd = harness.commands.get('memory')!
      await cmd.handler('status', cmdCtx)
      await cmd.handler('list projects', cmdCtx)
      await cmd.handler('path', cmdCtx)
      expect(notices[0]).toContain('piframe-memory (project/vault): 0 active')
      expect(notices[0]).toContain('archived/superseded=1')
      expect(notices[1]).toContain('projects/piframe-memory [archived]')
      expect(notices[2]).toContain(
        path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-memory')
      )

      // Completions
      expect(getMemoryCommandCompletions('p')?.map((i) => i.value)).toEqual(['path'])
      expect(getMemoryCommandCompletions('list p')?.map((i) => i.value)).toEqual(['list projects'])
    })

    it('caps inline prompt index at MAX_INDEX_ENTRIES with a clear overflow notice', () => {
      const entries = Array.from({ length: MAX_INDEX_ENTRIES + 5 }, (_, idx) => ({
        id: `knowledge/item-${String(idx).padStart(3, '0')}`,
        slug: `item-${String(idx).padStart(3, '0')}`,
        filePath: `/tmp/item-${idx}.md`,
        sizeBytes: 100,
        lineCount: 3,
        metadata: {
          title: `Item ${idx}`,
          category: 'knowledge' as const,
          summary: `Summary ${idx}`,
          tags: [],
          status: 'active' as const,
          created: '2026-12-23T00:00:00.000Z',
          updated: '2026-12-23T00:00:00.000Z'
        }
      }))

      const section = buildMemorySystemPromptSection(
        { scope: 'user', rootDir: '/tmp/mem', reason: 'tool-source-info' },
        entries
      )
      expect(section).toContain(`${MAX_INDEX_ENTRIES + 5} active entries`)
      expect(section).toContain('... and 5 more active entries not shown above.')
    })
  })
})
