import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ProjectTrustStore, SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectDeclaredPiframeEntries,
  DEV_ENV_IN_PROGRESS_FILE,
  DEV_ENV_READY_FILE,
  DEV_PROJECT_NAME,
  DEV_PROJECT_TIMESTAMP,
  discoverRepoExtensions,
  ensureDevEnvironment,
  ensureRepoExtensionsBuilt,
  getMissingPiframeEntries,
  resolveDevRoot
} from '../../scripts/dev-env.mjs'

const tempDirs: string[] = []
function makeTempDir(prefix = 'piframe-devenv-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function createMiniRepo(options?: { failSeed?: boolean }): string {
  const repo = makeTempDir('piframe-mini-repo-')
  mkdirSync(path.join(repo, 'extensions'), { recursive: true })

  // 1. Static-fixture extension
  const staticExt = path.join(repo, 'extensions', 'ext-alpha')
  mkdirSync(path.join(staticExt, 'dev-fixtures', 'project', 'notes'), { recursive: true })
  mkdirSync(path.join(staticExt, 'dev-fixtures', 'pi-agent', 'piframe-extension-data', 'ext-alpha'), {
    recursive: true
  })
  mkdirSync(
    path.join(staticExt, 'dev-fixtures', 'piframe-home', 'extension-data', 'ext-alpha'),
    { recursive: true }
  )
  writeFileSync(
    path.join(staticExt, 'package.json'),
    JSON.stringify({ name: 'ext-alpha', version: '0.1.0', pi: { extensions: ['./index.ts'] } }),
    'utf8'
  )
  writeFileSync(path.join(staticExt, 'dev-fixtures', 'project', 'notes', 'hello.md'), '# Hello\n', 'utf8')
  writeFileSync(path.join(staticExt, 'dev-fixtures', 'project', '.DS_Store'), 'junk', 'utf8')
  writeFileSync(
    path.join(staticExt, 'dev-fixtures', 'pi-agent', 'piframe-extension-data', 'ext-alpha', 'mem.md'),
    'memory\n',
    'utf8'
  )
  writeFileSync(
    path.join(staticExt, 'dev-fixtures', 'piframe-home', 'extension-data', 'ext-alpha', 'state.json'),
    '{"ok":true}\n',
    'utf8'
  )

  // 2. Dynamic seed.mjs extension (reads static file written in pass 1 to verify pass order)
  const seedExt = path.join(repo, 'extensions', 'ext-beta')
  mkdirSync(path.join(seedExt, 'dev-fixtures'), { recursive: true })
  writeFileSync(
    path.join(seedExt, 'package.json'),
    JSON.stringify({ name: 'ext-beta', version: '0.1.0', pi: { extensions: ['./index.ts'] } }),
    'utf8'
  )
  const seedBody = options?.failSeed
    ? `export async function seed() { throw new Error('boom from seed') }\n`
    : `import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export async function seed(ctx) {
  const sawStatic = existsSync(path.join(ctx.projectDir, 'notes', 'hello.md'))
  mkdirSync(path.join(ctx.projectDir, 'generated'), { recursive: true })
  writeFileSync(
    path.join(ctx.projectDir, 'generated', 'seed-info.json'),
    JSON.stringify({
      sawStatic,
      extensionDir: ctx.extensionDir,
      hasPiAgent: Boolean(ctx.piAgentDir),
      hasPiframeHome: Boolean(ctx.piframeHomeDir),
      hasUserData: Boolean(ctx.userDataDir),
      hasDevRoot: Boolean(ctx.devRoot),
      hasRepoRoot: Boolean(ctx.repoRoot)
    }),
    'utf8'
  )
}
`
  writeFileSync(path.join(seedExt, 'dev-fixtures', 'seed.mjs'), seedBody, 'utf8')

  // 3. Fixture-less extension
  const plainExt = path.join(repo, 'extensions', 'ext-gamma')
  mkdirSync(plainExt, { recursive: true })
  writeFileSync(
    path.join(plainExt, 'package.json'),
    JSON.stringify({ name: 'ext-gamma', version: '0.1.0', pi: { extensions: ['./index.ts'] } }),
    'utf8'
  )

  return repo
}

describe('resolveDevRoot', () => {
  it('computes a deterministic per-checkout canonical temp directory by default', () => {
    const repoA = makeTempDir('piframe-repo-a-')
    const repoB = makeTempDir('piframe-repo-b-')
    const rootA1 = resolveDevRoot(repoA, {})
    const rootA2 = resolveDevRoot(repoA, {})
    const rootB = resolveDevRoot(repoB, {})

    expect(rootA1).toBe(rootA2)
    expect(rootA1).not.toBe(rootB)
    expect(path.dirname(rootA1)).toBe(realpathSync(tmpdir()))
    expect(path.basename(rootA1)).toMatch(/^piframe-dev-[0-9a-f]{8}$/)
  })

  it('honors PIFRAME_DEV_DIR and canonicalizes symlinked parent paths', () => {
    const base = makeTempDir('piframe-sym-base-')
    const realParent = path.join(base, 'real')
    const linkParent = path.join(base, 'link')
    mkdirSync(realParent, { recursive: true })
    symlinkSync(realParent, linkParent)

    const resolved = resolveDevRoot(base, {
      PIFRAME_DEV_DIR: path.join(linkParent, 'my-dev-env')
    })
    expect(resolved).toBe(path.join(realpathSync(realParent), 'my-dev-env'))
  })
})

describe('ensureDevEnvironment', () => {
  it('scaffolds isolated piframe-home, pi-agent, user-data, project, fixtures, and Pi sessions', async () => {
    const repo = createMiniRepo()
    const base = makeTempDir('piframe-env-holder-')
    const realBase = path.join(base, 'real')
    const linkBase = path.join(base, 'link')
    mkdirSync(realBase, { recursive: true })
    symlinkSync(realBase, linkBase)
    const devTarget = path.join(linkBase, 'dev-root')
    const foreignSessionDir = makeTempDir('piframe-foreign-sessions-')

    const prevSessionEnv = process.env.PI_CODING_AGENT_SESSION_DIR
    process.env.PI_CODING_AGENT_SESSION_DIR = foreignSessionDir
    let result
    try {
      result = await ensureDevEnvironment({
        repoRoot: repo,
        env: { PIFRAME_DEV_DIR: devTarget }
      })
    } finally {
      if (prevSessionEnv === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR
      else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionEnv
    }

    expect(result.created).toBe(true)
    expect(result.devRoot).toBe(path.join(realpathSync(realBase), 'dev-root'))
    expect(result.projectDir).toBe(path.join(result.devRoot, 'project'))
    expect(existsSync(path.join(result.devRoot, DEV_ENV_READY_FILE))).toBe(true)
    expect(existsSync(path.join(result.devRoot, DEV_ENV_IN_PROGRESS_FILE))).toBe(false)

    // 1 recent project with canonical path
    const recent = JSON.parse(
      readFileSync(path.join(result.piframeHomeDir, 'recent-projects.json'), 'utf8')
    )
    expect(recent).toEqual([
      {
        path: result.projectDir,
        name: DEV_PROJECT_NAME,
        lastOpenedAt: DEV_PROJECT_TIMESTAMP
      }
    ])

    // All 3 extensions registered in sorted order
    const piSettings = JSON.parse(
      readFileSync(path.join(result.piAgentDir, 'settings.json'), 'utf8')
    )
    expect(piSettings.packages).toEqual([
      path.join(realpathSync(repo), 'extensions', 'ext-alpha'),
      path.join(realpathSync(repo), 'extensions', 'ext-beta'),
      path.join(realpathSync(repo), 'extensions', 'ext-gamma')
    ])

    // Blank auth & models
    expect(existsSync(path.join(result.piAgentDir, 'auth.json'))).toBe(false)
    expect(existsSync(path.join(result.piAgentDir, 'models.json'))).toBe(false)

    // Pre-trusted project
    expect(new ProjectTrustStore(result.piAgentDir).get(result.projectDir)).toBe(true)

    // Static copies (.DS_Store skipped) + pi-agent + piframe-home
    expect(readFileSync(path.join(result.projectDir, 'notes', 'hello.md'), 'utf8')).toBe('# Hello\n')
    expect(existsSync(path.join(result.projectDir, '.DS_Store'))).toBe(false)
    expect(
      readFileSync(
        path.join(result.piAgentDir, 'piframe-extension-data', 'ext-alpha', 'mem.md'),
        'utf8'
      )
    ).toBe('memory\n')
    expect(
      readFileSync(
        path.join(result.piframeHomeDir, 'extension-data', 'ext-alpha', 'state.json'),
        'utf8'
      )
    ).toBe('{"ok":true}\n')

    // Dynamic seed.mjs ran after static copy
    const seedInfo = JSON.parse(
      readFileSync(path.join(result.projectDir, 'generated', 'seed-info.json'), 'utf8')
    )
    expect(seedInfo.sawStatic).toBe(true)
    expect(seedInfo.hasPiAgent).toBe(true)
    expect(seedInfo.hasPiframeHome).toBe(true)
    expect(seedInfo.hasUserData).toBe(true)

    // Seeded Pi JSONL sessions landed inside devRoot/pi-agent/sessions and NEVER in foreignSessionDir
    expect(readdirSync(foreignSessionDir)).toEqual([])
    expect(result.seededSessions.length).toBeGreaterThanOrEqual(1)
    for (const sessionFile of result.seededSessions) {
      expect(sessionFile.startsWith(path.join(result.piAgentDir, 'sessions'))).toBe(true)
      const opened = SessionManager.open(sessionFile)
      expect(opened.getHeader()?.cwd).toBe(result.projectDir)
      expect(opened.getEntries().length).toBeGreaterThanOrEqual(2)
    }

    // Ready sentinel records canonical repoRoot
    const ready = JSON.parse(
      readFileSync(path.join(result.devRoot, DEV_ENV_READY_FILE), 'utf8')
    )
    expect(ready.version).toBe(1)
    expect(ready.repoRoot).toBe(realpathSync(repo))
  })

  it('persists user modifications across subsequent runs and resets cleanly when requested', async () => {
    const repo = createMiniRepo()
    const devTarget = path.join(makeTempDir('piframe-persist-'), 'env')

    const first = await ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })
    expect(first.created).toBe(true)

    // Simulate user edits
    writeFileSync(path.join(first.projectDir, 'notes', 'hello.md'), '# Edited by user\n', 'utf8')
    writeFileSync(path.join(first.projectDir, 'user-added.md'), 'keep me\n', 'utf8')
    writeFileSync(path.join(first.piAgentDir, 'auth.json'), '{"openai":{"type":"api_key","key":"sk-test"}}', 'utf8')

    // Second run must not touch anything
    const second = await ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })
    expect(second.created).toBe(false)
    expect(readFileSync(path.join(second.projectDir, 'notes', 'hello.md'), 'utf8')).toBe('# Edited by user\n')
    expect(readFileSync(path.join(second.projectDir, 'user-added.md'), 'utf8')).toBe('keep me\n')
    expect(existsSync(path.join(second.piAgentDir, 'auth.json'))).toBe(true)

    // Reset wipes and re-scaffolds
    const third = await ensureDevEnvironment({
      repoRoot: repo,
      env: { PIFRAME_DEV_DIR: devTarget },
      reset: true
    })
    expect(third.created).toBe(true)
    expect(readFileSync(path.join(third.projectDir, 'notes', 'hello.md'), 'utf8')).toBe('# Hello\n')
    expect(existsSync(path.join(third.projectDir, 'user-added.md'))).toBe(false)
    expect(existsSync(path.join(third.piAgentDir, 'auth.json'))).toBe(false)
  })

  it('refuses to overwrite or reset an unrelated non-empty PIFRAME_DEV_DIR', async () => {
    const repo = createMiniRepo()
    const unrelated = makeTempDir('piframe-unrelated-')
    writeFileSync(path.join(unrelated, 'keep.txt'), 'precious', 'utf8')

    await expect(
      ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: unrelated } })
    ).rejects.toThrow(/unrelated|sentinel|non-empty/i)
    await expect(
      ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: unrelated }, reset: true })
    ).rejects.toThrow(/unrelated|sentinel|non-empty/i)
    expect(readFileSync(path.join(unrelated, 'keep.txt'), 'utf8')).toBe('precious')
  })

  it('aborts with a --reset hint when PIFRAME_DEV_DIR belongs to a different checkout', async () => {
    const repoA = createMiniRepo()
    const repoB = createMiniRepo()
    const devTarget = path.join(makeTempDir('piframe-mismatch-'), 'env')

    await ensureDevEnvironment({ repoRoot: repoA, env: { PIFRAME_DEV_DIR: devTarget } })
    await expect(
      ensureDevEnvironment({ repoRoot: repoB, env: { PIFRAME_DEV_DIR: devTarget } })
    ).rejects.toThrow(/--reset/i)
  })

  it('rejects malformed or missing repoRoot in .piframe-dev-ready.json with a --reset hint', async () => {
    const repo = createMiniRepo()
    const devTarget = path.join(makeTempDir('piframe-bad-sentinel-'), 'env')
    const first = await ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })
    const readyPath = path.join(first.devRoot, DEV_ENV_READY_FILE)

    for (const badPayload of ['{}', '{"version":1}', '{"repoRoot":""}', '{"repoRoot":123}']) {
      writeFileSync(readyPath, badPayload, 'utf8')
      await expect(
        ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })
      ).rejects.toThrow(/--reset/i)
    }
  })

  it('atomically swaps .piframe-dev-ready.json before removing .piframe-dev-in-progress and tolerates leftover in-progress marker when ready exists', async () => {
    const repo = createMiniRepo()
    const devTarget = path.join(makeTempDir('piframe-atomic-sentinel-'), 'env')
    const first = await ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })

    // Verify source uses renameSync before removing inProgressPath (no limbo window without a sentinel)
    const src = readFileSync(path.resolve(import.meta.dirname, '../../scripts/dev-env.mjs'), 'utf8')
    const renameIdx = src.indexOf('renameSync(readyTmpPath, readyPath)')
    const rmInProgressIdx = src.lastIndexOf('rmSync(inProgressPath')
    expect(renameIdx).toBeGreaterThan(-1)
    expect(rmInProgressIdx).toBeGreaterThan(renameIdx)

    // Simulate crash right after renameSync and before rmSync(inProgressPath)
    const inProgressPath = path.join(first.devRoot, DEV_ENV_IN_PROGRESS_FILE)
    writeFileSync(inProgressPath, 'leftover\n', 'utf8')
    const second = await ensureDevEnvironment({ repoRoot: repo, env: { PIFRAME_DEV_DIR: devTarget } })
    expect(second.created).toBe(false)
    expect(existsSync(inProgressPath)).toBe(false)
  })

  it('recovers from stale in-progress marker and cleans up partial directory when seed.mjs throws', async () => {
    const goodRepo = createMiniRepo()
    const devTarget = path.join(makeTempDir('piframe-recover-'), 'env')
    mkdirSync(devTarget, { recursive: true })
    writeFileSync(path.join(devTarget, DEV_ENV_IN_PROGRESS_FILE), 'partial', 'utf8')
    writeFileSync(path.join(devTarget, 'stale.txt'), 'stale', 'utf8')

    const recovered = await ensureDevEnvironment({
      repoRoot: goodRepo,
      env: { PIFRAME_DEV_DIR: devTarget }
    })
    expect(recovered.created).toBe(true)
    expect(existsSync(path.join(recovered.devRoot, 'stale.txt'))).toBe(false)
    expect(existsSync(path.join(recovered.devRoot, DEV_ENV_READY_FILE))).toBe(true)

    const failingRepo = createMiniRepo({ failSeed: true })
    const failTarget = path.join(makeTempDir('piframe-fail-seed-'), 'env')
    await expect(
      ensureDevEnvironment({ repoRoot: failingRepo, env: { PIFRAME_DEV_DIR: failTarget } })
    ).rejects.toThrow(/boom from seed/)
    expect(existsSync(failTarget)).toBe(false)
  })
})

describe('ensureRepoExtensionsBuilt', () => {
  it('builds @piframe/ui when missing, installs missing extension node_modules, and builds only missing entries', () => {
    const repo = makeTempDir('piframe-build-check-')
    mkdirSync(path.join(repo, 'packages', 'piframe-ui'), { recursive: true })
    mkdirSync(path.join(repo, 'extensions', 'ext-ready', 'dist', 'piframe'), { recursive: true })
    mkdirSync(path.join(repo, 'extensions', 'ext-ready', 'node_modules'), { recursive: true })
    mkdirSync(path.join(repo, 'extensions', 'ext-needs-build', 'node_modules'), { recursive: true })
    mkdirSync(path.join(repo, 'extensions', 'ext-needs-install'), { recursive: true })

    writeFileSync(
      path.join(repo, 'extensions', 'ext-ready', 'package.json'),
      JSON.stringify({
        name: 'ext-ready',
        scripts: { build: 'vite build' },
        piframe: {
          apiVersion: 2,
          fileHandlers: [{ id: 'h', entry: './dist/piframe/handler.mjs' }]
        }
      }),
      'utf8'
    )
    writeFileSync(
      path.join(repo, 'extensions', 'ext-ready', 'dist', 'piframe', 'handler.mjs'),
      'export default () => {}\n',
      'utf8'
    )

    writeFileSync(
      path.join(repo, 'extensions', 'ext-needs-build', 'package.json'),
      JSON.stringify({
        name: 'ext-needs-build',
        scripts: { build: 'vite build' },
        piframe: {
          apiVersion: 2,
          main: './dist/piframe/main.mjs',
          workspaces: [{ id: 'w', entry: './dist/piframe/ws.mjs' }]
        }
      }),
      'utf8'
    )

    writeFileSync(
      path.join(repo, 'extensions', 'ext-needs-install', 'package.json'),
      JSON.stringify({
        name: 'ext-needs-install',
        scripts: { build: 'vite build' },
        piframe: {
          apiVersion: 2,
          fileLayer: { id: 'fl', promptEntry: './dist/piframe/prompt.mjs' }
        }
      }),
      'utf8'
    )

    expect(
      collectDeclaredPiframeEntries({
        piframe: {
          main: './dist/m.mjs',
          fileHandlers: [{ entry: './dist/f.mjs' }],
          workspaces: [{ entry: './dist/w.mjs' }],
          chatBlocks: [{ entry: './dist/c.mjs' }],
          settingsTabs: [{ entry: './dist/s.mjs' }],
          titleBarItems: [{ entry: './dist/tb.mjs' }],
          fileLayer: { promptEntry: './dist/p.mjs' }
        }
      })
    ).toEqual([
      './dist/m.mjs',
      './dist/f.mjs',
      './dist/w.mjs',
      './dist/c.mjs',
      './dist/s.mjs',
      './dist/tb.mjs',
      './dist/p.mjs'
    ])

    expect(discoverRepoExtensions(repo).map((e) => e.id)).toEqual([
      'ext-needs-build',
      'ext-needs-install',
      'ext-ready'
    ])
    expect(
      getMissingPiframeEntries(
        path.join(repo, 'extensions', 'ext-ready'),
        JSON.parse(readFileSync(path.join(repo, 'extensions', 'ext-ready', 'package.json'), 'utf8'))
      )
    ).toEqual([])

    const commands: Array<{ cmd: string; args: string[]; cwd: string }> = []
    const summary = ensureRepoExtensionsBuilt(repo, {
      runCommand: (cmd, args, cwd) => {
        commands.push({ cmd, args, cwd })
      }
    })

    expect(summary.uiBuilt).toBe(true)
    expect(summary.installedExtensions).toEqual(['ext-needs-install'])
    expect(summary.builtExtensions).toEqual(['ext-needs-build', 'ext-needs-install'])
    expect(commands).toEqual([
      { cmd: 'npm', args: ['run', 'build:ui'], cwd: realpathSync(repo) },
      {
        cmd: 'npm',
        args: ['run', 'build'],
        cwd: path.join(realpathSync(repo), 'extensions', 'ext-needs-build')
      },
      {
        cmd: 'npm',
        args: ['install', '--no-audit', '--no-fund', '--no-package-lock'],
        cwd: path.join(realpathSync(repo), 'extensions', 'ext-needs-install')
      },
      {
        cmd: 'npm',
        args: ['run', 'build'],
        cwd: path.join(realpathSync(repo), 'extensions', 'ext-needs-install')
      }
    ])
  })
})
