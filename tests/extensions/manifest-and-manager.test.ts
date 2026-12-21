import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPiframeExtHandler,
  inspectExtensionDirectory,
  parseExtensionUrl,
  PiframeExtensionManager
} from '../../src/main/extensions'

function createFixtureExtension(
  parentDir: string,
  name: string,
  options: { withBackend?: boolean; badEntry?: boolean } = {}
): string {
  const dir = path.join(parentDir, name)
  mkdirSync(path.join(dir, 'piframe'), { recursive: true })

  writeFileSync(
    path.join(dir, 'index.js'),
    'export default function (pi) { /* valid vanilla pi extension */ }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'editor.mjs'),
    'export default function mount(el) { el.textContent = "editor" }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'workspace.mjs'),
    'export default function mount(el) { el.textContent = "workspace" }\n',
    'utf8'
  )
  writeFileSync(
    path.join(dir, 'piframe', 'block.mjs'),
    'export default function mount(el) { el.textContent = "block" }\n',
    'utf8'
  )
  writeFileSync(path.join(dir, 'piframe', 'icon.svg'), '<svg></svg>', 'utf8')

  if (options.withBackend) {
    writeFileSync(
      path.join(dir, 'piframe', 'main.mjs'),
      `export default function activate(ctx) {
        ctx.registerRpc('ping', (params) => ({ pong: true, vault: ctx.vaultPath, echo: params }))
      }\n`,
      'utf8'
    )
  }

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '1.2.3',
      pi: { extensions: ['./index.js'] },
      piframe: {
        apiVersion: 1,
        ...(options.withBackend ? { main: './piframe/main.mjs' } : {}),
        fileHandlers: [
          {
            id: 'slides',
            label: 'Slides',
            extensions: ['.pptx', 'ppt'],
            entry: options.badEntry ? '../../escape.mjs' : './piframe/editor.mjs'
          }
        ],
        workspaces: [
          {
            id: 'courses',
            label: 'Courses',
            icon: './piframe/icon.svg',
            entry: './piframe/workspace.mjs',
            order: 10
          }
        ],
        chatBlocks: [
          {
            id: 'ask-card',
            toolNames: ['ask_questions'],
            requestTypes: ['ask_questions.prompt'],
            customTypes: ['quiz_card'],
            entry: './piframe/block.mjs'
          }
        ]
      }
    }),
    'utf8'
  )
  return dir
}

describe('extensions: manifest, PiframeExtensionManager & piframe-ext:// protocol', () => {
  let tempDir: string
  let agentDir: string
  let vaultDir: string

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-ext-')))
    agentDir = path.join(tempDir, 'pi-agent')
    vaultDir = path.join(tempDir, 'vault')
    mkdirSync(path.join(agentDir, 'extensions'), { recursive: true })
    mkdirSync(path.join(vaultDir, '.pi', 'extensions'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('rejects manifest paths that attempt directory traversal outside extension root', () => {
    const dir = createFixtureExtension(path.join(agentDir, 'extensions'), 'bad-ext', {
      badEntry: true
    })
    const meta = inspectExtensionDirectory(dir)
    expect(meta.piframe).toBeNull()
    expect(meta.error).toMatch(/escapes extension root/i)
  })

  it('discovers global and trusted vault-local extensions, loads piframe.main backend, and serves ESM via piframe-ext://', async () => {
    createFixtureExtension(path.join(agentDir, 'extensions'), 'global-slides', {
      withBackend: true
    })
    createFixtureExtension(path.join(vaultDir, '.pi', 'extensions'), 'vault-course')

    const manager = new PiframeExtensionManager()
    try {
      // Untrusted vault: only global extension loads
      const untrustedList = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: false
      })
      expect(untrustedList.map((e) => e.id)).toEqual(['global-slides'])

      // Trusted vault: both load
      const trustedList = await manager.reload({
        agentDir,
        vaultPath: vaultDir,
        projectTrusted: true
      })
      expect(trustedList.map((e) => e.id)).toEqual(['global-slides', 'vault-course'])

      const slidesExt = trustedList.find((e) => e.id === 'global-slides')!
      expect(slidesExt.hasPiExtension).toBe(true)
      expect(slidesExt.hasPiframeManifest).toBe(true)
      expect(slidesExt.hasBackend).toBe(true)
      expect(slidesExt.fileHandlers[0]?.extensions).toEqual(['.pptx', '.ppt'])
      expect(slidesExt.workspaces[0]?.label).toBe('Courses')
      expect(slidesExt.chatBlocks[0]?.toolNames).toEqual(['ask_questions'])

      // Call backend RPC registered by piframe.main
      const pong = await manager.callBackend('global-slides', 'ping', { ok: 1 })
      expect(pong).toEqual({ pong: true, vault: vaultDir, echo: { ok: 1 } })

      // Verify piframe-ext:// protocol serves valid ESM with text/javascript and blocks traversal
      const handler = createPiframeExtHandler((id) => manager.getExtensionRootDir(id))
      const okRes = await handler(new Request(slidesExt.fileHandlers[0]!.entryUrl))
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get('content-type')).toContain('text/javascript')
      expect(await okRes.text()).toContain('export default function mount')

      expect(parseExtensionUrl('piframe-ext://global-slides/%2e%2e/secret.js')).toBeNull()

      const outsideFile = path.join(tempDir, 'secret.js')
      writeFileSync(outsideFile, 'SECRET', 'utf8')
      symlinkSync(outsideFile, path.join(slidesExt.rootDir, 'escape-link.js'))
      const escapeRes = await handler(
        new Request('piframe-ext://global-slides/escape-link.js')
      )
      expect(escapeRes.status).toBe(403)
    } finally {
      await manager.dispose()
    }
  })
})
