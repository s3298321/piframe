import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  detectTrustGatedResources,
  evaluateVaultTrust,
  setVaultTrustDecision
} from '../../src/main/pi/trust'

describe('pi/trust (standard ~/.pi/agent/trust.json via ProjectTrustStore)', () => {
  let tempDir: string
  let vaultDir: string
  let piAgentDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-trust-'))
    vaultDir = path.join(tempDir, 'vault')
    piAgentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('returns not_needed for clean vaults without .pi/ or .agents/skills, but respects explicit trust decisions', () => {
    const status = evaluateVaultTrust(vaultDir, { piAgentDir })
    expect(status).toEqual({ state: 'not_needed', detectedPaths: [] })

    const approved = setVaultTrustDecision(vaultDir, 'approved', { piAgentDir })
    expect(approved).toEqual({ state: 'approved', detectedPaths: [], source: 'pi-trust-store' })

    const cleared = setVaultTrustDecision(vaultDir, null, { piAgentDir })
    expect(cleared).toEqual({ state: 'not_needed', detectedPaths: [] })
  })

  it('persists trust decisions directly in standard <agentDir>/trust.json readable by pi CLI', () => {
    mkdirSync(path.join(vaultDir, '.pi', 'extensions'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.pi', 'settings.json'), '{}', 'utf8')

    expect(detectTrustGatedResources(vaultDir)).toEqual(['.pi/settings.json', '.pi/extensions'])

    const pending = evaluateVaultTrust(vaultDir, { piAgentDir })
    expect(pending.state).toBe('pending')

    const approved = setVaultTrustDecision(vaultDir, 'approved', { piAgentDir })
    expect(approved.state).toBe('approved')
    expect(approved.source).toBe('pi-trust-store')
    expect(existsSync(path.join(piAgentDir, 'trust.json'))).toBe(true)

    // Verify pi CLI's own ProjectTrustStore reads the exact same approval.
    const cliStore = new ProjectTrustStore(piAgentDir)
    expect(cliStore.get(vaultDir)).toBe(true)

    const denied = setVaultTrustDecision(vaultDir, 'denied', { piAgentDir })
    expect(denied.state).toBe('denied')
    expect(cliStore.get(vaultDir)).toBe(false)
  })
})
