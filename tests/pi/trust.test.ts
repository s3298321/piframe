import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppConfigStore } from '../../src/main/app-config'
import {
  detectTrustGatedResources,
  evaluateVaultTrust,
  trustFlagsForStatus
} from '../../src/main/pi/trust'

describe('pi/trust & AppConfigStore', () => {
  let tempDir: string
  let userDataDir: string
  let vaultDir: string
  let piAgentDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-trust-'))
    userDataDir = path.join(tempDir, 'user-data')
    vaultDir = path.join(tempDir, 'vault')
    piAgentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('returns not_needed for clean vaults without .pi/ or .agents/skills', () => {
    const cfg = new AppConfigStore(userDataDir)
    const status = evaluateVaultTrust(vaultDir, cfg, { piAgentDir })
    expect(status).toEqual({ state: 'not_needed', detectedPaths: [] })
    expect(trustFlagsForStatus(status)).toEqual([])
  })

  it('detects trust-gated .pi/ resources, prompts as pending, and persists decision in userData (never inside vault)', () => {
    mkdirSync(path.join(vaultDir, '.pi', 'extensions'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.pi', 'settings.json'), '{}', 'utf8')

    expect(detectTrustGatedResources(vaultDir)).toEqual(['.pi/settings.json', '.pi/extensions'])

    const cfg = new AppConfigStore(userDataDir)
    const pending = evaluateVaultTrust(vaultDir, cfg, { piAgentDir })
    expect(pending.state).toBe('pending')
    expect(trustFlagsForStatus(pending)).toEqual(['--no-approve'])

    cfg.setVaultTrust(vaultDir, 'approved')
    expect(existsSync(path.join(userDataDir, 'piframe-config.json'))).toBe(true)
    expect(existsSync(path.join(vaultDir, '.piframe', 'piframe-config.json'))).toBe(false)

    // Reloading AppConfigStore preserves the decision.
    const reloaded = new AppConfigStore(userDataDir)
    const approved = evaluateVaultTrust(vaultDir, reloaded, { piAgentDir })
    expect(approved.state).toBe('approved')
    expect(approved.source).toBe('piframe')
    expect(trustFlagsForStatus(approved)).toEqual(['--approve'])
  })

  it('honors read-only ~/.pi/agent/trust.json when no piframe override is set', () => {
    mkdirSync(path.join(vaultDir, '.agents', 'skills'), { recursive: true })
    writeFileSync(
      path.join(piAgentDir, 'trust.json'),
      JSON.stringify({ [vaultDir]: 'trusted' }),
      'utf8'
    )

    const cfg = new AppConfigStore(userDataDir)
    const status = evaluateVaultTrust(vaultDir, cfg, { piAgentDir })
    expect(status.state).toBe('approved')
    expect(status.source).toBe('pi-cli')
    expect(status.detectedPaths).toEqual(['.agents/skills'])
  })
})
