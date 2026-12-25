/**
 * Tests for app update policy, semver comparison, and GitHub release feed parsing.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DOWNLOAD_PAGE,
  MAX_ASSET_BYTES,
  parseRelease,
  RELEASE_ASSET,
  RELEASE_REPO,
  releaseFeedUrl,
  selectRelease
} from '@shared/updates/release'
import {
  allowedUpdateUrl,
  CHECK_INTERVAL_MS,
  checkDue,
  installTarget,
  installTargetMessage,
  isLoopbackHost,
  isNewer,
  notWritable
} from '@shared/updates/policy'
import { compareVersions, parseVersion } from '@shared/updates/semver'

const DIGEST = 'a'.repeat(64)

function makeRelease(
  overrides: Record<string, unknown> = {},
  asset: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    tag_name: 'v0.2.0',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.2.0',
    body: 'What changed.',
    assets: [
      {
        name: 'latest-mac.yml',
        size: 400,
        browser_download_url:
          'https://github.com/s3298321/piframe/releases/download/v0.2.0/latest-mac.yml',
        digest: `sha256:${'b'.repeat(64)}`
      },
      {
        name: RELEASE_ASSET,
        size: 150_000_000,
        browser_download_url: `https://github.com/s3298321/piframe/releases/download/v0.2.0/${RELEASE_ASSET}`,
        digest: `sha256:${DIGEST}`,
        ...asset
      }
    ],
    ...overrides
  }
}

describe('semver', () => {
  it('parses and compares strict MAJOR.MINOR.PATCH versions', () => {
    expect(parseVersion('0.1.0')).toEqual([0, 1, 0])
    expect(parseVersion('12.34.56')).toEqual([12, 34, 56])
    expect(parseVersion('01.2.3')).toBeNull()
    expect(parseVersion('1.2')).toBeNull()
    expect(parseVersion('1.2.3-beta.1')).toBeNull()
    expect(parseVersion(123)).toBeNull()

    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('0.9.9', '0.10.0')).toBeLessThan(0)
    expect(() => compareVersions('bad', '0.1.0')).toThrow()
  })
})

describe('parseRelease and selectRelease', () => {
  it('reads the version, release notes page, and DMG asset with lowercase sha256 digest', () => {
    expect(parseRelease(makeRelease())).toEqual({
      version: '0.2.0',
      notesUrl: 'https://github.com/s3298321/piframe/releases/tag/v0.2.0',
      asset: {
        url: `https://github.com/s3298321/piframe/releases/download/v0.2.0/${RELEASE_ASSET}`,
        size: 150_000_000,
        sha256: DIGEST
      }
    })
    expect(parseRelease(makeRelease({}, { digest: `sha256:${'A'.repeat(64)}` }))?.asset.sha256).toBe(
      DIGEST
    )
  })

  it('refuses anything that is not a valid published piframe release', () => {
    const refused: Array<[string, unknown]> = [
      ['not an object', 'v0.2.0'],
      ['a draft', makeRelease({ draft: true })],
      ['a prerelease', makeRelease({ prerelease: true })],
      ['a tag without v prefix', makeRelease({ tag_name: '0.2.0' })],
      ['a two-part version', makeRelease({ tag_name: 'v1.2' })],
      ['a prerelease suffix', makeRelease({ tag_name: 'v1.2.0-beta.1' })],
      ['a non-app tag prefix', makeRelease({ tag_name: 'ext-v0.2.0' })],
      ['a page on another host', makeRelease({ html_url: 'https://evil.example/releases/tag/v0.2.0' })],
      [
        'a page of another repository',
        makeRelease({ html_url: 'https://github.com/someone/piframe/releases/tag/v0.2.0' })
      ],
      ['no assets', makeRelease({ assets: [] })],
      ['wrong asset name', makeRelease({}, { name: 'other-mac-arm64.dmg' })],
      ['no digest', makeRelease({}, { digest: undefined })],
      ['non-sha256 digest', makeRelease({}, { digest: `sha512:${DIGEST}` })],
      ['short digest', makeRelease({}, { digest: 'sha256:abc' })],
      ['download on another host', makeRelease({}, { browser_download_url: `https://evil.example/${RELEASE_ASSET}` })],
      ['download over http', makeRelease({}, { browser_download_url: `http://github.com/x/${RELEASE_ASSET}` })],
      ['missing size', makeRelease({}, { size: undefined })],
      ['zero size', makeRelease({}, { size: 0 })],
      ['oversized DMG', makeRelease({}, { size: MAX_ASSET_BYTES + 1 })],
      ['fractional size', makeRelease({}, { size: 1.5 })]
    ]
    for (const [label, raw] of refused) {
      expect(parseRelease(raw), label).toBeNull()
    }
    expect(parseRelease(makeRelease({}, { size: MAX_ASSET_BYTES }))).not.toBeNull()
  })

  it('selects the newest valid release from an array or a single test-feed object', () => {
    const ignored = makeRelease(
      { tag_name: 'ext-v0.9.0', html_url: 'https://github.com/s3298321/piframe/releases/tag/ext-v0.9.0' },
      { name: 'ext.zip', browser_download_url: 'https://github.com/s3298321/piframe/releases/download/ext-v0.9.0/ext.zip' }
    )
    const draft = makeRelease({ draft: true, tag_name: 'v0.3.0' })
    const older = makeRelease({
      tag_name: 'v0.1.0',
      html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.1.0'
    })
    const backport = makeRelease({
      tag_name: 'v0.1.5',
      html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.1.5'
    })
    expect(selectRelease([ignored, draft, backport, makeRelease(), older])?.version).toBe('0.2.0')
    expect(selectRelease([])).toBeNull()
    expect(selectRelease(makeRelease())?.version).toBe('0.2.0')
  })

  it('accepts a loopback test feed only when feedOrigin matches both notes and asset origin', () => {
    const local = makeRelease(
      { html_url: 'http://127.0.0.1:8123/releases/v0.2.0' },
      { browser_download_url: `http://127.0.0.1:8123/${RELEASE_ASSET}` }
    )
    expect(parseRelease(local)).toBeNull()
    expect(parseRelease(local, { feedOrigin: 'http://127.0.0.1:8123/' })?.asset.url).toBe(
      `http://127.0.0.1:8123/${RELEASE_ASSET}`
    )
    const mismatched = makeRelease(
      { html_url: 'http://127.0.0.1:8123/releases/v0.2.0' },
      { browser_download_url: `http://127.0.0.1:9999/${RELEASE_ASSET}` }
    )
    expect(parseRelease(mismatched, { feedOrigin: 'http://127.0.0.1:8123/' })).toBeNull()
  })

  it('points at s3298321/piframe releases feed and download page', () => {
    expect(RELEASE_REPO).toEqual({ owner: 's3298321', repo: 'piframe' })
    expect(RELEASE_ASSET).toBe('piframe-mac-arm64.dmg')
    expect(releaseFeedUrl()).toBe('https://api.github.com/repos/s3298321/piframe/releases?per_page=30')
    expect(DOWNLOAD_PAGE).toBe('https://github.com/s3298321/piframe/releases')
  })
})

describe('update policy', () => {
  it('offers only strictly newer versions', () => {
    expect(isNewer('0.1.0', '0.2.0')).toBe(true)
    expect(isNewer('0.1.0', '0.1.1')).toBe(true)
    expect(isNewer('0.10.0', '0.9.9')).toBe(false)
    expect(isNewer('0.2.0', '0.2.0')).toBe(false)
    expect(isNewer('0.2.0', 'junk')).toBe(false)
  })

  it('allows only HTTPS GitHub hosts, and loopback HTTP only when enabled', () => {
    for (const ok of [
      'https://api.github.com/repos/s3298321/piframe/releases?per_page=30',
      'https://github.com/s3298321/piframe/releases/download/v0.2.0/piframe-mac-arm64.dmg',
      'https://objects.githubusercontent.com/github-production-release-asset/1',
      'https://release-assets.githubusercontent.com/github-production-release-asset/1'
    ]) {
      expect(allowedUpdateUrl(ok), ok).toBe(true)
    }
    for (const no of [
      'http://github.com/x',
      'https://github.com.evil.example/x',
      'https://evil.example/x',
      'https://user:pass@github.com/x',
      'http://127.0.0.1:8123/x',
      'file:///etc/passwd',
      'not a url'
    ]) {
      expect(allowedUpdateUrl(no), no).toBe(false)
    }
    expect(allowedUpdateUrl('http://127.0.0.1:8123/x', { loopback: true })).toBe(true)
    expect(allowedUpdateUrl('http://localhost:8123/x', { loopback: true })).toBe(true)
    expect(allowedUpdateUrl('http://[::1]:8123/x', { loopback: true })).toBe(true)
    expect(allowedUpdateUrl('http://192.168.1.2:8123/x', { loopback: true })).toBe(false)
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('sub.localhost')).toBe(true)
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('example.com')).toBe(false)
  })

  it('checks again only once the interval has elapsed', () => {
    expect(CHECK_INTERVAL_MS).toBe(6 * 60 * 60 * 1000)
    expect(checkDue(null, 0)).toBe(true)
    expect(checkDue(1000, 1000 + CHECK_INTERVAL_MS - 1)).toBe(false)
    expect(checkDue(1000, 1000 + CHECK_INTERVAL_MS)).toBe(true)
  })

  it('replaces only a packaged non-translocated macOS app bundle', () => {
    expect(installTarget('/Applications/piframe.app/Contents/MacOS/piframe', true)).toEqual({
      ok: true,
      bundle: '/Applications/piframe.app'
    })
    expect(installTarget('/Users/me/Applications/piframe 2.app/Contents/MacOS/piframe', true)).toEqual({
      ok: true,
      bundle: '/Users/me/Applications/piframe 2.app'
    })
    expect(installTarget('/Applications/piframe.app/Contents/MacOS/piframe', false)).toEqual({
      ok: false,
      reason: 'unpackaged'
    })
    expect(
      installTarget(
        '/private/var/folders/x/AppTranslocation/ABC/d/piframe.app/Contents/MacOS/piframe',
        true
      )
    ).toEqual({ ok: false, reason: 'translocated' })
    expect(installTarget('/usr/local/bin/electron', true)).toEqual({
      ok: false,
      reason: 'not-bundle'
    })
    expect(notWritable('/Volumes/piframe 0.1.0-arm64/piframe.app')).toBe('mounted')
    expect(notWritable('/Applications/piframe.app')).toBe('read-only')

    expect(installTargetMessage('mounted')).toContain('piframe')
    expect(installTargetMessage('translocated')).toContain('Applications')
    expect(installTargetMessage('read-only')).toContain('piframe')
    expect(installTargetMessage('unpackaged')).toContain('development')
    expect(installTargetMessage('not-bundle')).toContain('app bundle')
  })
})

describe('release workflow and electron-builder parity', () => {
  const root = join(__dirname, '..', '..')
  const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')

  it('matches the DMG artifact name electron-builder writes for arm64', () => {
    const pattern = /dmg:[\s\S]*?artifactName:\s*(\S+)/.exec(builder)?.[1]
    expect(pattern).toBeDefined()
    expect(pattern!.replace('${arch}', 'arm64').replace('${ext}', 'dmg')).toBe(RELEASE_ASSET)
  })

  it('publishes draft releases to s3298321/piframe with a macOS .icns icon', () => {
    expect(builder).toMatch(new RegExp(`owner:\\s*${RELEASE_REPO.owner}\\b`))
    expect(builder).toMatch(new RegExp(`repo:\\s*${RELEASE_REPO.repo}\\b`))
    expect(builder).toMatch(/releaseType:\s*draft\b/)
    expect(builder).toContain('icon: resources/icon.icns')
    expect(existsSync(join(root, 'resources', 'icon.icns'))).toBe(true)
  })

  it('configures package.json packaging scripts and electron-builder in devDependencies only', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(pkg.dependencies?.['electron-builder']).toBeUndefined()
    expect(pkg.devDependencies?.['electron-builder']).toBeDefined()
    expect(pkg.scripts?.['dist']).toContain('electron-builder --mac --dir')
    expect(pkg.scripts?.['dmg']).toContain('electron-builder --mac')
    expect(pkg.scripts?.['build:icons']).toBe('node scripts/build-icons.mjs')
    expect(existsSync(join(root, '.nvmrc'))).toBe(true)
  })

  it('ships .github/workflows/release.yml mirroring opencourse tag, draft, signing, and ad-hoc flow', () => {
    const workflowPath = join(root, '.github', 'workflows', 'release.yml')
    expect(existsSync(workflowPath)).toBe(true)
    const workflow = readFileSync(workflowPath, 'utf8')
    expect(workflow).toContain("tags: ['v*']")
    expect(workflow).toContain('macos-15')
    expect(workflow).toContain('GITHUB_REF_NAME#v')
    expect(workflow).toContain('MAC_CERTIFICATE_PASSWORD')
    expect(workflow).toContain('APPLE_API_KEY_ID')
    expect(workflow).toContain('APPLE_API_ISSUER')
    expect(workflow).toContain('gh release view "$GITHUB_REF_NAME" --json databaseId')
    expect(workflow).toContain('gh release create "$GITHUB_REF_NAME" --draft --verify-tag')
    expect(workflow).toContain('-c.mac.notarize=true')
    expect(workflow).toContain('-c.mac.identity=-')
    expect(workflow).toContain('grep -q \'<!-- piframe:unsigned -->\'')
    expect(workflow).toContain('<!-- piframe:unsigned -->')
    expect(workflow).toContain('Settings ▸ Updates')
  })
})
