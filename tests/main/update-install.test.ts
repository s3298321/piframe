/**
 * Tests for the macOS disk half of an app update: path helpers, permissions,
 * swap script generation, and (opt-in via PIFRAME_TEST_UPDATE=1) real DMG
 * staging and bundle swap against real hdiutil/codesign/ditto binaries.
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  APP_BUNDLE_NAME,
  backupPathFor,
  bundleIdentity,
  canReplace,
  HELPER_SCRIPT,
  helperArgs,
  stagedPathFor,
  stageUpdate,
  UpdateInstallError,
  writeHelper
} from '../../src/main/update-install'

const BUNDLE_ID = 'dev.piframe.app'

describe('update-install helpers (unit)', () => {
  it('computes hidden sibling staging and backup paths beside the target bundle', () => {
    expect(APP_BUNDLE_NAME).toBe('piframe.app')
    expect(stagedPathFor('/Applications/piframe.app', '0.2.0')).toBe(
      '/Applications/.piframe-0.2.0.app'
    )
    expect(backupPathFor('/Applications/piframe.app')).toBe(
      '/Applications/.piframe-previous.app'
    )
  })

  it('writes an executable helper script with absolute macOS tool paths and rollback logic', () => {
    const dir = mkdtempSync(join(tmpdir(), 'piframe-helper-test-'))
    try {
      const scriptPath = writeHelper(dir)
      expect(scriptPath).toBe(join(dir, 'install.sh'))
      expect(readFileSync(scriptPath, 'utf8')).toBe(HELPER_SCRIPT)
      expect(statSync(scriptPath).mode & 0o777).toBe(0o700)
      expect(HELPER_SCRIPT).toContain('/bin/mv "$target" "$backup"')
      expect(HELPER_SCRIPT).toContain('/bin/mv "$staged" "$target"')
      expect(HELPER_SCRIPT).toContain('/bin/mv "$backup" "$target"')
      expect(HELPER_SCRIPT).toContain('/usr/bin/open "$target"')

      expect(
        helperArgs(scriptPath, {
          pid: 4242,
          target: '/Applications/piframe.app',
          staged: '/Applications/.piframe-0.2.0.app',
          result: '/tmp/result.json',
          relaunch: true,
          version: '0.2.0',
          tries: 50
        })
      ).toEqual([
        scriptPath,
        '4242',
        '/Applications/piframe.app',
        '/Applications/.piframe-0.2.0.app',
        '/Applications/.piframe-previous.app',
        '/tmp/result.json',
        '1',
        '0.2.0',
        '50'
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('checks write permission on both bundle and parent directory and exposes UpdateInstallError', () => {
    const dir = mkdtempSync(join(tmpdir(), 'piframe-canreplace-test-'))
    const bundle = join(dir, 'piframe.app')
    mkdirSync(bundle)
    try {
      expect(canReplace(bundle)).toBe(true)
      chmodSync(dir, 0o555)
      expect(canReplace(bundle)).toBe(false)
    } finally {
      chmodSync(dir, 0o755)
      rmSync(dir, { recursive: true, force: true })
    }

    const err = new UpdateInstallError('signature', 'Invalid signature')
    expect(err).toBeInstanceOf(Error)
    expect(err.code).toBe('signature')
    expect(err.message).toBe('Invalid signature')
  })
})

const enabled = Boolean(process.env['PIFRAME_TEST_UPDATE'])

let root = ''
let mainBin = ''

function makeApp(
  dir: string,
  version: string,
  options: { bundleId?: string; name?: string; sign?: boolean } = {}
): string {
  const appDir = join(dir, options.name ?? APP_BUNDLE_NAME)
  mkdirSync(join(appDir, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(appDir, 'Contents', 'Resources'), { recursive: true })
  writeFileSync(
    join(appDir, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${options.bundleId ?? BUNDLE_ID}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>piframe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`
  )
  execFileSync('/bin/cp', [mainBin, join(appDir, 'Contents', 'MacOS', 'piframe')])
  writeFileSync(join(appDir, 'Contents', 'Resources', 'app.txt'), `version ${version}\n`)
  if (options.sign !== false) {
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appDir], {
      stdio: 'ignore'
    })
  }
  return appDir
}

function makeDmg(name: string, fill: (dir: string) => void): string {
  const source = mkdtempSync(join(root, 'dmg-src-'))
  fill(source)
  symlinkSync('/Applications', join(source, 'Applications'))
  const dmg = join(root, `${name}.dmg`)
  execFileSync('/usr/bin/hdiutil', [
    'create',
    '-quiet',
    '-ov',
    '-format',
    'UDZO',
    '-volname',
    'piframe',
    '-srcfolder',
    source,
    dmg
  ])
  return dmg
}

function install(): { apps: string; target: string } {
  const apps = mkdtempSync(join(root, 'Applications-'))
  return { apps, target: makeApp(apps, '1.0.0') }
}

function versionOf(appDir: string): string {
  return readFileSync(join(appDir, 'Contents', 'Resources', 'app.txt'), 'utf8').trim()
}

async function runHelper(
  target: string,
  staged: string,
  options: { seconds?: number; tries?: number } = {}
): Promise<{ ok: boolean; reason: string; version: string }> {
  const dir = mkdtempSync(join(root, 'updates-'))
  const script = writeHelper(dir)
  const result = join(dir, 'result.json')
  const appProc = spawn('/bin/sleep', [String(options.seconds ?? 0.5)])
  const helper = spawn(
    '/bin/sh',
    helperArgs(script, {
      pid: appProc.pid!,
      target,
      staged,
      result,
      relaunch: false,
      version: '2.0.0',
      tries: options.tries ?? 50
    })
  )
  await new Promise((resolve) => helper.on('exit', resolve))
  appProc.kill()
  return JSON.parse(readFileSync(result, 'utf8')) as {
    ok: boolean
    reason: string
    version: string
  }
}

describe.skipIf(!enabled)('staging and swapping a real macOS DMG', () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'piframe-update-test-'))
    const c = join(root, 'main.c')
    writeFileSync(c, 'int main(void) { return 0; }\n')
    mainBin = join(root, 'main')
    execFileSync('cc', [c, '-o', mainBin])
  })

  afterAll(() => {
    if (root) {
      execFileSync('/bin/chmod', ['-R', 'u+w', root])
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('copies piframe.app out of the DMG beside target and verifies identity', async () => {
    const { apps, target } = install()
    const dmg = makeDmg('good', (dir) => makeApp(dir, '2.0.0'))
    const staged = await stageUpdate(dmg, target, {
      bundleId: BUNDLE_ID,
      version: '2.0.0',
      teamId: null
    })
    expect(staged).toBe(stagedPathFor(target, '2.0.0'))
    expect(staged.startsWith(apps)).toBe(true)
    expect(versionOf(staged)).toBe('version 2.0.0')
    expect(await bundleIdentity(staged)).toEqual({
      bundleId: BUNDLE_ID,
      version: '2.0.0',
      teamId: null
    })
    expect(versionOf(target)).toBe('version 1.0.0')
  }, 60_000)

  it('refuses wrong version, wrong bundleId, tampered, unsigned, or symlinked app and cleans up', async () => {
    const { target } = install()
    const cases: Array<[string, string, RegExp]> = [
      [makeDmg('older', (dir) => makeApp(dir, '1.5.0')), 'version', /version 1\.5\.0/],
      [
        makeDmg('other', (dir) => makeApp(dir, '2.0.0', { bundleId: 'com.example.other' })),
        'identity',
        /com\.example\.other/
      ],
      [
        makeDmg('tampered', (dir) => {
          const appDir = makeApp(dir, '2.0.0')
          writeFileSync(join(appDir, 'Contents', 'Resources', 'app.txt'), 'tampered\n')
        }),
        'signature',
        /signature/
      ],
      [makeDmg('unsigned', (dir) => makeApp(dir, '2.0.0', { sign: false })), 'signature', /signature/],
      [
        makeDmg('link', (dir) => {
          makeApp(dir, '2.0.0', { name: 'Elsewhere.app' })
          symlinkSync(join(dir, 'Elsewhere.app'), join(dir, APP_BUNDLE_NAME))
        }),
        'contents',
        /no piframe\.app/
      ]
    ]
    for (const [dmg, code, pattern] of cases) {
      const failure = await stageUpdate(dmg, target, {
        bundleId: BUNDLE_ID,
        version: '2.0.0',
        teamId: null
      }).then(
        () => null,
        (error: unknown) => error as { code: string; message: string }
      )
      expect(failure?.code, dmg).toBe(code)
      expect(failure?.message, dmg).toMatch(pattern)
      expect(existsSync(stagedPathFor(target, '2.0.0')), dmg).toBe(false)
    }
  }, 120_000)

  it('refuses an ad-hoc build in place of a team-signed bundle', async () => {
    const { target } = install()
    const dmg = makeDmg('adhoc', (dir) => makeApp(dir, '2.0.0'))
    await expect(
      stageUpdate(dmg, target, { bundleId: BUNDLE_ID, version: '2.0.0', teamId: 'ABCDE12345' })
    ).rejects.toMatchObject({ code: 'team' })
  }, 60_000)

  it('swaps in the staged bundle once the app exits, keeping backup until next launch', async () => {
    const { target } = install()
    const staged = makeApp(join(target, '..'), '2.0.0', { name: '.piframe-2.0.0.app' })
    const result = await runHelper(target, staged)
    expect(result).toEqual({ ok: true, reason: 'installed', version: '2.0.0' })
    expect(versionOf(target)).toBe('version 2.0.0')
    expect(versionOf(backupPathFor(target))).toBe('version 1.0.0')
    expect(existsSync(staged)).toBe(false)
  }, 30_000)

  it('rolls back to the old version if moving the new version in fails', async () => {
    const { target } = install()
    const result = await runHelper(target, join(target, '..', '.piframe-2.0.0.app'))
    expect(result).toMatchObject({ ok: false, reason: 'move-refused' })
    expect(versionOf(target)).toBe('version 1.0.0')
  }, 30_000)

  it('changes nothing when the app does not exit within tries', async () => {
    const { target } = install()
    const staged = makeApp(join(target, '..'), '2.0.0', { name: '.piframe-2.0.0.app' })
    const result = await runHelper(target, staged, { seconds: 5, tries: 3 })
    expect(result).toMatchObject({ ok: false, reason: 'still-running' })
    expect(versionOf(target)).toBe('version 1.0.0')
    expect(existsSync(staged)).toBe(true)
  }, 30_000)

  it.skipIf(!process.env['PIFRAME_TEST_UPDATE_DMG'])(
    'stages a real release DMG whose signature covers Electron and its helpers',
    async () => {
      const dmg = process.env['PIFRAME_TEST_UPDATE_DMG']!
      const mount = mkdtempSync(join(root, 'real-'))
      execFileSync('/usr/bin/hdiutil', [
        'attach',
        dmg,
        '-nobrowse',
        '-readonly',
        '-mountpoint',
        mount,
        '-quiet'
      ])
      let identity
      try {
        identity = await bundleIdentity(join(mount, APP_BUNDLE_NAME))
      } finally {
        execFileSync('/usr/bin/hdiutil', ['detach', mount, '-force', '-quiet'])
      }
      const { target } = install()
      const staged = await stageUpdate(dmg, target, identity)
      expect((await bundleIdentity(staged)).version).toBe(identity.version)
    },
    300_000
  )
})
