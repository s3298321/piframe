#!/usr/bin/env node
/**
 * Zero-dependency release & verification orchestrator for `@piframe/ui` and all
 * first-party extensions under `extensions/*`.
 *
 * Usage:
 *   node scripts/publish-packages.mjs [--dry-run] [--package a,b] [--changed-files path] [--skip-install] [--provenance|--no-provenance]
 */

import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function normalizeRelPath(p) {
  return String(p).replace(/^\.\//, '').replace(/\/+$/, '')
}

function recordsEqual(a = {}, b = {}) {
  const keysA = Object.keys(a).sort()
  const keysB = Object.keys(b).sort()
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i]
    if (k !== keysB[i] || a[k] !== b[k]) return false
  }
  return true
}

/**
 * Discovers `@piframe/ui` first followed by all `extensions/*` sorted alphabetically.
 */
export function discoverPackages(repoRoot) {
  const packages = []

  const uiRelDir = 'packages/piframe-ui'
  const uiDir = join(repoRoot, uiRelDir)
  const uiPkgPath = join(uiDir, 'package.json')
  if (existsSync(uiPkgPath)) {
    const pkg = readJson(uiPkgPath)
    packages.push({
      id: 'piframe-ui',
      name: String(pkg.name ?? ''),
      version: String(pkg.version ?? ''),
      relDir: uiRelDir,
      dir: uiDir,
      kind: 'core-ui',
      needsInstall: false,
      usesUi: false,
      usesActivityLog: false,
      usesNavigation: false,
      pkg
    })
  }

  const activityLogRelDir = 'packages/piframe-activity-log'
  const activityLogDir = join(repoRoot, activityLogRelDir)
  const activityLogPkgPath = join(activityLogDir, 'package.json')
  if (existsSync(activityLogPkgPath)) {
    const pkg = readJson(activityLogPkgPath)
    packages.push({
      id: 'piframe-activity-log',
      name: String(pkg.name ?? ''),
      version: String(pkg.version ?? ''),
      relDir: activityLogRelDir,
      dir: activityLogDir,
      kind: 'core-lib',
      needsInstall: false,
      usesUi: false,
      usesActivityLog: false,
      usesNavigation: false,
      pkg
    })
  }

  const navigationRelDir = 'packages/piframe-navigation'
  const navigationDir = join(repoRoot, navigationRelDir)
  const navigationPkgPath = join(navigationDir, 'package.json')
  if (existsSync(navigationPkgPath)) {
    const pkg = readJson(navigationPkgPath)
    packages.push({
      id: 'piframe-navigation',
      name: String(pkg.name ?? ''),
      version: String(pkg.version ?? ''),
      relDir: navigationRelDir,
      dir: navigationDir,
      kind: 'core-lib',
      needsInstall: false,
      usesUi: false,
      usesActivityLog: false,
      usesNavigation: false,
      pkg
    })
  }

  const extRoot = join(repoRoot, 'extensions')
  if (existsSync(extRoot)) {
    const dirs = readdirSync(extRoot)
      .filter((entry) => {
        const full = join(extRoot, entry)
        return statSync(full).isDirectory() && existsSync(join(full, 'package.json'))
      })
      .sort()

    for (const entry of dirs) {
      const relDir = `extensions/${entry}`
      const dir = join(extRoot, entry)
      const pkg = readJson(join(dir, 'package.json'))
      const usesUi = Boolean(
        pkg.devDependencies?.['@piframe/ui'] || pkg.dependencies?.['@piframe/ui']
      )
      const usesActivityLog = Boolean(
        pkg.devDependencies?.['@piframe/activity-log'] ||
          pkg.dependencies?.['@piframe/activity-log']
      )
      const usesNavigation = Boolean(
        pkg.devDependencies?.['@piframe/navigation'] ||
          pkg.dependencies?.['@piframe/navigation']
      )
      packages.push({
        id: entry,
        name: String(pkg.name ?? entry),
        version: String(pkg.version ?? ''),
        relDir,
        dir,
        kind: 'extension',
        needsInstall: true,
        usesUi,
        usesActivityLog,
        usesNavigation,
        pkg
      })
    }
  }

  return packages
}

/**
 * Validates that a package manifest satisfies npm publishing & provenance requirements.
 */
export function validatePackageForPublish(pkgInfo) {
  const errors = []
  const pkg = pkgInfo.pkg ?? {}

  if (!pkg.name || typeof pkg.name !== 'string') {
    errors.push('missing package name')
  }
  if (!pkg.version || typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
    errors.push(`invalid semver version: ${String(pkg.version)}`)
  }
  if (pkg.private === true) {
    errors.push('package is marked private: true')
  }
  if (!pkg.license || typeof pkg.license !== 'string') {
    errors.push('missing license field')
  }

  const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  const repoDir = typeof pkg.repository === 'object' ? pkg.repository?.directory : undefined
  if (!repoUrl || !String(repoUrl).includes('github.com/')) {
    errors.push('missing GitHub repository.url (required for npm provenance)')
  }
  if (repoDir !== pkgInfo.relDir) {
    errors.push(`repository.directory must equal "${pkgInfo.relDir}" (got "${String(repoDir ?? '')}")`)
  }

  if (pkg.publishConfig?.access !== 'public') {
    errors.push('publishConfig.access must be "public"')
  }

  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    errors.push('files allowlist must be a non-empty array')
  } else {
    for (const entry of pkg.files) {
      const normalized = normalizeRelPath(entry)
      // dist/ artifacts are generated during build
      if (normalized === 'dist' || normalized.startsWith('dist/')) continue
      if (!existsSync(join(pkgInfo.dir, normalized))) {
        errors.push(`files entry does not exist: ${entry}`)
      }
    }
  }

  if (pkg.scripts?.build && !pkg.scripts?.prepack) {
    errors.push('package has a build script but is missing prepack')
  }

  if (pkgInfo.kind === 'extension') {
    const runtimeDeps = Object.keys(pkg.dependencies ?? {})
    if (runtimeDeps.length > 0) {
      errors.push(`extensions must have zero runtime dependencies (found: ${runtimeDeps.join(', ')})`)
    }
  }

  return { ok: errors.length === 0, errors }
}

/**
 * Selects packages affected by a list of repo-relative changed file paths.
 */
export function selectChangedPackages(packages, changedFiles) {
  const normalized = changedFiles.map((f) => f.replaceAll('\\', '/').replace(/^\.\//, ''))

  const infraTouched = normalized.some(
    (f) =>
      f === 'scripts/publish-packages.mjs' ||
      f === '.github/workflows/publish-packages.yml'
  )
  if (infraTouched) {
    return [...packages]
  }

  const uiTouched = normalized.some((f) => f.startsWith('packages/piframe-ui/'))
  const activityLogTouched = normalized.some((f) =>
    f.startsWith('packages/piframe-activity-log/')
  )
  const navigationTouched = normalized.some((f) =>
    f.startsWith('packages/piframe-navigation/')
  )
  const touchedExtDirs = new Set()
  for (const f of normalized) {
    const match = /^extensions\/([^/]+)\//.exec(f)
    if (match) touchedExtDirs.add(`extensions/${match[1]}`)
  }

  return packages.filter((pkg) => {
    if (uiTouched && (pkg.kind === 'core-ui' || pkg.usesUi)) return true
    if (activityLogTouched && (pkg.id === 'piframe-activity-log' || pkg.usesActivityLog)) return true
    if (navigationTouched && (pkg.id === 'piframe-navigation' || pkg.usesNavigation)) return true
    if (touchedExtDirs.has(pkg.relDir)) return true
    return false
  })
}

/**
 * Filters discovered packages by explicit names or changed files while preserving build order.
 */
export function filterPackages(packages, { only, changedFiles } = {}) {
  if (Array.isArray(only) && only.length > 0) {
    const requested = only.map((s) => s.trim()).filter(Boolean)
    const known = new Set(packages.flatMap((p) => [p.name, p.id]))
    for (const item of requested) {
      if (!known.has(item)) {
        throw new Error(`Unknown package: ${item}`)
      }
    }
    const wanted = new Set(requested)
    return packages.filter((p) => wanted.has(p.name) || wanted.has(p.id))
  }

  if (Array.isArray(changedFiles)) {
    return selectChangedPackages(packages, changedFiles)
  }

  return [...packages]
}

/**
 * Uses `npm ci` when package-lock.json is present and matches package.json dependencies,
 * falling back to `npm install --no-package-lock` when a lockfile is absent or stale.
 */
export function chooseInstallArgs(pkgDir, pkgJson) {
  const lockPath = join(pkgDir, 'package-lock.json')
  if (existsSync(lockPath)) {
    try {
      const lock = readJson(lockPath)
      const rootEntry = lock?.packages?.['']
      if (
        rootEntry &&
        recordsEqual(pkgJson.dependencies ?? {}, rootEntry.dependencies ?? {}) &&
        recordsEqual(pkgJson.devDependencies ?? {}, rootEntry.devDependencies ?? {})
      ) {
        return ['ci', '--no-audit', '--no-fund']
      }
    } catch {
      // Corrupt or unreadable lockfile: fall back cleanly.
    }
  }
  return ['install', '--no-audit', '--no-fund', '--no-package-lock']
}

/**
 * Interprets the output of `npm view <name>@<version> version --json`.
 * Returns true if published, false on 404, and throws on network/registry errors.
 */
export function parseNpmViewPublished(result) {
  const stdout = String(result.stdout ?? '').trim()
  const stderr = String(result.stderr ?? '').trim()
  if (result.status === 0) {
    return stdout.length > 0 && stdout !== '""'
  }
  const combined = `${stdout}\n${stderr}`
  if (
    /\bE404\b/.test(combined) ||
    /404 Not Found/i.test(combined) ||
    /is not in this registry/i.test(combined)
  ) {
    return false
  }
  throw new Error(`Failed to query npm registry: ${combined || `exit ${result.status}`}`)
}

/**
 * Collects every relative entry path declared in exports, pi.extensions, and piframe manifests
 * so `npm pack --dry-run` can verify none are missing from the published tarball.
 */
export function collectRequiredPackEntries(pkg) {
  const entries = []
  const add = (val) => {
    if (typeof val === 'string' && val.trim().length > 0) {
      entries.push(normalizeRelPath(val))
    }
  }

  if (pkg.exports && typeof pkg.exports === 'object') {
    for (const target of Object.values(pkg.exports)) {
      if (typeof target === 'string') {
        add(target)
      } else if (target && typeof target === 'object') {
        add(target.types)
        add(target.import)
        add(target.default)
      }
    }
  }

  if (Array.isArray(pkg.pi?.extensions)) {
    for (const ext of pkg.pi.extensions) add(ext)
  }

  const pf = pkg.piframe
  if (pf && typeof pf === 'object') {
    add(pf.main)
    for (const h of pf.fileHandlers ?? []) add(h.entry)
    for (const w of pf.workspaces ?? []) {
      add(w.entry)
      add(w.icon)
    }
    for (const b of pf.chatBlocks ?? []) add(b.entry)
    for (const t of pf.settingsTabs ?? []) {
      add(t.entry)
      add(t.icon)
    }
    for (const tb of pf.titleBarItems ?? []) add(tb.entry)
    if (pf.fileLayer) add(pf.fileLayer.promptEntry)
  }

  return [...new Set(entries)]
}

/**
 * Returns any required manifest entry paths missing from the packed tarball file list.
 */
export function validatePackedFiles(pkg, packedPaths) {
  const present = new Set(packedPaths.map(normalizeRelPath))
  return collectRequiredPackEntries(pkg).filter((req) => !present.has(req))
}

export function buildPublishArgs({ dryRun = false, provenance = false } = {}) {
  const args = ['publish', '--access', 'public']
  if (provenance) args.push('--provenance')
  if (dryRun) args.push('--dry-run')
  return args
}

function defaultExec(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error
  }
}

function parsePackFiles(stdout) {
  const trimmed = String(stdout ?? '').trim()
  const jsonStart = trimmed.indexOf('[')
  const jsonEnd = trimmed.lastIndexOf(']')
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd < jsonStart) {
    throw new Error(`Unexpected npm pack --json output: ${trimmed.slice(0, 200)}`)
  }
  const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1))
  const first = Array.isArray(parsed) ? parsed[0] : parsed
  return (first?.files ?? []).map((f) => String(f.path ?? ''))
}

function formatExecFailure(label, res) {
  const detail = (res.stderr || res.stdout || res.error?.message || `exit ${res.status}`).trim()
  const snippet = detail.split('\n').slice(-60).join('\n')
  return `${label} failed (exit ${res.status}):\n${snippet}`
}

function isRateLimitError(res) {
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
  return /\bE429\b/.test(combined) || /\b429\s+Too Many Requests\b/i.test(combined) || /rate limit/i.test(combined)
}

function defaultSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/**
 * Runs verification and (when !dryRun) publishes unpublished packages in order.
 */
export async function runPublishPlan(
  packages,
  {
    dryRun = false,
    provenance = false,
    skipInstall = false,
    exec = defaultExec,
    log = () => {},
    sleep = defaultSleep,
    publishDelayMs = !dryRun && exec === defaultExec ? 3000 : 0,
    retryDelaysMs = !dryRun && exec === defaultExec ? [30_000, 60_000, 120_000] : []
  } = {}
) {
  const results = []
  let uiFailed = false
  let activityLogFailed = false
  let navigationFailed = false
  let publishedAny = false

  for (const pkgInfo of packages) {
    const meta = validatePackageForPublish(pkgInfo)
    if (!meta.ok) {
      const reason = `Invalid package metadata: ${meta.errors.join('; ')}`
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason })
      if (pkgInfo.kind === 'core-ui') uiFailed = true
      if (pkgInfo.id === 'piframe-activity-log') activityLogFailed = true
      if (pkgInfo.id === 'piframe-navigation') navigationFailed = true
      log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${reason}`)
      continue
    }

    if (uiFailed && pkgInfo.usesUi) {
      const reason = 'Blocked because @piframe/ui failed'
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason })
      log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${reason}`)
      continue
    }

    if (activityLogFailed && pkgInfo.usesActivityLog) {
      const reason = 'Blocked because @piframe/activity-log failed'
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason })
      log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${reason}`)
      continue
    }

    if (navigationFailed && pkgInfo.usesNavigation) {
      const reason = 'Blocked because @piframe/navigation failed'
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason })
      log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${reason}`)
      continue
    }

    if (!dryRun) {
      const viewRes = exec('npm', ['view', `${pkgInfo.name}@${pkgInfo.version}`, 'version', '--json'], pkgInfo.dir)
      let published
      try {
        published = parseNpmViewPublished(viewRes)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason })
        if (pkgInfo.kind === 'core-ui') uiFailed = true
        if (pkgInfo.id === 'piframe-activity-log') activityLogFailed = true
        if (pkgInfo.id === 'piframe-navigation') navigationFailed = true
        log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${reason}`)
        continue
      }
      if (published) {
        results.push({
          name: pkgInfo.name,
          version: pkgInfo.version,
          status: 'skipped',
          reason: 'Already published on npm'
        })
        log(`[SKIP] ${pkgInfo.name}@${pkgInfo.version} (already on npm)`)
        continue
      }
    }

    log(`[WORK] ${pkgInfo.name}@${pkgInfo.version} (${dryRun ? 'dry-run' : 'publish'})`)

    const steps = []
    if (pkgInfo.needsInstall && !skipInstall) {
      steps.push({ label: 'install', args: chooseInstallArgs(pkgInfo.dir, pkgInfo.pkg) })
    }
    if (pkgInfo.pkg.scripts?.typecheck) {
      steps.push({ label: 'typecheck', args: ['run', 'typecheck'] })
    }
    if (pkgInfo.pkg.scripts?.build) {
      steps.push({ label: 'build', args: ['run', 'build'] })
    }
    if (pkgInfo.pkg.scripts?.test) {
      steps.push({ label: 'test', args: ['run', 'test'] })
    }

    let failedReason = null
    for (const step of steps) {
      const res = exec('npm', step.args, pkgInfo.dir)
      if (res.status !== 0) {
        failedReason = formatExecFailure(step.label, res)
        break
      }
    }

    if (!failedReason) {
      const packRes = exec('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], pkgInfo.dir)
      if (packRes.status !== 0) {
        failedReason = formatExecFailure('npm pack --dry-run', packRes)
      } else {
        try {
          const packedPaths = parsePackFiles(packRes.stdout)
          const missing = validatePackedFiles(pkgInfo.pkg, packedPaths)
          if (missing.length > 0) {
            failedReason = `Missing required files in tarball: ${missing.join(', ')}`
          }
        } catch (err) {
          failedReason = err instanceof Error ? err.message : String(err)
        }
      }
    }

    if (!failedReason && !dryRun) {
      if (publishedAny && publishDelayMs > 0) {
        await sleep(publishDelayMs)
      }
      const pubArgs = buildPublishArgs({ dryRun: false, provenance })
      let pubRes = exec('npm', pubArgs, pkgInfo.dir)
      for (let attempt = 0; pubRes.status !== 0 && isRateLimitError(pubRes) && attempt < retryDelaysMs.length; attempt += 1) {
        const waitMs = retryDelaysMs[attempt]
        log(`[WAIT] ${pkgInfo.name}@${pkgInfo.version}: npm rate limited (E429), retrying in ${Math.round(waitMs / 1000)}s...`)
        await sleep(waitMs)
        pubRes = exec('npm', pubArgs, pkgInfo.dir)
      }
      if (pubRes.status !== 0) {
        failedReason = formatExecFailure('npm publish', pubRes)
      } else {
        publishedAny = true
      }
    }

    if (failedReason) {
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status: 'failed', reason: failedReason })
      if (pkgInfo.kind === 'core-ui') uiFailed = true
      if (pkgInfo.id === 'piframe-activity-log') activityLogFailed = true
      if (pkgInfo.id === 'piframe-navigation') navigationFailed = true
      log(`[FAIL] ${pkgInfo.name}@${pkgInfo.version}: ${failedReason}`)
    } else {
      const status = dryRun ? 'verified' : 'published'
      const reason = dryRun ? 'Passed typecheck, tests, build, and pack check' : 'Published to npm'
      results.push({ name: pkgInfo.name, version: pkgInfo.version, status, reason })
      log(`[ OK ] ${pkgInfo.name}@${pkgInfo.version} (${status})`)
    }
  }

  return {
    ok: results.every((r) => r.status !== 'failed'),
    results
  }
}

export function formatSummaryMarkdown(results, { dryRun = false } = {}) {
  const heading = dryRun ? '## npm Package Verification (Dry Run)' : '## npm Package Publish Summary'
  if (results.length === 0) {
    return `${heading}\n\nNo packages matched the selection.\n`
  }
  const rows = [
    '| Package | Version | Status | Details |',
    '| --- | --- | --- | --- |',
    ...results.map((r) => {
      const detail = String(r.reason ?? '').split('\n')[0].replaceAll('|', '\\|')
      return `| \`${r.name}\` | \`${r.version}\` | **${r.status}** | ${detail} |`
    })
  ]
  return `${heading}\n\n${rows.join('\n')}\n`
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    skipInstall: false,
    provenance: Boolean(process.env.GITHUB_ACTIONS),
    only: [],
    changedFilesPath: null
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--skip-install') {
      opts.skipInstall = true
    } else if (arg === '--provenance') {
      opts.provenance = true
    } else if (arg === '--no-provenance') {
      opts.provenance = false
    } else if (arg === '--package' || arg === '-p') {
      const next = argv[++i] ?? ''
      opts.only.push(...next.split(',').map((s) => s.trim()).filter(Boolean))
    } else if (arg === '--changed-files') {
      opts.changedFilesPath = argv[++i] ?? null
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

async function main() {
  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const opts = parseCliArgs(process.argv.slice(2))
  const allPackages = discoverPackages(repoRoot)

  let changedFiles
  if (opts.changedFilesPath) {
    changedFiles = readFileSync(opts.changedFilesPath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  }

  const selected = filterPackages(allPackages, {
    only: opts.only.length > 0 ? opts.only : undefined,
    changedFiles
  })

  if (selected.length === 0) {
    console.log('No packages affected; nothing to do.')
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatSummaryMarkdown([], { dryRun: opts.dryRun }))
    }
    return
  }

  const report = await runPublishPlan(selected, {
    dryRun: opts.dryRun,
    provenance: opts.provenance,
    skipInstall: opts.skipInstall,
    log: (line) => console.log(line)
  })

  const summary = formatSummaryMarkdown(report.results, { dryRun: opts.dryRun })
  console.log('\n' + summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  }

  if (!report.ok) {
    process.exitCode = 1
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
