import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getMediaMimeType } from '../../src/main/vault/files'
import {
  createPiframeAssetHandler,
  EXTENSION_DATA_HTML_CSP,
  isVaultInternalRelPath,
  VAULT_HTML_CSP
} from '../../src/main/vault/protocol'

describe('createPiframeAssetHandler HTML CSP hardening', () => {
  let vaultDir: string
  let chatMediaDir: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-protocol-test-'))
    chatMediaDir = mkdtempSync(path.join(tmpdir(), 'piframe-chat-media-test-'))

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
    writeFileSync(path.join(vaultDir, '.pi', 'mcp.json'), '{"mcpServers":{}}', 'utf8')

    mkdirSync(path.join(vaultDir, '.piframe', 'extension-data', 'piframe-opencourse'), {
      recursive: true
    })
    writeFileSync(
      path.join(vaultDir, '.piframe', 'extension-data', 'piframe-opencourse', 'viz-bridge.js'),
      'console.log("bridge")',
      'utf8'
    )
    writeFileSync(path.join(vaultDir, '.piframe', 'settings.json'), '{}', 'utf8')

    mkdirSync(path.join(vaultDir, 'site'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, 'site', 'index.html'),
      '<!doctype html><html><body>site</body></html>',
      'utf8'
    )

    writeFileSync(path.join(chatMediaDir, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  })

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(chatMediaDir, { recursive: true, force: true })
  })

  it('applies strict connect-src none CSP on extension-data HTML and serves JS from .pi and .piframe', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir)
    const htmlRes = await handler(
      new Request(
        'piframe-asset://vault/.pi/piframe-extension-data/piframe-opencourse/viz/index.html'
      )
    )
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('content-type')).toContain('text/html')

    const csp = htmlRes.headers.get('content-security-policy')
    expect(csp).toBe(EXTENSION_DATA_HTML_CSP)
    expect(csp).toContain("default-src 'self' piframe-asset://vault")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("form-action 'none'")
    expect(csp).toContain("base-uri 'self' piframe-asset://vault")
    expect(csp).not.toMatch(/piframe-asset:(?!\/\/vault)/)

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

  it('applies vault-only browser-parity CSP without web schemes, unsafe-eval, or wildcards on standard vault HTML', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir)
    const htmlRes = await handler(new Request('piframe-asset://vault/site/index.html'))

    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('content-type')).toContain('text/html')

    const csp = htmlRes.headers.get('content-security-policy')
    expect(csp).toBe(VAULT_HTML_CSP)
    expect(csp).toContain("connect-src 'self' data: blob: piframe-asset://vault")
    expect(csp).toContain(
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: piframe-asset://vault"
    )
    expect(csp).toContain("worker-src 'self' blob: piframe-asset://vault")
    expect(csp).toContain("frame-src 'self' blob: piframe-asset://vault")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("form-action 'self' piframe-asset://vault")
    expect(csp).toContain("base-uri 'self' piframe-asset://vault")

    expect(csp).not.toContain('http:')
    expect(csp).not.toContain('https:')
    expect(csp).not.toContain('ws:')
    expect(csp).not.toContain('wss:')
    expect(csp).not.toContain("'unsafe-eval'")
    expect(csp).not.toContain('*')
    expect(csp).not.toMatch(/piframe-asset:(?!\/\/vault)/)
  })

  it('blocks standard vault HTML from reading .pi/ and .piframe/ files including encoded and mixed-case variants', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir)
    const siteReferer = 'piframe-asset://vault/site/index.html'

    const piRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', { headers: { referer: siteReferer } })
    )
    expect(piRes.status).toBe(403)

    const piframeRes = await handler(
      new Request('piframe-asset://vault/.piframe/settings.json', {
        headers: { referer: siteReferer }
      })
    )
    expect(piframeRes.status).toBe(403)

    const encodedRes = await handler(
      new Request('piframe-asset://vault/%2epi/mcp.json', { headers: { referer: siteReferer } })
    )
    expect(encodedRes.status).toBe(403)

    const mixedCaseRes = await handler(
      new Request('piframe-asset://VAULT/.piframe/settings.json', {
        headers: { referer: siteReferer }
      })
    )
    expect(mixedCaseRes.status).toBe(403)

    const mixedCaseRefererRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', {
        headers: { referer: 'piframe-asset://VAULT/site/index.html' }
      })
    )
    expect(mixedCaseRefererRes.status).toBe(403)

    const upperPiRes = await handler(
      new Request('piframe-asset://vault/.PI/mcp.json', { headers: { referer: siteReferer } })
    )
    expect(upperPiRes.status).toBe(403)

    const upperPiframeRes = await handler(
      new Request('piframe-asset://vault/.PIFRAME/settings.json', {
        headers: { referer: siteReferer }
      })
    )
    expect(upperPiframeRes.status).toBe(403)

    const originOnlyRefererRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', {
        headers: { referer: 'piframe-asset://vault/' }
      })
    )
    expect(originOnlyRefererRes.status).toBe(403)

    const originHeaderOnlyRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', {
        headers: { origin: 'piframe-asset://vault' }
      })
    )
    expect(originHeaderOnlyRes.status).toBe(403)

    const traversalRefererRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', {
        headers: { referer: 'piframe-asset://vault/site/../a' }
      })
    )
    expect(traversalRefererRes.status).toBe(403)

    const siblingHostRes = await handler(
      new Request('piframe-asset://vault/.pi/mcp.json', {
        headers: { origin: 'piframe-asset://vault-other' }
      })
    )
    expect(siblingHostRes.status).toBe(200)
  })

  it('allows extension-data HTML to load assets from .piframe/extension-data/', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir)
    const res = await handler(
      new Request(
        'piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js',
        {
          headers: {
            referer:
              'piframe-asset://vault/.pi/piframe-extension-data/piframe-opencourse/viz/index.html'
          }
        }
      )
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('bridge')
  })

  it('rejects chat-media requests carrying a vault Referer or Origin header', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir, { chatMediaDir })

    const refRes = await handler(
      new Request('piframe-asset://chat-media/img.png', {
        headers: { referer: 'piframe-asset://vault/site/index.html' }
      })
    )
    expect(refRes.status).toBe(403)

    const originRes = await handler(
      new Request('piframe-asset://chat-media/img.png', {
        headers: { origin: 'piframe-asset://vault' }
      })
    )
    expect(originRes.status).toBe(403)

    const mixedCaseOriginRes = await handler(
      new Request('piframe-asset://chat-media/img.png', {
        headers: { origin: 'piframe-asset://VAULT' }
      })
    )
    expect(mixedCaseOriginRes.status).toBe(403)

    const okRes = await handler(new Request('piframe-asset://chat-media/img.png'))
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('content-type')).toBe('image/png')

    const siblingHostRes = await handler(
      new Request('piframe-asset://chat-media/img.png', {
        headers: { origin: 'piframe-asset://vault-other' }
      })
    )
    expect(siblingHostRes.status).toBe(200)
  })

  it('blocks unprotected vault HTML referers from reading unlocked protected assets and applies vault CSP to protected HTML', async () => {
    const secretBytes = new Uint8Array(Buffer.from('top-secret', 'utf8'))
    const secretHtml = new Uint8Array(Buffer.from('<!doctype html><p>secret</p>', 'utf8'))
    const handler = createPiframeAssetHandler(() => vaultDir, {
      readProtectedAsset: (relPath) => {
        if (relPath === 'secret/data.json') {
          return { status: 'ok', isProtected: true, bytes: secretBytes }
        }
        if (relPath === 'secret/index.html') {
          return { status: 'ok', isProtected: true, bytes: secretHtml }
        }
        return null
      },
      isProtectedPath: (relPath) => relPath === 'secret' || relPath.startsWith('secret/')
    })

    const blockedRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { referer: 'piframe-asset://vault/public/index.html' }
      })
    )
    expect(blockedRes.status).toBe(403)

    const allowedRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { referer: 'piframe-asset://vault/secret/index.html' }
      })
    )
    expect(allowedRes.status).toBe(200)
    expect(allowedRes.headers.get('cache-control')).toBe('no-store')
    expect(await allowedRes.text()).toBe('top-secret')

    const protectedHtmlRes = await handler(
      new Request('piframe-asset://vault/secret/index.html')
    )
    expect(protectedHtmlRes.status).toBe(200)
    expect(protectedHtmlRes.headers.get('cache-control')).toBe('no-store')
    expect(protectedHtmlRes.headers.get('content-security-policy')).toBe(VAULT_HTML_CSP)

    const originOnlyRefererRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { referer: 'piframe-asset://vault/' }
      })
    )
    expect(originOnlyRefererRes.status).toBe(403)

    const originHeaderOnlyRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { origin: 'piframe-asset://vault' }
      })
    )
    expect(originHeaderOnlyRes.status).toBe(403)

    const traversalRefererRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { referer: 'piframe-asset://vault/site/../a' }
      })
    )
    expect(traversalRefererRes.status).toBe(403)

    const siblingHostRes = await handler(
      new Request('piframe-asset://vault/secret/data.json', {
        headers: { origin: 'piframe-asset://vault-other' }
      })
    )
    expect(siblingHostRes.status).toBe(200)
  })

  it('blocks in-vault symlinks pointing into .pi/ or .piframe/ from standard vault HTML referers', async () => {
    symlinkSync(
      path.join(vaultDir, '.pi', 'mcp.json'),
      path.join(vaultDir, 'site', 'leak.json')
    )
    symlinkSync(
      path.join(vaultDir, '.pi', 'piframe-extension-data', 'piframe-opencourse', 'viz', 'index.html'),
      path.join(vaultDir, 'site', 'leak.html')
    )

    const handler = createPiframeAssetHandler(() => vaultDir)
    const leakRes = await handler(
      new Request('piframe-asset://vault/site/leak.json', {
        headers: { referer: 'piframe-asset://vault/site/index.html' }
      })
    )
    expect(leakRes.status).toBe(403)

    const leakHtmlDirectRes = await handler(new Request('piframe-asset://vault/site/leak.html'))
    expect(leakHtmlDirectRes.status).toBe(200)
    expect(leakHtmlDirectRes.headers.get('content-security-policy')).toBe(EXTENSION_DATA_HTML_CSP)
  })

  it('returns 403 instead of 423 when a locked protected file is requested from an unprotected vault referer', async () => {
    const handler = createPiframeAssetHandler(() => vaultDir, {
      readProtectedAsset: (relPath) => {
        if (relPath === 'secret/locked.md') {
          return { status: 'locked', isProtected: true }
        }
        return null
      },
      isProtectedPath: (relPath) => relPath === 'secret' || relPath.startsWith('secret/')
    })

    const res = await handler(
      new Request('piframe-asset://vault/secret/locked.md', {
        headers: { referer: 'piframe-asset://vault/site/index.html' }
      })
    )
    expect(res.status).toBe(403)

    const hostRes = await handler(new Request('piframe-asset://vault/secret/locked.md'))
    expect(hostRes.status).toBe(423)
  })

  it('classifies normalized .pi and .piframe paths via isVaultInternalRelPath', () => {
    expect(isVaultInternalRelPath('.pi')).toBe(true)
    expect(isVaultInternalRelPath('.piframe')).toBe(true)
    expect(isVaultInternalRelPath('.pi/mcp.json')).toBe(true)
    expect(isVaultInternalRelPath('.piframe/settings.json')).toBe(true)
    expect(isVaultInternalRelPath('.PI/mcp.json')).toBe(true)
    expect(isVaultInternalRelPath('.PIFRAME/settings.json')).toBe(true)
    expect(isVaultInternalRelPath('./.pi/extensions/foo.js')).toBe(true)
    expect(isVaultInternalRelPath('site/index.html')).toBe(false)
    expect(isVaultInternalRelPath('.pi-notes/index.html')).toBe(false)
    expect(isVaultInternalRelPath('.piframe-bak/index.html')).toBe(false)
    expect(isVaultInternalRelPath('../.pi/mcp.json')).toBe(false)
  })

  it('serves standard web asset MIME types from getMediaMimeType', () => {
    expect(getMediaMimeType('wasm')).toBe('application/wasm')
    expect(getMediaMimeType('ico')).toBe('image/x-icon')
    expect(getMediaMimeType('otf')).toBe('font/otf')
    expect(getMediaMimeType('wav')).toBe('audio/wav')
    expect(getMediaMimeType('xml')).toBe('application/xml; charset=utf-8')
    expect(getMediaMimeType('csv')).toBe('text/csv; charset=utf-8')
    expect(getMediaMimeType('webmanifest')).toBe('application/manifest+json')
    expect(getMediaMimeType('map')).toBe('application/json')
    expect(getMediaMimeType('m4a')).toBe('audio/mp4')
    expect(getMediaMimeType('flac')).toBe('audio/flac')
    expect(getMediaMimeType('eot')).toBe('application/vnd.ms-fontobject')
    expect(getMediaMimeType('bmp')).toBe('image/bmp')
    expect(getMediaMimeType('apng')).toBe('image/apng')
    expect(getMediaMimeType('jfif')).toBe('image/jpeg')
  })
})
