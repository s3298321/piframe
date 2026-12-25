/**
 * Unit tests for the main-process AppUpdater controller:
 * - Corrupt updates.json fallback (no throw, automatic=false, no network call)
 * - Opt-in automatic persistence and check cadence
 * - Manual vs automatic error handling
 * - Active-work blocker (blocked state without download or quit)
 * - Download verification failure cleanup (.part removed)
 * - Full install -> ready -> quit -> runPendingInstall swap lifecycle
 * - Startup settlement of result.json and debris cleanup
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Release } from '@shared/updates/release'
import { RELEASE_ASSET } from '@shared/updates/release'
import { createAppUpdater, type AppUpdaterDeps } from '../../src/main/updates'
import { backupPathFor, UpdateInstallError } from '../../src/main/update-install'

const DIGEST = 'c'.repeat(64)

function sampleFeed(version = '0.2.0'): unknown[] {
  return [
    {
      tag_name: `v${version}`,
      draft: false,
      prerelease: false,
      html_url: `https://github.com/s3298321/piframe/releases/tag/v${version}`,
      assets: [
        {
          name: RELEASE_ASSET,
          size: 4096,
          browser_download_url: `https://github.com/s3298321/piframe/releases/download/v${version}/${RELEASE_ASSET}`,
          digest: `sha256:${DIGEST}`
        }
      ]
    }
  ]
}

describe('AppUpdater controller', () => {
  const dirs: string[] = []

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  function setup(overrides: Partial<AppUpdaterDeps> = {}) {
    const homeDir = makeTempDir('piframe-home-')
    const appsDir = makeTempDir('piframe-apps-')
    const bundle = join(appsDir, 'piframe.app')
    mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
    const exePath = join(bundle, 'Contents', 'MacOS', 'piframe')

    const fetchFeed =
      overrides.fetchFeed ?? vi.fn(async () => ({ status: 200, body: sampleFeed('0.2.0') }))
    const downloadAsset = vi.fn(async (_found: Release, file: string, onProgress: (received: number, total: number) => void) => {
      onProgress(2048, 4096)
      writeFileSync(file, 'fake-dmg')
    })
    const bundleIdentity = vi.fn(async () => ({
      bundleId: 'dev.piframe.app',
      version: '0.1.0',
      teamId: null
    }))
    const stageUpdate = vi.fn(async () => join(appsDir, '.piframe-0.2.0.app'))
    const spawnHelper = vi.fn()
    const quit = vi.fn()
    const whyNotNow = vi.fn(async () => null as string | null)
    const onChanged = vi.fn()

    const updater = createAppUpdater({
      getCurrentVersion: () => '0.1.0',
      getExePath: () => exePath,
      isPackaged: () => true,
      isDev: () => false,
      getPiframeHomeDir: () => homeDir,
      getEnv: () => ({}),
      fetchFeed,
      downloadAsset,
      bundleIdentity,
      stageUpdate,
      spawnHelper,
      quit,
      whyNotNow,
      onResume: () => () => {},
      ...overrides
    })

    updater.onChanged(onChanged)
    return {
      homeDir,
      appsDir,
      bundle,
      updater,
      fetchFeed,
      downloadAsset,
      bundleIdentity,
      stageUpdate,
      spawnHelper,
      quit,
      whyNotNow,
      onChanged
    }
  }

  it('defaults automatic=false on corrupt updates.json without throwing or calling GitHub', () => {
    const { homeDir, updater, fetchFeed } = setup()
    writeFileSync(join(homeDir, 'updates.json'), '{not-valid-json', 'utf8')

    updater.start()
    expect(updater.getInfo().automatic).toBe(false)
    expect(updater.getInfo().status).toEqual({ state: 'idle' })
    expect(fetchFeed).not.toHaveBeenCalled()
    updater.dispose()
  })

  it('persists automatic setting atomically and triggers a check when enabled', async () => {
    const { homeDir, updater, fetchFeed } = setup()
    updater.start()

    const info = updater.setAutomatic(true)
    expect(info.automatic).toBe(true)
    expect(JSON.parse(readFileSync(join(homeDir, 'updates.json'), 'utf8'))).toEqual({
      automatic: true
    })

    // Wait for triggered automatic check to settle
    await vi.waitFor(() => {
      expect(updater.getInfo().status).toMatchObject({ state: 'available', version: '0.2.0' })
    })
    expect(fetchFeed).toHaveBeenCalledTimes(1)

    updater.setAutomatic(false)
    expect(JSON.parse(readFileSync(join(homeDir, 'updates.json'), 'utf8'))).toEqual({
      automatic: false
    })
    updater.dispose()
  })

  it('reports manual check failures cleanly while automatic checks stay quiet on network errors', async () => {
    const fetchFeed = vi.fn(async (): Promise<{ status: number; body: unknown }> => {
      throw new Error('ECONNRESET')
    })
    const { updater } = setup({ fetchFeed })
    updater.start()

    await updater.check(false)
    expect(updater.getInfo().status).toEqual({ state: 'idle' })

    await updater.check(true)
    expect(updater.getInfo().status).toEqual({
      state: 'error',
      message: 'Could not reach GitHub to check for updates.'
    })

    fetchFeed.mockResolvedValueOnce({ status: 429, body: null })
    await updater.check(true)
    expect(updater.getInfo().status).toEqual({
      state: 'error',
      message: 'GitHub asked to wait before checking again. Try later.'
    })

    fetchFeed.mockResolvedValueOnce({ status: 404, body: null })
    await updater.check(true)
    expect(updater.getInfo().status).toEqual({ state: 'current' })
    updater.dispose()
  })

  it('blocks install up front when active work is running without downloading or quitting', async () => {
    const { updater, downloadAsset, quit } = setup({
      whyNotNow: vi.fn(async () => 'A chat response is still running. Wait for it to finish, then install the update.')
    })
    updater.start()
    await updater.check(true)
    expect(updater.getInfo().status).toMatchObject({ state: 'available', version: '0.2.0', installable: true })

    await updater.install()
    expect(updater.getInfo().status).toMatchObject({
      state: 'blocked',
      version: '0.2.0',
      reason: 'A chat response is still running. Wait for it to finish, then install the update.'
    })
    expect(downloadAsset).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    updater.dispose()
  })

  it('cleans up downloaded DMG and surfaces error when staging or download fails', async () => {
    const { homeDir, updater, quit } = setup({
      stageUpdate: vi.fn(async () => {
        throw new UpdateInstallError('signature', "The new version's signature does not cover what was downloaded.")
      })
    })
    updater.start()
    await updater.check(true)

    await updater.install()
    expect(updater.getInfo().status).toEqual({
      state: 'error',
      version: '0.2.0',
      notesUrl: 'https://github.com/s3298321/piframe/releases/tag/v0.2.0',
      message: "The new version's signature does not cover what was downloaded."
    })
    expect(existsSync(join(homeDir, 'updates', 'piframe-0.2.0.dmg'))).toBe(false)
    expect(quit).not.toHaveBeenCalled()
    updater.dispose()
  })

  it('downloads, stages, quits, and spawns helper on will-quit', async () => {
    const { homeDir, bundle, appsDir, updater, quit, spawnHelper } = setup()
    updater.start()
    await updater.check(true)

    await updater.install()
    expect(updater.getInfo().status).toEqual({ state: 'ready', version: '0.2.0' })
    expect(quit).toHaveBeenCalledTimes(1)
    expect(existsSync(join(homeDir, 'updates', 'piframe-0.2.0.dmg'))).toBe(false)

    updater.runPendingInstall()
    expect(spawnHelper).toHaveBeenCalledTimes(1)
    expect(spawnHelper).toHaveBeenCalledWith(
      expect.stringContaining('install.sh'),
      expect.objectContaining({
        target: bundle,
        staged: join(appsDir, '.piframe-0.2.0.app'),
        relaunch: true,
        version: '0.2.0'
      })
    )
    // Calling runPendingInstall again is a no-op because pending was cleared
    updater.runPendingInstall()
    expect(spawnHelper).toHaveBeenCalledTimes(1)
    updater.dispose()
  })

  it('settles failed prior install from result.json and cleans up backup/staged/dmg debris on start', () => {
    const { homeDir, appsDir, bundle, updater } = setup()
    const updatesDir = join(homeDir, 'updates')
    mkdirSync(updatesDir, { recursive: true })
    writeFileSync(
      join(updatesDir, 'result.json'),
      JSON.stringify({ ok: false, reason: 'move-refused', version: '0.2.0' }),
      'utf8'
    )
    writeFileSync(join(updatesDir, 'piframe-0.2.0.dmg.part'), 'partial', 'utf8')
    mkdirSync(backupPathFor(bundle), { recursive: true })
    mkdirSync(join(appsDir, '.piframe-0.2.0.app'), { recursive: true })

    updater.start()

    expect(existsSync(join(updatesDir, 'result.json'))).toBe(false)
    expect(existsSync(join(updatesDir, 'piframe-0.2.0.dmg.part'))).toBe(false)
    expect(existsSync(backupPathFor(bundle))).toBe(false)
    expect(existsSync(join(appsDir, '.piframe-0.2.0.app'))).toBe(false)
    expect(updater.getInfo().status).toEqual({
      state: 'error',
      version: '0.2.0',
      message:
        'macOS did not let piframe replace itself. Allow it under System Settings ▸ Privacy & Security ▸ App Management, or download the new version.'
    })
    updater.dispose()
  })
})
