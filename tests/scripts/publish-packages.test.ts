import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildPublishArgs,
  chooseInstallArgs,
  collectRequiredPackEntries,
  discoverPackages,
  filterPackages,
  formatSummaryMarkdown,
  parseNpmViewPublished,
  runPublishPlan,
  validatePackageForPublish,
  validatePackedFiles
} from '../../scripts/publish-packages.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'piframe-pub-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('discoverPackages & repo package contracts', () => {
  it('discovers core packages first followed by all 16 extensions in alphabetical order', () => {
    const packages = discoverPackages(REPO_ROOT)
    expect(packages.length).toBe(19)
    expect(packages[0].name).toBe('@piframe/ui')
    expect(packages[0].kind).toBe('core-ui')
    expect(packages[0].needsInstall).toBe(false)
    expect(packages[1].name).toBe('@piframe/activity-log')
    expect(packages[1].kind).toBe('core-lib')
    expect(packages[1].needsInstall).toBe(false)
    expect(packages[2].name).toBe('@piframe/navigation')
    expect(packages[2].kind).toBe('core-lib')
    expect(packages[2].needsInstall).toBe(false)

    const extensionNames = packages.slice(3).map((p) => p.name)
    expect(extensionNames).toHaveLength(16)
    expect(extensionNames).toEqual([...extensionNames].sort())
    expect(extensionNames).toContain('piframe-calendar')
    expect(extensionNames).toContain('piframe-diet')
    expect(extensionNames).toContain('piframe-financials')
    expect(extensionNames).toContain('piframe-gym')
    expect(extensionNames).toContain('piframe-markdown')
    expect(extensionNames).toContain('piframe-organizer')
    expect(extensionNames).toContain('piframe-spaces')
    expect(extensionNames).not.toContain('piframe-awareness')
  })

  it('validates publish metadata for every package in this repository', () => {
    const packages = discoverPackages(REPO_ROOT)
    for (const pkgInfo of packages) {
      const result = validatePackageForPublish(pkgInfo)
      expect(result, `${pkgInfo.name} validation errors: ${result.errors.join('; ')}`).toEqual({
        ok: true,
        errors: []
      })
    }
  })

  it('rejects private packages, missing repository directory, or missing prepack on built packages', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'index.ts'), 'export default {}')
    const result = validatePackageForPublish({
      id: 'bad-ext',
      name: 'bad-ext',
      version: '0.1.0',
      relDir: 'extensions/bad-ext',
      dir,
      kind: 'extension',
      needsInstall: true,
      usesUi: false,
      pkg: {
        name: 'bad-ext',
        version: '0.1.0',
        private: true,
        files: ['index.ts', 'missing-file.txt'],
        scripts: { build: 'vite build' },
        dependencies: { leftpad: '1.0.0' }
      }
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/private/)
    expect(result.errors.join('\n')).toMatch(/license/)
    expect(result.errors.join('\n')).toMatch(/repository/)
    expect(result.errors.join('\n')).toMatch(/publishConfig/)
    expect(result.errors.join('\n')).toMatch(/prepack/)
    expect(result.errors.join('\n')).toMatch(/missing-file\.txt/)
    expect(result.errors.join('\n')).toMatch(/dependencies/)
  })
})

describe('filterPackages', () => {
  it('includes @piframe/ui and all UI-dependent extensions when packages/piframe-ui changes', () => {
    const packages = discoverPackages(REPO_ROOT)
    const selected = filterPackages(packages, {
      changedFiles: ['packages/piframe-ui/src/react/Button.tsx']
    })
    const names = selected.map((p) => p.name)
    expect(names[0]).toBe('@piframe/ui')
    expect(names).toContain('piframe-markdown')
    expect(names).not.toContain('@piframe/navigation')
  })

  it('orders @piframe/navigation before extensions using @piframe/navigation when packages/piframe-navigation changes', () => {
    const syntheticPackages = [
      {
        id: 'piframe-activity-log',
        name: '@piframe/activity-log',
        version: '0.1.0',
        relDir: 'packages/piframe-activity-log',
        dir: '/repo/packages/piframe-activity-log',
        kind: 'core-lib' as const,
        needsInstall: false,
        usesUi: false,
        usesActivityLog: false,
        usesNavigation: false,
        pkg: {}
      },
      {
        id: 'piframe-navigation',
        name: '@piframe/navigation',
        version: '0.1.0',
        relDir: 'packages/piframe-navigation',
        dir: '/repo/packages/piframe-navigation',
        kind: 'core-lib' as const,
        needsInstall: false,
        usesUi: false,
        usesActivityLog: false,
        usesNavigation: false,
        pkg: {}
      },
      {
        id: 'piframe-nav-consumer',
        name: 'piframe-nav-consumer',
        version: '0.1.0',
        relDir: 'extensions/piframe-nav-consumer',
        dir: '/repo/extensions/piframe-nav-consumer',
        kind: 'extension' as const,
        needsInstall: true,
        usesUi: false,
        usesActivityLog: false,
        usesNavigation: true,
        pkg: {}
      },
      {
        id: 'piframe-unrelated',
        name: 'piframe-unrelated',
        version: '0.1.0',
        relDir: 'extensions/piframe-unrelated',
        dir: '/repo/extensions/piframe-unrelated',
        kind: 'extension' as const,
        needsInstall: true,
        usesUi: false,
        usesActivityLog: true,
        usesNavigation: false,
        pkg: {}
      }
    ]
    const selected = filterPackages(syntheticPackages, {
      changedFiles: ['packages/piframe-navigation/src/bridge.ts']
    })
    expect(selected.map((p) => p.name)).toEqual(['@piframe/navigation', 'piframe-nav-consumer'])
  })

  it('includes only the touched extension when a single extension changes', () => {
    const packages = discoverPackages(REPO_ROOT)
    const selected = filterPackages(packages, {
      changedFiles: ['extensions/piframe-pdf/src/viewer.ts']
    })
    expect(selected.map((p) => p.name)).toEqual(['piframe-pdf'])
  })

  it('includes all packages when the publish workflow or script itself changes', () => {
    const packages = discoverPackages(REPO_ROOT)
    const selected = filterPackages(packages, {
      changedFiles: ['.github/workflows/publish-packages.yml']
    })
    expect(selected.length).toBe(19)
  })

  it('supports explicit --package filtering and rejects unknown package names', () => {
    const packages = discoverPackages(REPO_ROOT)
    const selected = filterPackages(packages, { only: ['piframe-pdf', '@piframe/ui'] })
    expect(selected.map((p) => p.name)).toEqual(['@piframe/ui', 'piframe-pdf'])

    expect(() => filterPackages(packages, { only: ['does-not-exist'] })).toThrow(/Unknown package/)
  })
})

describe('chooseInstallArgs', () => {
  it('uses npm ci when package-lock.json exists and matches package.json dependencies', () => {
    const dir = makeTempDir()
    const pkgJson = {
      name: 'demo',
      version: '0.1.0',
      devDependencies: { typescript: '^5.9.3' }
    }
    writeFileSync(
      join(dir, 'package-lock.json'),
      JSON.stringify({
        name: 'demo',
        version: '0.1.0',
        lockfileVersion: 3,
        packages: {
          '': {
            devDependencies: { typescript: '^5.9.3' }
          }
        }
      })
    )
    expect(chooseInstallArgs(dir, pkgJson)).toEqual(['ci', '--no-audit', '--no-fund'])
  })

  it('falls back to npm install --no-package-lock when lockfile is missing or out of sync', () => {
    const dir = makeTempDir()
    const pkgJson = {
      name: 'demo',
      version: '0.1.0',
      devDependencies: { '@piframe/ui': 'file:../../packages/piframe-ui', typescript: '^5.9.3' }
    }
    expect(chooseInstallArgs(dir, pkgJson)).toEqual([
      'install',
      '--no-audit',
      '--no-fund',
      '--no-package-lock'
    ])

    writeFileSync(
      join(dir, 'package-lock.json'),
      JSON.stringify({
        packages: {
          '': {
            devDependencies: { typescript: '^5.9.3' }
          }
        }
      })
    )
    expect(chooseInstallArgs(dir, pkgJson)).toEqual([
      'install',
      '--no-audit',
      '--no-fund',
      '--no-package-lock'
    ])
  })
})

describe('parseNpmViewPublished', () => {
  it('returns true when npm view finds the exact version', () => {
    expect(parseNpmViewPublished({ status: 0, stdout: '"0.1.0"\n', stderr: '' })).toBe(true)
  })

  it('returns false on npm E404 responses', () => {
    expect(
      parseNpmViewPublished({
        status: 1,
        stdout: '',
        stderr: 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/piframe-markdown'
      })
    ).toBe(false)
  })

  it('throws on transient network or auth errors instead of assuming unpublished', () => {
    expect(() =>
      parseNpmViewPublished({
        status: 1,
        stdout: '',
        stderr: 'npm error code ENOTFOUND\nnpm error request to https://registry.npmjs.org failed'
      })
    ).toThrow(/Failed to query npm registry/)
  })
})

describe('collectRequiredPackEntries & validatePackedFiles', () => {
  it('extracts exports, pi.extensions, and all piframe manifest entries and detects missing files', () => {
    const pkg = {
      exports: {
        './styles.css': './dist/styles/styles.css',
        './react': {
          types: './dist/react/index.d.ts',
          import: './dist/react/index.js'
        }
      },
      pi: { extensions: ['./index.ts'] },
      piframe: {
        main: './dist/piframe/main.mjs',
        fileHandlers: [{ entry: './dist/piframe/editor.mjs' }],
        workspaces: [{ entry: './dist/piframe/workspace.mjs', icon: './resources/icon.svg' }],
        chatBlocks: [{ entry: './dist/piframe/block.mjs' }],
        settingsTabs: [{ entry: './dist/piframe/settings.mjs', icon: './resources/tab.svg' }],
        titleBarItems: [{ entry: './dist/piframe/titlebar.mjs' }],
        fileLayer: { promptEntry: './dist/piframe/prompt.mjs' }
      }
    }
    const required = collectRequiredPackEntries(pkg)
    expect(required).toEqual([
      'dist/styles/styles.css',
      'dist/react/index.d.ts',
      'dist/react/index.js',
      'index.ts',
      'dist/piframe/main.mjs',
      'dist/piframe/editor.mjs',
      'dist/piframe/workspace.mjs',
      'resources/icon.svg',
      'dist/piframe/block.mjs',
      'dist/piframe/settings.mjs',
      'resources/tab.svg',
      'dist/piframe/titlebar.mjs',
      'dist/piframe/prompt.mjs'
    ])

    const missing = validatePackedFiles(pkg, ['index.ts', 'dist/piframe/main.mjs'])
    expect(missing).toContain('dist/piframe/editor.mjs')
    expect(missing).not.toContain('index.ts')
  })
})

describe('buildPublishArgs', () => {
  it('includes --access public and optional --provenance and --dry-run', () => {
    expect(buildPublishArgs({ dryRun: false, provenance: true })).toEqual([
      'publish',
      '--access',
      'public',
      '--provenance'
    ])
    expect(buildPublishArgs({ dryRun: true, provenance: false })).toEqual([
      'publish',
      '--access',
      'public',
      '--dry-run'
    ])
  })
})

describe('runPublishPlan', () => {
  function makePackage(root: string, name: string, relDir: string, extra: Record<string, unknown> = {}) {
    const dir = join(root, relDir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.ts'), 'export default {}')
    const pkg = {
      name,
      version: '0.1.0',
      license: 'MIT',
      repository: {
        type: 'git',
        url: 'git+https://github.com/s3298321/piframe.git',
        directory: relDir
      },
      publishConfig: { access: 'public' },
      files: ['index.ts', 'dist/piframe/'],
      pi: { extensions: ['./index.ts'] },
      piframe: {
        apiVersion: 1,
        fileHandlers: [{ id: 'h', label: 'H', extensions: ['.x'], entry: './dist/piframe/h.mjs' }]
      },
      scripts: {
        build: 'vite build',
        prepack: 'npm run build',
        typecheck: 'tsc --noEmit',
        test: 'vitest run'
      },
      ...extra
    }
    return {
      id: name,
      name,
      version: String(pkg.version),
      relDir,
      dir,
      kind: (relDir.startsWith('packages/') ? 'core-ui' : 'extension') as 'core-ui' | 'extension',
      needsInstall: !relDir.startsWith('packages/'),
      usesUi: relDir.startsWith('extensions/'),
      pkg
    }
  }

  it('skips already-published packages and publishes unpublished ones in publish mode', async () => {
    const root = makeTempDir()
    const ui = makePackage(root, '@piframe/ui', 'packages/piframe-ui', {
      files: ['dist/'],
      pi: undefined,
      piframe: undefined,
      exports: { './core': { import: './dist/core/index.js', types: './dist/core/index.d.ts' } }
    })
    const extA = makePackage(root, 'piframe-alpha', 'extensions/piframe-alpha')
    const extB = makePackage(root, 'piframe-beta', 'extensions/piframe-beta')

    const commands: Array<{ cwd: string; args: string[] }> = []
    const exec = (cmd: string, args: string[], cwd: string) => {
      commands.push({ cwd, args: [cmd, ...args] })
      if (args[0] === 'view') {
        if (args[1] === '@piframe/ui@0.1.0') {
          return { status: 0, stdout: '"0.1.0"\n', stderr: '' }
        }
        return { status: 1, stdout: '', stderr: 'npm error code E404' }
      }
      if (args[0] === 'pack') {
        return {
          status: 0,
          stdout: JSON.stringify([{ files: [{ path: 'index.ts' }, { path: 'dist/piframe/h.mjs' }] }]),
          stderr: ''
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const report = await runPublishPlan([ui, extA, extB], {
      dryRun: false,
      provenance: true,
      skipInstall: true,
      exec
    })

    expect(report.ok).toBe(true)
    expect(report.results.map((r) => [r.name, r.status])).toEqual([
      ['@piframe/ui', 'skipped'],
      ['piframe-alpha', 'published'],
      ['piframe-beta', 'published']
    ])
    const publishCalls = commands.filter((c) => c.args[1] === 'publish')
    expect(publishCalls).toHaveLength(2)
    expect(publishCalls[0].args).toEqual(['npm', 'publish', '--access', 'public', '--provenance'])
  })

  it('verifies all selected packages without calling npm publish in dry-run mode', async () => {
    const root = makeTempDir()
    const extA = makePackage(root, 'piframe-alpha', 'extensions/piframe-alpha')
    const calls: string[][] = []
    const exec = (cmd: string, args: string[]) => {
      calls.push([cmd, ...args])
      if (args[0] === 'pack') {
        return {
          status: 0,
          stdout: JSON.stringify([{ files: [{ path: 'index.ts' }, { path: 'dist/piframe/h.mjs' }] }]),
          stderr: ''
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const report = await runPublishPlan([extA], {
      dryRun: true,
      provenance: false,
      skipInstall: true,
      exec
    })

    expect(report.ok).toBe(true)
    expect(report.results[0].status).toBe('verified')
    expect(calls.some((c) => c[1] === 'publish')).toBe(false)
    expect(calls.some((c) => c[1] === 'view')).toBe(false)

    // build must run before test so extensions whose tests inspect dist/ artifacts pass on clean checkouts
    const runScripts = calls.filter((c) => c[1] === 'run').map((c) => c[2])
    expect(runScripts).toEqual(['typecheck', 'build', 'test'])
  })

  it('continues publishing independent extensions when one extension fails, and formats summary', async () => {
    const root = makeTempDir()
    const extA = makePackage(root, 'piframe-alpha', 'extensions/piframe-alpha')
    const extB = makePackage(root, 'piframe-beta', 'extensions/piframe-beta')

    const exec = (_cmd: string, args: string[], cwd: string) => {
      if (args[0] === 'view') {
        return { status: 1, stdout: '', stderr: 'npm error code E404' }
      }
      if (args[0] === 'run' && args[1] === 'test' && cwd.endsWith('piframe-alpha')) {
        return { status: 1, stdout: '', stderr: 'test failed' }
      }
      if (args[0] === 'pack') {
        return {
          status: 0,
          stdout: JSON.stringify([{ files: [{ path: 'index.ts' }, { path: 'dist/piframe/h.mjs' }] }]),
          stderr: ''
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const report = await runPublishPlan([extA, extB], {
      dryRun: false,
      provenance: true,
      skipInstall: true,
      exec
    })

    expect(report.ok).toBe(false)
    expect(report.results.map((r) => [r.name, r.status])).toEqual([
      ['piframe-alpha', 'failed'],
      ['piframe-beta', 'published']
    ])

    const md = formatSummaryMarkdown(report.results, { dryRun: false })
    expect(md).toContain('piframe-alpha')
    expect(md).toContain('failed')
    expect(md).toContain('piframe-beta')
    expect(md).toContain('published')
  })

  it('retries npm publish on E429 rate-limit responses and honors backoff delays', async () => {
    const root = makeTempDir()
    const extA = makePackage(root, 'piframe-alpha', 'extensions/piframe-alpha')
    let publishAttempts = 0
    const sleeps: number[] = []
    const exec = (_cmd: string, args: string[]) => {
      if (args[0] === 'view') {
        return { status: 1, stdout: '', stderr: 'npm error code E404' }
      }
      if (args[0] === 'pack') {
        return {
          status: 0,
          stdout: JSON.stringify([{ files: [{ path: 'index.ts' }, { path: 'dist/piframe/h.mjs' }] }]),
          stderr: ''
        }
      }
      if (args[0] === 'publish') {
        publishAttempts += 1
        if (publishAttempts < 2) {
          return { status: 1, stdout: '', stderr: 'npm error code E429\nnpm error 429 Too Many Requests' }
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const report = await runPublishPlan([extA], {
      dryRun: false,
      provenance: true,
      skipInstall: true,
      exec,
      retryDelaysMs: [100, 200],
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    expect(report.ok).toBe(true)
    expect(publishAttempts).toBe(2)
    expect(sleeps).toEqual([100])
  })

  it('blocks extensions using @piframe/navigation when @piframe/navigation fails', async () => {
    const root = makeTempDir()
    const navPkg = {
      ...makePackage(root, '@piframe/navigation', 'packages/piframe-navigation', {
        files: ['dist/'],
        pi: undefined,
        piframe: undefined,
        exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' } }
      }),
      id: 'piframe-navigation',
      kind: 'core-lib' as const,
      needsInstall: false,
      usesUi: false,
      usesActivityLog: false,
      usesNavigation: false
    }
    const consumer = {
      ...makePackage(root, 'piframe-nav-consumer', 'extensions/piframe-nav-consumer'),
      usesUi: false,
      usesNavigation: true
    }
    const independent = {
      ...makePackage(root, 'piframe-independent', 'extensions/piframe-independent'),
      usesUi: false,
      usesNavigation: false
    }

    const exec = (_cmd: string, args: string[], cwd: string) => {
      if (args[0] === 'run' && args[1] === 'test' && cwd.endsWith('piframe-navigation')) {
        return { status: 1, stdout: '', stderr: 'nav test failed' }
      }
      if (args[0] === 'pack') {
        return {
          status: 0,
          stdout: JSON.stringify([{ files: [{ path: 'index.ts' }, { path: 'dist/piframe/h.mjs' }] }]),
          stderr: ''
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const report = await runPublishPlan([navPkg, consumer, independent], {
      dryRun: true,
      provenance: false,
      skipInstall: true,
      exec
    })

    expect(report.ok).toBe(false)
    expect(report.results.map((r) => [r.name, r.status])).toEqual([
      ['@piframe/navigation', 'failed'],
      ['piframe-nav-consumer', 'failed'],
      ['piframe-independent', 'verified']
    ])
    expect(report.results[1].reason).toContain('@piframe/navigation')
  })
})
