import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoverPiBinary, resetLoginShellPathCache } from '../../src/main/pi/discovery'

describe('pi/discovery (discoverPiBinary)', () => {
  let tempDir: string

  beforeEach(() => {
    resetLoginShellPathCache()
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-discover-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  function makeFakePi(dir: string, versionOutput = 'pi 1.10.0'): string {
    mkdirSync(dir, { recursive: true })
    const binPath = path.join(dir, 'pi')
    writeFileSync(binPath, `#!/bin/sh\necho "${versionOutput}"\n`, 'utf8')
    chmodSync(binPath, 0o755)
    return binPath
  }

  it('finds pi on process PATH and parses semver version', async () => {
    const binDir = path.join(tempDir, 'bin')
    const binPath = makeFakePi(binDir, '@earendil-works/pi-coding-agent v1.10.0')

    const res = await discoverPiBinary({
      env: { PATH: `${binDir}:/bin:/usr/bin` },
      homeDir: tempDir,
      probeLoginShellPath: async () => null
    })

    expect(res.status.installed).toBe(true)
    expect(res.status.binaryPath).toBe(binPath)
    expect(res.status.version).toBe('1.10.0')
    expect(res.status.source).toBe('path')
  })

  it('falls back to login shell PATH when Finder/Dock PATH does not contain pi', async () => {
    const shellBinDir = path.join(tempDir, 'nvm-bin')
    const binPath = makeFakePi(shellBinDir, '1.11.2')

    const res = await discoverPiBinary({
      env: { PATH: '/usr/bin:/bin' },
      homeDir: tempDir,
      probeLoginShellPath: async () => `${shellBinDir}:/usr/bin:/bin`
    })

    expect(res.status.installed).toBe(true)
    expect(res.status.binaryPath).toBe(binPath)
    expect(res.status.version).toBe('1.11.2')
    expect(res.status.source).toBe('login-shell')
    expect(res.resolvedPathEnv).toContain(shellBinDir)
  })

  it('uses explicit configuredPath override and reports error when missing', async () => {
    const customDir = path.join(tempDir, 'custom')
    const binPath = makeFakePi(customDir, '2.0.0')

    const okRes = await discoverPiBinary({
      configuredPath: binPath,
      env: { PATH: '/usr/bin:/bin' },
      homeDir: tempDir,
      probeLoginShellPath: async () => null
    })
    expect(okRes.status.installed).toBe(true)
    expect(okRes.status.source).toBe('configured')
    expect(okRes.status.version).toBe('2.0.0')

    const missingRes = await discoverPiBinary({
      configuredPath: path.join(tempDir, 'does-not-exist'),
      env: { PATH: '/usr/bin:/bin' },
      homeDir: tempDir,
      probeLoginShellPath: async () => null
    })
    expect(missingRes.status.installed).toBe(false)
    expect(missingRes.status.source).toBe('configured')
    expect(missingRes.status.error).toContain('not executable')
  })

  it('returns installed: false cleanly when pi is not present anywhere', async () => {
    const res = await discoverPiBinary({
      env: { PATH: '/nonexistent-dir' },
      homeDir: tempDir,
      probeLoginShellPath: async () => null,
      probeVersion: async () => ({ ok: false, version: null, error: 'not found' })
    })

    expect(res.status.installed).toBe(false)
  })
})
