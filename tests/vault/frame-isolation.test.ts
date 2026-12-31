import { describe, expect, it } from 'vitest'
import {
  getVaultSubframeOriginUrl,
  isAllowedVaultFrameUrl,
  isVaultSubframe,
  shouldBlockVaultFrameNavigation,
  shouldBlockVaultFrameRequest,
  VAULT_ASSET_ORIGIN,
  type FrameLike
} from '../../src/main/vault/frame-isolation'

const MAIN_FRAME: FrameLike = { url: 'http://localhost:5173', parent: null }
const SITE_FRAME: FrameLike = {
  url: 'piframe-asset://vault/site/index.html',
  parent: MAIN_FRAME
}
const SRCDOC_CHILD_FRAME: FrameLike = {
  url: 'about:srcdoc',
  parent: SITE_FRAME
}
const BLOB_CHILD_FRAME: FrameLike = {
  url: 'blob:piframe-asset://vault/uuid-123',
  parent: SITE_FRAME
}
const INTERNAL_FRAME: FrameLike = {
  url: 'piframe-asset://vault/.pi/piframe-extension-data/piframe-opencourse/viz/index.html',
  parent: MAIN_FRAME
}
const PROTECTED_FRAME: FrameLike = {
  url: 'piframe-asset://vault/secret/index.html',
  parent: MAIN_FRAME
}
const PROTECTED_SRCDOC_CHILD_FRAME: FrameLike = {
  url: 'about:srcdoc',
  parent: PROTECTED_FRAME
}
const isProtectedPath = (relPath: string): boolean =>
  relPath === 'secret' || relPath.startsWith('secret/')

describe('vault frame isolation', () => {
  it('exposes the canonical vault asset origin', () => {
    expect(VAULT_ASSET_ORIGIN).toBe('piframe-asset://vault')
  })

  describe('isVaultSubframe & getVaultSubframeOriginUrl', () => {
    it('returns false for main frames and null/undefined, true for direct and nested vault subframes', () => {
      expect(isVaultSubframe(null)).toBe(false)
      expect(isVaultSubframe(undefined)).toBe(false)
      expect(isVaultSubframe(MAIN_FRAME)).toBe(false)
      expect(
        isVaultSubframe({ url: 'piframe-asset://vault/site/index.html', parent: null })
      ).toBe(false)
      expect(isVaultSubframe({ url: 'https://example.com', parent: MAIN_FRAME })).toBe(false)
      expect(
        isVaultSubframe({ url: 'piframe-asset://vault-other/index.html', parent: MAIN_FRAME })
      ).toBe(false)

      expect(isVaultSubframe(SITE_FRAME)).toBe(true)
      expect(getVaultSubframeOriginUrl(SITE_FRAME)).toBe('piframe-asset://vault/site/index.html')

      expect(isVaultSubframe(SRCDOC_CHILD_FRAME)).toBe(true)
      expect(getVaultSubframeOriginUrl(SRCDOC_CHILD_FRAME)).toBe(
        'piframe-asset://vault/site/index.html'
      )

      expect(isVaultSubframe(BLOB_CHILD_FRAME)).toBe(true)
      expect(getVaultSubframeOriginUrl(BLOB_CHILD_FRAME)).toBe(
        'piframe-asset://vault/site/index.html'
      )

      const mixedCaseFrame: FrameLike = {
        url: '  piframe-asset://VAULT/site/index.html',
        parent: MAIN_FRAME
      }
      expect(isVaultSubframe(mixedCaseFrame)).toBe(true)
      expect(getVaultSubframeOriginUrl(mixedCaseFrame)).toBe(
        'piframe-asset://VAULT/site/index.html'
      )
    })
  })

  describe('isAllowedVaultFrameUrl', () => {
    it('allows vault assets, data, blob:vault, blob:null, and about:blank/srcdoc', () => {
      expect(isAllowedVaultFrameUrl('piframe-asset://vault/a/b.css')).toBe(true)
      expect(isAllowedVaultFrameUrl('piframe-asset://VAULT/index.html')).toBe(true)
      expect(isAllowedVaultFrameUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
      expect(isAllowedVaultFrameUrl('blob:piframe-asset://vault/123')).toBe(true)
      expect(isAllowedVaultFrameUrl('blob:piframe-asset://VAULT/123')).toBe(true)
      expect(isAllowedVaultFrameUrl('blob:null/123')).toBe(true)
      expect(isAllowedVaultFrameUrl('about:blank')).toBe(true)
      expect(isAllowedVaultFrameUrl('about:srcdoc')).toBe(true)
      expect(isAllowedVaultFrameUrl('  ABOUT:SRCDOC  ')).toBe(true)
    })

    it('rejects external origins, electron protocols, chat-media, javascript, and non-vault blobs', () => {
      expect(isAllowedVaultFrameUrl('https://cdn.example.com/app.js')).toBe(false)
      expect(isAllowedVaultFrameUrl('http://localhost:3000')).toBe(false)
      expect(isAllowedVaultFrameUrl('wss://example.com')).toBe(false)
      expect(isAllowedVaultFrameUrl('file:///etc/passwd')).toBe(false)
      expect(isAllowedVaultFrameUrl('piframe-asset://chat-media/a.png')).toBe(false)
      expect(isAllowedVaultFrameUrl('piframe-asset://vault-other/a.png')).toBe(false)
      expect(isAllowedVaultFrameUrl('piframe-ext://piframe-html/x.mjs')).toBe(false)
      expect(isAllowedVaultFrameUrl('javascript:alert(1)')).toBe(false)
      expect(isAllowedVaultFrameUrl('blob:https://example.com/123')).toBe(false)
      expect(isAllowedVaultFrameUrl('blob:file:///123')).toBe(false)
      expect(isAllowedVaultFrameUrl('about:blank-evil')).toBe(false)
    })
  })

  describe('shouldBlockVaultFrameRequest', () => {
    it('allows main-frame requests and sibling vault asset requests from vault subframes', () => {
      expect(
        shouldBlockVaultFrameRequest({
          url: 'wss://generativelanguage.googleapis.com',
          frame: MAIN_FRAME,
          resourceType: 'webSocket'
        })
      ).toBe(false)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/site/style.css',
          frame: SITE_FRAME,
          resourceType: 'stylesheet'
        })
      ).toBe(false)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'https://example.com',
          frame: null,
          referrer: 'piframe-asset://vault/site/index.html',
          resourceType: 'mainFrame'
        })
      ).toBe(false)
    })

    it('blocks external, local, file, chat-media, and extension protocol requests from vault subframes and nested children', () => {
      const blockedUrls = [
        'https://fonts.googleapis.com/css',
        'http://127.0.0.1:8080/api',
        'file:///etc/hosts',
        'piframe-asset://chat-media/x.png',
        'piframe-ext://piframe-html/html-viewer.mjs'
      ]

      for (const frame of [SITE_FRAME, SRCDOC_CHILD_FRAME, BLOB_CHILD_FRAME]) {
        for (const url of blockedUrls) {
          expect(shouldBlockVaultFrameRequest({ url, frame, resourceType: 'xhr' })).toBe(true)
        }
      }
    })

    it('blocks .pi/ and .piframe/ access from standard vault subframes including encoded/mixed-case variants, while allowing internal subframes', () => {
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/.pi/mcp.json',
          frame: SITE_FRAME
        })
      ).toBe(true)
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/%2epi/mcp.json',
          frame: SITE_FRAME
        })
      ).toBe(true)
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://VAULT/.piframe/settings.json',
          frame: SITE_FRAME
        })
      ).toBe(true)
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/.PI/mcp.json',
          frame: { url: 'piframe-asset://VAULT/site/index.html', parent: MAIN_FRAME }
        })
      ).toBe(true)
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/.pi/mcp.json',
          frame: { url: 'piframe-asset://vault/site/../a', parent: MAIN_FRAME }
        })
      ).toBe(true)
      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/site/../.pi/mcp.json',
          frame: SITE_FRAME
        })
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'piframe-asset://vault/.piframe/extension-data/piframe-opencourse/viz-bridge.js',
          frame: INTERNAL_FRAME
        })
      ).toBe(false)
    })

    it('blocks unprotected vault subframes from requesting protected paths even with empty referrer, while allowing protected siblings', () => {
      expect(
        shouldBlockVaultFrameRequest(
          {
            url: 'piframe-asset://vault/secret/data.json',
            frame: SITE_FRAME,
            referrer: ''
          },
          { isProtectedPath }
        )
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest(
          {
            url: 'piframe-asset://VAULT/secret/data.json',
            frame: SRCDOC_CHILD_FRAME,
            referrer: ''
          },
          { isProtectedPath }
        )
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest(
          {
            url: 'piframe-asset://vault/secret/style.css',
            frame: PROTECTED_FRAME,
            referrer: ''
          },
          { isProtectedPath }
        )
      ).toBe(false)

      expect(
        shouldBlockVaultFrameRequest(
          {
            url: 'piframe-asset://vault/secret/style.css',
            frame: PROTECTED_SRCDOC_CHILD_FRAME,
            referrer: ''
          },
          { isProtectedPath }
        )
      ).toBe(false)

      expect(
        shouldBlockVaultFrameRequest(
          {
            url: 'piframe-asset://vault/secret/data.json',
            frame: null,
            referrer: '',
            initiatorOrigin: 'piframe-asset://vault',
            resourceType: 'xhr'
          },
          { isProtectedPath }
        )
      ).toBe(true)
    })

    it('blocks external requests when frame is null/missing and referrer or initiatorOrigin identifies the vault origin', () => {
      expect(
        shouldBlockVaultFrameRequest({
          url: 'https://example.com/pixel.png',
          frame: null,
          referrer: 'piframe-asset://vault/site/index.html',
          resourceType: 'image'
        })
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'https://example.com/pixel.png',
          frame: undefined,
          referrer: 'piframe-asset://vault',
          resourceType: 'image'
        })
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'https://example.com/pixel.png',
          frame: null,
          referrer: '',
          initiatorOrigin: 'piframe-asset://vault',
          resourceType: 'xhr'
        })
      ).toBe(true)

      expect(
        shouldBlockVaultFrameRequest({
          url: 'https://example.com/pixel.png',
          frame: null,
          referrer: 'piframe-asset://vault-other/site/index.html',
          resourceType: 'image'
        })
      ).toBe(false)
    })
  })

  describe('shouldBlockVaultFrameNavigation', () => {
    it('never blocks main-frame navigations and allows sibling vault navigations', () => {
      expect(
        shouldBlockVaultFrameNavigation({
          url: 'https://example.com',
          isMainFrame: true,
          frame: SITE_FRAME
        })
      ).toBe(false)

      expect(
        shouldBlockVaultFrameNavigation({
          url: 'piframe-asset://vault/site/about.html',
          isMainFrame: false,
          frame: SITE_FRAME
        })
      ).toBe(false)
    })

    it('blocks disallowed targets from vault subframes, nested children, and string or frame initiators', () => {
      const blockedTargets = [
        'https://example.com',
        'file:///etc/passwd',
        'piframe-asset://chat-media/a.png',
        'piframe-asset://vault/.pi/settings.json'
      ]

      for (const url of blockedTargets) {
        expect(
          shouldBlockVaultFrameNavigation({
            url,
            isMainFrame: false,
            frame: SITE_FRAME
          })
        ).toBe(true)

        expect(
          shouldBlockVaultFrameNavigation({
            url,
            isMainFrame: false,
            frame: SRCDOC_CHILD_FRAME
          })
        ).toBe(true)

        expect(
          shouldBlockVaultFrameNavigation({
            url,
            isMainFrame: false,
            frame: null,
            initiator: 'piframe-asset://vault'
          })
        ).toBe(true)

        expect(
          shouldBlockVaultFrameNavigation({
            url,
            isMainFrame: false,
            frame: null,
            initiator: SITE_FRAME
          })
        ).toBe(true)
      }

      expect(
        shouldBlockVaultFrameNavigation({
          url: 'https://example.com',
          isMainFrame: false,
          frame: null,
          initiator: 'piframe-asset://vault-other'
        })
      ).toBe(false)
    })

    it('blocks unprotected vault subframes from navigating to protected paths while allowing protected siblings', () => {
      expect(
        shouldBlockVaultFrameNavigation(
          {
            url: 'piframe-asset://vault/secret/data.json',
            isMainFrame: false,
            frame: SITE_FRAME
          },
          { isProtectedPath }
        )
      ).toBe(true)

      expect(
        shouldBlockVaultFrameNavigation(
          {
            url: 'piframe-asset://VAULT/secret/data.json',
            isMainFrame: false,
            frame: SRCDOC_CHILD_FRAME
          },
          { isProtectedPath }
        )
      ).toBe(true)

      expect(
        shouldBlockVaultFrameNavigation(
          {
            url: 'piframe-asset://vault/secret/style.css',
            isMainFrame: false,
            frame: PROTECTED_FRAME
          },
          { isProtectedPath }
        )
      ).toBe(false)

      expect(
        shouldBlockVaultFrameNavigation(
          {
            url: 'piframe-asset://vault/secret/data.json',
            isMainFrame: false,
            frame: null,
            initiator: 'piframe-asset://vault'
          },
          { isProtectedPath }
        )
      ).toBe(true)
    })
  })
})
