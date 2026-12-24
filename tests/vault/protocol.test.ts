import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPiframeAssetHandler } from '../../src/main/vault/protocol'

describe('createPiframeAssetHandler HTML CSP hardening', () => {
  let vaultDir: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-protocol-test-'))
    mkdirSync(path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-opencourse', 'viz'), {
      recursive: true
    })
    writeFileSync(
      path.join(
        vaultDir,
        '.pi',
        'piframe-extension-data',
        'piframe-opencourse',
        'viz',
        'index.html'
      ),
      '<!doctype html><html><body>hi</body></html>',
      'utf8'
    )
    writeFileSync(
      path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-opencourse', 'viz', 'app.js'),
      'console.log("ok")',
      'utf8'
    )
    mkdirSync(path.join(vaultDir, '.piframe', 'extension-data', 'piframe-opencourse'), {
      recursive: true
    })
    writeFileSync(
      path.join(vaultDir, '.piframe', 'extension-data', 'piframe-opencourse', 'viz-bridge.js'),
      'console.log("bridge")',
      'utf8'
    )
  })

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('applies strict connect-src none CSP on HTML files and serves JS from both .pi and .piframe extension-data over piframe-asset://vault/', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir)
    const htmlRes = await handler(
      new Request(
        'piframe-asset://vault/.pi/piframe-extension-data/piframe-opencourse/viz/index.html'
      )
    )
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('content-type')).toContain('text/html')
    expect(htmlRes.headers.get('content-security-policy')).toContain("connect-src 'none'")
    expect(htmlRes.headers.get('content-security-policy')).toContain(
      "default-src 'self' piframe-asset:"
    )

    const jsRes = await handler(
      new Request('piframe-asset://vault/.pi/piframe-extension-data/piframe-opencourse/viz/app.js')
    )
    expect(jsRes.status).toBe(200)
    expect(jsRes.headers.get('content-type')).toContain('text/javascript')
    expect(jsRes.headers.get('content-security-policy')).toBeNull()

    const bridgeRes = await handler(
      new Request(
        'piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js'
      )
    )
    expect(bridgeRes.status).toBe(200)
    expect(bridgeRes.headers.get('content-type')).toContain('text/javascript')
    expect(bridgeRes.headers.get('content-security-policy')).toBeNull()
  })
})
