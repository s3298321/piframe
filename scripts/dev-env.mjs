#!/usr/bin/env node
/**
 * Deterministic, isolated local dev test environment orchestrator for `npm run dev`.
 *
 * Scaffolds an isolated temp directory (once, when it does not exist yet) containing:
 *   - `piframe-home/` (`PIFRAME_HOME`) with 1 pre-registered recent project
 *   - `pi-agent/` (`PI_CODING_AGENT_DIR`) with all `extensions/*` registered,
 *     the test project pre-trusted, blank auth/models, and seeded isolated Pi sessions
 *   - `user-data/` (`PIFRAME_USER_DATA_DIR`) for Electron Chromium profile/localStorage
 *   - `project/` populated from optional `extensions/<ext>/dev-fixtures/`
 *
 * Usage:
 *   node scripts/dev-env.mjs [--reset]
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ProjectTrustStore, SessionManager } from '@earendil-works/pi-coding-agent'
import { chooseInstallArgs } from './publish-packages.mjs'

export const DEV_ENV_READY_FILE = '.piframe-dev-ready.json'
export const DEV_ENV_IN_PROGRESS_FILE = '.piframe-dev-in-progress'
export const DEV_PROJECT_NAME = 'piframe-dev-project'
export const DEV_PROJECT_TIMESTAMP = 1766707200000

const DEV_ENV_SCHEMA_VERSION = 1

function canonicalizePath(target) {
  const resolved = path.resolve(target)
  if (existsSync(resolved)) {
    return realpathSync(resolved)
  }
  const missingSegments = []
  let current = resolved
  while (!existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    missingSegments.unshift(path.basename(current))
    current = parent
  }
  const realBase = existsSync(current) ? realpathSync(current) : current
  return path.join(realBase, ...missingSegments)
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function defaultRunCommand(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')} (cwd: ${cwd})`)
  }
}

/**
 * Computes the canonical dev environment root directory for `repoRoot`.
 * Defaults to `<realpath(os.tmpdir())>/piframe-dev-<8-char-sha256(realpath(repoRoot))>`,
 * overridable via `PIFRAME_DEV_DIR`.
 */
export function resolveDevRoot(repoRoot, env = process.env) {
  const override = env.PIFRAME_DEV_DIR?.trim()
  if (override) {
    return canonicalizePath(override)
  }
  const canonicalRepo = canonicalizePath(repoRoot)
  const hash = createHash('sha256').update(canonicalRepo).digest('hex').slice(0, 8)
  return path.join(canonicalizePath(tmpdir()), `piframe-dev-${hash}`)
}

/**
 * Discovers all extension directories under `<repoRoot>/extensions/*` containing `package.json`,
 * sorted alphabetically by directory name, with canonical paths.
 */
export function discoverRepoExtensions(repoRoot) {
  const canonicalRepo = canonicalizePath(repoRoot)
  const extRoot = path.join(canonicalRepo, 'extensions')
  if (!existsSync(extRoot)) return []

  const entries = readdirSync(extRoot)
    .filter((entry) => {
      const full = path.join(extRoot, entry)
      return statSync(full).isDirectory() && existsSync(path.join(full, 'package.json'))
    })
    .sort()

  return entries.map((id) => {
    const dir = canonicalizePath(path.join(extRoot, id))
    const pkg = readJson(path.join(dir, 'package.json'))
    return { id, dir, pkg }
  })
}

/**
 * Collects all relative entry paths declared in a package's `"piframe"` manifest.
 */
export function collectDeclaredPiframeEntries(pkg) {
  const piframe = pkg?.piframe
  if (!piframe || typeof piframe !== 'object') return []

  const entries = []
  const pushIfString = (val) => {
    if (typeof val === 'string' && val.trim().length > 0) {
      entries.push(val.trim())
    }
  }

  pushIfString(piframe.main)

  for (const listKey of ['fileHandlers', 'workspaces', 'chatBlocks', 'settingsTabs', 'titleBarItems']) {
    const list = piframe[listKey]
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item === 'object') {
          pushIfString(item.entry)
        }
      }
    }
  }

  if (piframe.fileLayer && typeof piframe.fileLayer === 'object') {
    pushIfString(piframe.fileLayer.promptEntry)
  }

  return entries
}

/**
 * Returns any declared `"piframe"` manifest entry paths that do not exist on disk yet.
 */
export function getMissingPiframeEntries(extDir, pkg) {
  const entries = collectDeclaredPiframeEntries(pkg)
  return entries.filter((rel) => !existsSync(path.resolve(extDir, rel)))
}

/**
 * Ensures `@piframe/ui` and any repo extension with missing declared `"piframe"` bundles are built.
 * Installs missing extension `node_modules/` first using `chooseInstallArgs` from `publish-packages.mjs`.
 */
export function ensureRepoExtensionsBuilt(repoRoot, options = {}) {
  const canonicalRepo = canonicalizePath(repoRoot)
  const runCommand = options.runCommand ?? defaultRunCommand
  const installedExtensions = []
  const builtExtensions = []
  let uiBuilt = false

  const uiPkgDir = path.join(canonicalRepo, 'packages', 'piframe-ui')
  const uiDistDir = path.join(uiPkgDir, 'dist')
  if (existsSync(uiPkgDir) && !existsSync(uiDistDir)) {
    runCommand('npm', ['run', 'build:ui'], canonicalRepo)
    uiBuilt = true
  }

  const activityLogPkgDir = path.join(canonicalRepo, 'packages', 'piframe-activity-log')
  const activityLogDistDir = path.join(activityLogPkgDir, 'dist')
  if (existsSync(activityLogPkgDir) && !existsSync(activityLogDistDir)) {
    runCommand('npm', ['run', 'build:activity-log'], canonicalRepo)
  }

  const navigationPkgDir = path.join(canonicalRepo, 'packages', 'piframe-navigation')
  const navigationDistDir = path.join(navigationPkgDir, 'dist')
  if (existsSync(navigationPkgDir) && !existsSync(navigationDistDir)) {
    runCommand('npm', ['run', 'build:navigation'], canonicalRepo)
  }

  for (const ext of discoverRepoExtensions(canonicalRepo)) {
    const hasBuildScript =
      typeof ext.pkg?.scripts?.build === 'string' && ext.pkg.scripts.build.trim().length > 0
    if (!hasBuildScript) continue

    const missing = getMissingPiframeEntries(ext.dir, ext.pkg)
    if (missing.length === 0) continue

    if (!existsSync(path.join(ext.dir, 'node_modules'))) {
      const installArgs = chooseInstallArgs(ext.dir, ext.pkg)
      runCommand('npm', installArgs, ext.dir)
      installedExtensions.push(ext.id)
    }

    runCommand('npm', ['run', 'build'], ext.dir)
    builtExtensions.push(ext.id)
  }

  return { uiBuilt, builtExtensions, installedExtensions }
}

function copyTreeSkippingDsStore(srcDir, destDir) {
  if (!existsSync(srcDir)) return
  mkdirSync(destDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      copyTreeSkippingDsStore(srcPath, destPath)
    } else if (entry.isFile()) {
      mkdirSync(path.dirname(destPath), { recursive: true })
      copyFileSync(srcPath, destPath)
    }
  }
}

function makeAssistantMessage(text, timestamp) {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    usage: {
      input: 120,
      output: 95,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 215,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'stop',
    timestamp
  }
}

function seedIsolatedPiSessions(projectDir, piAgentDir) {
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR
  const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR
  process.env.PI_CODING_AGENT_DIR = piAgentDir
  delete process.env.PI_CODING_AGENT_SESSION_DIR

  const seededFiles = []
  try {
    const seeds = [
      {
        title: 'Welcome to the dev project',
        userText: 'Give me a quick tour of what is in this local dev test project.',
        assistantText:
          'This isolated dev project (`piframe-dev-project`) comes pre-loaded with all local repo extensions and sample content: Markdown notes (`Welcome.md`, `notes/architecture-notes.md`), source code (`code/`), an SVG diagram (`diagrams/system-overview.svg`), a Jupyter notebook (`notebooks/data-exploration.ipynb`), Office and PDF documents (`documents/`, `spreadsheets/`), an encrypted `private/` folder (passphrase: `piframe-dev`), plus Organizer and OpenCourse data.\n\nEdits you make here persist across `npm run dev` restarts. Run `npm run dev:reset` whenever you want a fresh baseline.',
        baseTs: DEV_PROJECT_TIMESTAMP
      },
      {
        title: 'Architecture notes review',
        userText: 'Summarize the core architecture principles in `notes/architecture-notes.md`.',
        assistantText:
          'Key takeaways:\n- Core embeds `@earendil-works/pi-coding-agent` directly in Electron Main with 100% `~/.pi/agent` and `<project>/.pi/` compatibility.\n- Core stays strictly extension-agnostic and exposes generic interfaces (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`, `fileLayer`).\n- Pi-shared extension data lives under `.pi/piframe-extension-data/<id>/`, while piframe-only UI state stays under `.piframe/`.',
        baseTs: DEV_PROJECT_TIMESTAMP + 60_000
      }
    ]

    for (const seed of seeds) {
      const sm = SessionManager.create(projectDir)
      sm.appendMessage({
        role: 'user',
        content: seed.userText,
        timestamp: seed.baseTs
      })
      sm.appendMessage(makeAssistantMessage(seed.assistantText, seed.baseTs + 1500))
      sm.appendSessionInfo(seed.title)
      const sessionFile = sm.getSessionFile()
      if (sessionFile) {
        seededFiles.push(canonicalizePath(sessionFile))
      }
    }
  } finally {
    if (prevAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR
    } else {
      process.env.PI_CODING_AGENT_DIR = prevAgentDir
    }
    if (prevSessionDir === undefined) {
      delete process.env.PI_CODING_AGENT_SESSION_DIR
    } else {
      process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir
    }
  }

  return seededFiles
}

function isManagedDevDir(devRoot) {
  return (
    existsSync(path.join(devRoot, DEV_ENV_READY_FILE)) ||
    existsSync(path.join(devRoot, DEV_ENV_IN_PROGRESS_FILE))
  )
}

function isEmptyDir(dirPath) {
  return readdirSync(dirPath).length === 0
}

/**
 * Ensures the deterministic, isolated dev environment exists.
 * Scaffolds only when `<devRoot>` is not yet initialized (or when `reset: true`).
 */
export async function ensureDevEnvironment(options) {
  const { repoRoot, env = process.env, reset = false } = options
  const canonicalRepoRoot = canonicalizePath(repoRoot)
  const devRoot = resolveDevRoot(canonicalRepoRoot, env)
  const piframeHomeDir = path.join(devRoot, 'piframe-home')
  const piAgentDir = path.join(devRoot, 'pi-agent')
  const userDataDir = path.join(devRoot, 'user-data')
  const projectDir = path.join(devRoot, 'project')
  const readyPath = path.join(devRoot, DEV_ENV_READY_FILE)
  const inProgressPath = path.join(devRoot, DEV_ENV_IN_PROGRESS_FILE)

  const extensions = discoverRepoExtensions(canonicalRepoRoot)

  if (reset && existsSync(devRoot)) {
    if (!isManagedDevDir(devRoot) && !isEmptyDir(devRoot)) {
      throw new Error(
        `Refusing to reset unrelated non-empty directory without dev environment sentinel: ${devRoot}`
      )
    }
    rmSync(devRoot, { recursive: true, force: true })
  }

  if (existsSync(readyPath)) {
    let readyData = null
    try {
      readyData = readJson(readyPath)
    } catch {
      throw new Error(
        `Corrupt dev environment sentinel at ${readyPath}. Run with --reset to recreate it.`
      )
    }
    if (
      !readyData ||
      typeof readyData !== 'object' ||
      typeof readyData.repoRoot !== 'string' ||
      readyData.repoRoot.trim().length === 0
    ) {
      throw new Error(
        `Invalid dev environment sentinel at ${readyPath} (missing repoRoot). Run with --reset (or npm run dev:reset) to recreate it.`
      )
    }
    if (canonicalizePath(readyData.repoRoot) !== canonicalRepoRoot) {
      throw new Error(
        `Dev environment at ${devRoot} belongs to a different checkout (${readyData.repoRoot}). ` +
          `Pass --reset (or npm run dev:reset) to recreate it, or set a different PIFRAME_DEV_DIR.`
      )
    }
    if (existsSync(inProgressPath)) {
      rmSync(inProgressPath, { force: true })
    }
    return {
      devRoot,
      projectDir,
      piframeHomeDir,
      piAgentDir,
      userDataDir,
      created: false,
      extensions: extensions.map((ext) => ext.id),
      seededSessions: []
    }
  }

  if (existsSync(devRoot)) {
    if (existsSync(inProgressPath)) {
      rmSync(devRoot, { recursive: true, force: true })
    } else if (!isEmptyDir(devRoot)) {
      throw new Error(
        `Refusing to scaffold into unrelated non-empty directory without dev environment sentinel: ${devRoot}`
      )
    }
  }

  mkdirSync(devRoot, { recursive: true })
  writeFileSync(inProgressPath, `${new Date().toISOString()}\n`, 'utf8')

  try {
    mkdirSync(piframeHomeDir, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    // Register all local repo extensions in isolated Pi settings.json (auth.json & models.json stay blank).
    const piSettings = {
      packages: extensions.map((ext) => ext.dir)
    }
    writeFileSync(
      path.join(piAgentDir, 'settings.json'),
      `${JSON.stringify(piSettings, null, 2)}\n`,
      'utf8'
    )

    // Pre-approve the dev project in Pi's ProjectTrustStore so project-local `.pi/` resources load immediately.
    const trustStore = new ProjectTrustStore(piAgentDir)
    trustStore.set(projectDir, true)

    // Register the single recent project and mark onboarding complete in isolated PIFRAME_HOME.
    writeFileSync(
      path.join(piframeHomeDir, 'settings.json'),
      `${JSON.stringify({ onboardingCompleted: true }, null, 2)}\n`,
      'utf8'
    )
    const recentProjects = [
      {
        path: projectDir,
        name: DEV_PROJECT_NAME,
        lastOpenedAt: DEV_PROJECT_TIMESTAMP
      }
    ]
    writeFileSync(
      path.join(piframeHomeDir, 'recent-projects.json'),
      `${JSON.stringify(recentProjects, null, 2)}\n`,
      'utf8'
    )

    // Pass 1: Copy static dev-fixtures/{project,pi-agent,piframe-home} from each extension.
    for (const ext of extensions) {
      const fixturesRoot = path.join(ext.dir, 'dev-fixtures')
      if (!existsSync(fixturesRoot)) continue
      copyTreeSkippingDsStore(path.join(fixturesRoot, 'project'), projectDir)
      copyTreeSkippingDsStore(path.join(fixturesRoot, 'pi-agent'), piAgentDir)
      copyTreeSkippingDsStore(path.join(fixturesRoot, 'piframe-home'), piframeHomeDir)
    }

    // Pass 2: Execute optional dynamic seed.mjs hooks in deterministic alphabetical order.
    for (const ext of extensions) {
      const seedPath = path.join(ext.dir, 'dev-fixtures', 'seed.mjs')
      if (!existsSync(seedPath)) continue
      const mod = await import(`${pathToFileURL(seedPath).href}?t=${Date.now()}`)
      if (typeof mod.seed !== 'function') {
        throw new Error(`Extension dev fixture ${seedPath} must export an async seed(ctx) function.`)
      }
      await mod.seed({
        projectDir,
        piAgentDir,
        piframeHomeDir,
        userDataDir,
        devRoot,
        extensionDir: ext.dir,
        repoRoot: canonicalRepoRoot
      })
    }

    // Seed isolated Pi JSONL session(s) for this project.
    const seededSessions = seedIsolatedPiSessions(projectDir, piAgentDir)

    const readyTmpPath = path.join(devRoot, `${DEV_ENV_READY_FILE}.tmp-${process.pid}`)
    writeFileSync(
      readyTmpPath,
      `${JSON.stringify(
        {
          version: DEV_ENV_SCHEMA_VERSION,
          repoRoot: canonicalRepoRoot,
          createdAt: new Date().toISOString()
        },
        null,
        2
      )}\n`,
      'utf8'
    )
    renameSync(readyTmpPath, readyPath)
    rmSync(inProgressPath, { force: true })

    return {
      devRoot,
      projectDir,
      piframeHomeDir,
      piAgentDir,
      userDataDir,
      created: true,
      extensions: extensions.map((ext) => ext.id),
      seededSessions
    }
  } catch (err) {
    rmSync(devRoot, { recursive: true, force: true })
    throw err
  }
}

async function runCli() {
  const args = process.argv.slice(2)
  const reset = args.includes('--reset')
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  ensureRepoExtensionsBuilt(repoRoot)
  const result = await ensureDevEnvironment({ repoRoot, reset })
  const status = result.created ? (reset ? 'reset and scaffolded' : 'scaffolded') : 'already ready'
  console.log(`[piframe dev] Dev environment ${status}: ${result.devRoot}`)
  console.log(`[piframe dev] Project: ${result.projectDir}`)
  console.log(`[piframe dev] Registered extensions (${result.extensions.length}): ${result.extensions.join(', ')}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error('[piframe dev] Failed to prepare dev environment:', err)
    process.exit(1)
  })
}
