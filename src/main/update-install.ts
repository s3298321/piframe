/**
 * The disk half of a macOS app update: mount the downloaded DMG read-only,
 * copy `piframe.app` beside the running bundle, verify its bundle ID, version,
 * signature, and Team ID continuity, and write the `/bin/sh` helper that swaps
 * the bundles once the app exits.
 *
 * Keeps zero Electron imports so tests/main/update-install.test.ts can exercise
 * real disk images directly. Every system binary uses an absolute path so
 * Finder-launched apps are immune to launchd's minimal PATH.
 */
import { execFile } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The app bundle inside every release DMG, regardless of what the running copy is named. */
export const APP_BUNDLE_NAME = 'piframe.app'

export interface BundleIdentity {
  bundleId: string
  version: string
  /** The Developer ID team that signed it; null for an ad-hoc signature. */
  teamId: string | null
}

export class UpdateInstallError extends Error {
  constructor(
    readonly code: 'mount' | 'contents' | 'identity' | 'version' | 'signature' | 'team' | 'copy',
    message: string
  ) {
    super(message)
  }
}

/** Hidden sibling staging path so the final swap is two atomic renames on the same volume. */
export function stagedPathFor(target: string, version: string): string {
  return join(dirname(target), `.piframe-${version}.app`)
}

/** Backup path holding the previous bundle during the swap until next launch cleans it up. */
export function backupPathFor(target: string): string {
  return join(dirname(target), '.piframe-previous.app')
}

/**
 * Checks whether this process can replace `bundle`: renaming a directory needs
 * write access to both its parent directory and the bundle directory itself.
 */
export function canReplace(bundle: string): boolean {
  try {
    accessSync(dirname(bundle), constants.W_OK)
    accessSync(bundle, constants.W_OK)
    return true
  } catch {
    return false
  }
}

async function plistValue(bundle: string, key: string): Promise<string> {
  const { stdout } = await run('/usr/bin/plutil', [
    '-extract',
    key,
    'raw',
    '-o',
    '-',
    join(bundle, 'Contents', 'Info.plist')
  ])
  return stdout.trim()
}

/** Reads bundle identifier, short version string, and TeamIdentifier from a macOS bundle. */
export async function bundleIdentity(bundle: string): Promise<BundleIdentity> {
  const [bundleId, version] = await Promise.all([
    plistValue(bundle, 'CFBundleIdentifier'),
    plistValue(bundle, 'CFBundleShortVersionString')
  ])
  let teamId: string | null = null
  try {
    // codesign writes signature details to stderr.
    const { stderr } = await run('/usr/bin/codesign', ['-dv', '--verbose=2', bundle])
    const found = /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1]?.trim()
    teamId = found && found !== 'not set' ? found : null
  } catch {
    teamId = null
  }
  return { bundleId, version, teamId }
}

async function detach(mountpoint: string): Promise<void> {
  try {
    await run('/usr/bin/hdiutil', ['detach', mountpoint, '-quiet'])
  } catch {
    await run('/usr/bin/hdiutil', ['detach', mountpoint, '-force', '-quiet']).catch(() => undefined)
  }
}

/**
 * Copies `piframe.app` out of `dmg` beside `target` and validates identity, version,
 * code signature, and Team ID continuity. Cleans up completely on any failure.
 */
export async function stageUpdate(
  dmg: string,
  target: string,
  expect: BundleIdentity
): Promise<string> {
  const staged = stagedPathFor(target, expect.version)
  rmSync(staged, { recursive: true, force: true })
  const mountpoint = mkdtempSync(join(tmpdir(), 'piframe-update-'))
  try {
    try {
      await run('/usr/bin/hdiutil', [
        'attach',
        dmg,
        '-nobrowse',
        '-readonly',
        '-noautoopen',
        '-mountpoint',
        mountpoint,
        '-quiet'
      ])
    } catch (error) {
      throw new UpdateInstallError(
        'mount',
        `The downloaded disk image would not open: ${(error as Error).message.split('\n')[0]}`
      )
    }
    try {
      const source = join(mountpoint, APP_BUNDLE_NAME)
      // Use lstatSync so a symlink named piframe.app inside the DMG is rejected.
      if (!existsSync(source) || !lstatSync(source).isDirectory()) {
        throw new UpdateInstallError('contents', `The disk image has no ${APP_BUNDLE_NAME}.`)
      }
      try {
        await run('/usr/bin/ditto', [source, staged])
      } catch (error) {
        throw new UpdateInstallError(
          'copy',
          `The new version could not be copied next to this one: ${(error as Error).message.split('\n')[0]}`
        )
      }
    } finally {
      await detach(mountpoint)
    }

    const found = await bundleIdentity(staged)
    if (found.bundleId !== expect.bundleId) {
      throw new UpdateInstallError(
        'identity',
        `The download is ${found.bundleId}, not ${expect.bundleId}.`
      )
    }
    if (found.version !== expect.version) {
      throw new UpdateInstallError(
        'version',
        `The download is version ${found.version}, not ${expect.version}.`
      )
    }
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged])
    } catch {
      throw new UpdateInstallError(
        'signature',
        "The new version's signature does not cover what was downloaded."
      )
    }
    // Once signed by an Apple Developer Team ID, an ad-hoc build cannot replace it.
    if (expect.teamId && found.teamId !== expect.teamId) {
      throw new UpdateInstallError(
        'team',
        'The new version is not signed by the developer who signed this one.'
      )
    }
    return staged
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  } finally {
    rmSync(mountpoint, { recursive: true, force: true })
  }
}

/**
 * Detached `/bin/sh` helper invoked on `will-quit`. Waits for the app PID to exit,
 * swaps `target` -> `backup` and `staged` -> `target` (rolling back if the second
 * move fails), records `result.json`, and optionally reopens `target`.
 */
export const HELPER_SCRIPT = `#!/bin/sh
# piframe update helper. Written by the app, run once after it quits.
pid="$1"; target="$2"; staged="$3"; backup="$4"; result="$5"; relaunch="$6"; version="$7"; tries="\${8:-300}"
report() { printf '{"ok":%s,"reason":"%s","version":"%s"}\\n' "$1" "$2" "$version" > "$result"; }
reopen() { if [ "$relaunch" = 1 ]; then /usr/bin/open "$target"; fi; }
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt "$tries" ]; then report false still-running; exit 1; fi
  /bin/sleep 0.2
done
/bin/rm -rf "$backup"
if ! /bin/mv "$target" "$backup" 2>/dev/null; then
  report false move-refused; reopen; exit 1
fi
if ! /bin/mv "$staged" "$target" 2>/dev/null; then
  /bin/mv "$backup" "$target"
  report false move-refused; reopen; exit 1
fi
report true installed
reopen
exit 0
`

export interface HelperResult {
  ok: boolean
  reason: 'installed' | 'still-running' | 'move-refused' | string
  version: string
}

/** Writes the executable swap helper script into `dir` and returns its path. */
export function writeHelper(dir: string): string {
  const path = join(dir, 'install.sh')
  writeFileSync(path, HELPER_SCRIPT, { mode: 0o700 })
  return path
}

/** Formats positional arguments for `/bin/sh` running `HELPER_SCRIPT`. */
export function helperArgs(
  script: string,
  options: {
    pid: number
    target: string
    staged: string
    result: string
    relaunch: boolean
    version: string
    tries?: number
  }
): string[] {
  return [
    script,
    String(options.pid),
    options.target,
    options.staged,
    backupPathFor(options.target),
    options.result,
    options.relaunch ? '1' : '0',
    options.version,
    String(options.tries ?? 300)
  ]
}
