import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  findPreferredNpmExecutable,
  PiPackageService,
  resolveHostPath
} from '../../src/main/pi/packages'

function makeExecutable(filePath: string, content = '#!/bin/sh\nexit 0\n'): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  chmodSync(filePath, 0o755)
}

describe('pi/packages resolveHostPath & npm resolution', () => {
  let tempDir: string
  let sysDir: string
  let brewDir: string
  let nvmDir: string
  let homeDir: string
  let origPath: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-host-path-'))
    sysDir = path.join(tempDir, 'sys-bin')
    brewDir = path.join(tempDir, 'brew-bin')
    nvmDir = path.join(tempDir, 'nvm-bin')
    homeDir = path.join(tempDir, 'home')
    mkdirSync(sysDir, { recursive: true })
    mkdirSync(brewDir, { recursive: true })
    mkdirSync(nvmDir, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    origPath = process.env.PATH
  })

  afterEach(() => {
    if (origPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = origPath
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('does not short-circuit when common prefixes have npm and git but lack node', () => {
    // Reproduce macOS Finder launch where /opt/homebrew/bin/npm exists without
    // /opt/homebrew/bin/node, while node + npm live in the user shell PATH (e.g. nvm).
    makeExecutable(path.join(sysDir, 'git'))
    makeExecutable(path.join(brewDir, 'npm'), '#!/usr/bin/env node\nconsole.log("ok")\n')
    makeExecutable(path.join(brewDir, 'git'))
    makeExecutable(path.join(nvmDir, 'node'), '#!/bin/sh\necho "node-ran"\n')
    makeExecutable(path.join(nvmDir, 'npm'), '#!/bin/sh\necho "nvm-npm-ran"\n')

    const fakeShell = path.join(tempDir, 'fake-zsh')
    makeExecutable(
      fakeShell,
      `#!/bin/sh
# Simulate login shell (-lc) having nvm in PATH
if [ "$1" = "-lc" ]; then
  PATH="${nvmDir}:${brewDir}:${sysDir}"
  eval "$2"
  exit 0
fi
exit 1
`
    )

    const resolved = resolveHostPath({
      platform: 'darwin',
      currentPath: sysDir,
      shell: fakeShell,
      homeDir,
      commonPrefixes: [brewDir, sysDir],
      bypassCache: true
    })

    const segments = resolved.split(':')
    expect(segments).toContain(nvmDir)

    // Verify spawning brew's `#!/usr/bin/env node` npm actually resolves `node` under resolved PATH
    const run = spawnSync(path.join(brewDir, 'npm'), [], {
      encoding: 'utf8',
      env: { PATH: `${resolved}:/usr/bin:/bin` }
    })
    expect(run.status).toBe(0)
    expect(run.stdout.trim()).toBe('node-ran')
  })

  it('does not short-circuit when currentPath has npm and git but lacks node', () => {
    makeExecutable(path.join(sysDir, 'git'))
    makeExecutable(path.join(brewDir, 'npm'))
    makeExecutable(path.join(nvmDir, 'node'))
    makeExecutable(path.join(nvmDir, 'npm'))

    const fakeShell = path.join(tempDir, 'fake-zsh')
    makeExecutable(
      fakeShell,
      `#!/bin/sh
if [ "$1" = "-lc" ]; then
  PATH="${nvmDir}:${brewDir}:${sysDir}"
  eval "$2"
  exit 0
fi
exit 1
`
    )

    const resolved = resolveHostPath({
      platform: 'darwin',
      currentPath: `${brewDir}:${sysDir}`,
      shell: fakeShell,
      homeDir,
      commonPrefixes: [brewDir, sysDir],
      bypassCache: true
    })

    expect(resolved.split(':')).toContain(nvmDir)
  })

  it('falls back to interactive login shell (-ilc) and strips stdout noise when -lc lacks node', () => {
    makeExecutable(path.join(sysDir, 'git'))
    makeExecutable(path.join(brewDir, 'npm'))
    makeExecutable(path.join(nvmDir, 'node'))
    makeExecutable(path.join(nvmDir, 'npm'))

    const fakeShell = path.join(tempDir, 'fake-zsh')
    makeExecutable(
      fakeShell,
      `#!/bin/sh
if [ "$1" = "-lc" ]; then
  PATH="${brewDir}:${sysDir}"
  eval "$2"
  exit 0
fi
if [ "$1" = "-ilc" ]; then
  echo "Welcome to Oh My Zsh!"
  echo "Now using node v22.22.0"
  PATH="${nvmDir}:${brewDir}:${sysDir}"
  eval "$2"
  echo "trailing noise"
  exit 0
fi
exit 1
`
    )

    const resolved = resolveHostPath({
      platform: 'darwin',
      currentPath: sysDir,
      shell: fakeShell,
      homeDir,
      commonPrefixes: [brewDir, sysDir],
      bypassCache: true
    })

    const segments = resolved.split(':')
    expect(segments).toContain(nvmDir)
    expect(resolved).not.toContain('Welcome to Oh My Zsh!')
    expect(resolved).not.toContain('trailing noise')
  })

  it('discovers nvm default node version from home directory when shell probes omit node', () => {
    makeExecutable(path.join(sysDir, 'git'))
    makeExecutable(path.join(brewDir, 'npm'))

    const v18Bin = path.join(homeDir, '.nvm', 'versions', 'node', 'v18.10.0', 'bin')
    const v22Bin = path.join(homeDir, '.nvm', 'versions', 'node', 'v22.22.0', 'bin')
    makeExecutable(path.join(v18Bin, 'node'))
    makeExecutable(path.join(v18Bin, 'npm'))
    makeExecutable(path.join(v22Bin, 'node'))
    makeExecutable(path.join(v22Bin, 'npm'))
    mkdirSync(path.join(homeDir, '.nvm', 'alias'), { recursive: true })
    writeFileSync(path.join(homeDir, '.nvm', 'alias', 'default'), '22.22.0\n', 'utf8')

    const fakeShell = path.join(tempDir, 'fake-zsh')
    makeExecutable(
      fakeShell,
      `#!/bin/sh
PATH="${sysDir}"
eval "$2"
exit 0
`
    )

    const resolved = resolveHostPath({
      platform: 'darwin',
      currentPath: sysDir,
      shell: fakeShell,
      homeDir,
      commonPrefixes: [brewDir, sysDir],
      bypassCache: true
    })

    const segments = resolved.split(':')
    expect(segments).toContain(v22Bin)
    // Discovered node+npm dir should appear ahead of orphaned brewDir
    expect(segments.indexOf(v22Bin)).toBeLessThan(segments.indexOf(brewDir))
  })

  it('discovers highest semver nvm version when alias/default is absent', () => {
    makeExecutable(path.join(sysDir, 'git'))
    const v18Bin = path.join(homeDir, '.nvm', 'versions', 'node', 'v18.10.0', 'bin')
    const v22Bin = path.join(homeDir, '.nvm', 'versions', 'node', 'v22.22.0', 'bin')
    const v20Bin = path.join(homeDir, '.nvm', 'versions', 'node', 'v20.9.0', 'bin')
    makeExecutable(path.join(v18Bin, 'node'))
    makeExecutable(path.join(v18Bin, 'npm'))
    makeExecutable(path.join(v20Bin, 'node'))
    makeExecutable(path.join(v20Bin, 'npm'))
    makeExecutable(path.join(v22Bin, 'node'))
    makeExecutable(path.join(v22Bin, 'npm'))

    const fakeShell = path.join(tempDir, 'fake-zsh')
    makeExecutable(
      fakeShell,
      `#!/bin/sh
PATH="${sysDir}"
eval "$2"
exit 0
`
    )

    const resolved = resolveHostPath({
      platform: 'darwin',
      currentPath: sysDir,
      shell: fakeShell,
      homeDir,
      commonPrefixes: [brewDir, sysDir],
      bypassCache: true
    })

    const segments = resolved.split(':')
    expect(segments).toContain(v22Bin)
  })

  it('prefers an npm binary co-located with node over an earlier orphaned npm', () => {
    makeExecutable(path.join(brewDir, 'npm'))
    makeExecutable(path.join(nvmDir, 'node'))
    makeExecutable(path.join(nvmDir, 'npm'))

    const hostPath = `${brewDir}:${nvmDir}:${sysDir}`
    expect(findPreferredNpmExecutable(hostPath)).toBe(path.join(nvmDir, 'npm'))
  })

  it('preserves user-configured npmCommand in PiPackageService instead of overwriting it', () => {
    const projectDir = path.join(tempDir, 'project')
    const agentDir = path.join(tempDir, 'agent')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ npmCommand: ['pnpm'] }),
      'utf8'
    )

    const svc = new PiPackageService({
      cwd: projectDir,
      agentDir,
      projectTrusted: true
    })
    // Trigger internal ensureHostPath via remove('')? No, remove('') returns early before ensureHostPath.
    // Call install with untrusted project scope throws AFTER ensureHostPath:
    const untrustedSvc = new PiPackageService({
      cwd: projectDir,
      agentDir,
      projectTrusted: false
    })
    return expect(
      untrustedSvc.install('npm:some-pkg', 'project')
    ).rejects.toThrow(/Trust this project/).then(() => {
      expect(untrustedSvc.getSettingsManager().getNpmCommand()).toEqual(['pnpm'])
      expect(svc.getSettingsManager().getNpmCommand()).toEqual(['pnpm'])
    })
  })
})
