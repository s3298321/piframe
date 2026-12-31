import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ProjectTrustStore, SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverRepoExtensions, ensureDevEnvironment } from '../../scripts/dev-env.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('full repo dev environment end-to-end scaffold', () => {
  it('registers all 15 repo extensions, seeds all fixtures & Pi sessions, persists edits, and publishes dev-fixtures for example vaults', async () => {
    const devTarget = path.join(mkdtempSync(path.join(tmpdir(), 'piframe-e2e-dev-')), 'env')
    tempDirs.push(path.dirname(devTarget))

    const envResult = await ensureDevEnvironment({
      repoRoot: REPO_ROOT,
      env: { PIFRAME_DEV_DIR: devTarget }
    })

    expect(envResult.created).toBe(true)
    expect(envResult.extensions).toHaveLength(15)
    expect(envResult.extensions).toContain('piframe-ask-questions')
    expect(envResult.extensions).toContain('piframe-calendar')
    expect(envResult.extensions).toContain('piframe-email')
    expect(envResult.extensions).toContain('piframe-html')
    expect(envResult.extensions).toContain('piframe-image')
    expect(envResult.extensions).not.toContain('piframe-awareness')

    const piSettings = JSON.parse(
      readFileSync(path.join(envResult.piAgentDir, 'settings.json'), 'utf8')
    ) as { packages: string[] }
    expect(piSettings.packages).toHaveLength(15)

    // Pre-trusted vault and blank auth/models
    expect(new ProjectTrustStore(envResult.piAgentDir).get(envResult.vaultDir)).toBe(true)
    expect(existsSync(path.join(envResult.piAgentDir, 'auth.json'))).toBe(false)
    expect(existsSync(path.join(envResult.piAgentDir, 'models.json'))).toBe(false)

    // Expected vault fixtures from static + dynamic extensions
    const expectedVaultPaths = [
      'Welcome.md',
      'notes/architecture-notes.md',
      '.assets/architecture-flow.sketch.svg',
      'code/hello.ts',
      'code/config.json',
      'code/Makefile',
      'diagrams/system-overview.svg',
      'images/sample.png',
      'web/index.html',
      'web/about.html',
      'web/styles.css',
      'web/app.js',
      'web/data.json',
      'notebooks/data-exploration.ipynb',
      'documents/project-brief.docx',
      'spreadsheets/budget-tracker.xlsx',
      'documents/sample-spec.pdf',
      '.piflock-vault',
      'private/.pifprivate',
      'private/secret-notes.md.pifenc',
      '.pi/piframe-extension-data/piframe-calendar/calendars.json',
      '.pi/piframe-extension-data/piframe-organizer/purposes/Build Local Tools--p-local.json',
      '.pi/piframe-extension-data/piframe-opencourse/courses/10000001-0000-4000-8000-000000000001/document.json',
      '.pi/piframe-extension-data/piframe-opencourse/courses/20000001-0000-4000-8000-000000000001/document.json'
    ]
    for (const rel of expectedVaultPaths) {
      expect(existsSync(path.join(envResult.vaultDir, rel)), `missing vault fixture: ${rel}`).toBe(
        true
      )
    }

    // Seeded Pi JSONL sessions load cleanly
    expect(envResult.seededSessions.length).toBeGreaterThanOrEqual(2)
    for (const sessionFile of envResult.seededSessions) {
      const sm = SessionManager.open(sessionFile)
      expect(sm.getHeader()?.cwd).toBe(envResult.vaultDir)
      expect(sm.getSessionName()).toBeTruthy()
    }

    // Re-running reuses and preserves user files
    writeFileSync(path.join(envResult.vaultDir, 'user-note.md'), 'persisted\n', 'utf8')
    const second = await ensureDevEnvironment({
      repoRoot: REPO_ROOT,
      env: { PIFRAME_DEV_DIR: devTarget }
    })
    expect(second.created).toBe(false)
    expect(readFileSync(path.join(second.vaultDir, 'user-note.md'), 'utf8')).toBe('persisted\n')

    // Publish hygiene: every extension declares an explicit "files" allowlist, and extensions
    // that provide dev-fixtures/ include them so onboarding's Example Vault can seed samples.
    for (const ext of discoverRepoExtensions(REPO_ROOT)) {
      const files = Array.isArray(ext.pkg.files) ? (ext.pkg.files as string[]) : []
      expect(files.length, `${ext.id} should declare an explicit files allowlist`).toBeGreaterThan(0)
      const hasDevFixtures = existsSync(path.join(ext.dir, 'dev-fixtures'))
      expect(
        files.some((entry) => entry.includes('dev-fixtures')),
        `${ext.id} should ${hasDevFixtures ? 'publish' : 'omit'} dev-fixtures`
      ).toBe(hasDevFixtures)
    }
  })
})
