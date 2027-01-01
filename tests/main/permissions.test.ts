import { describe, expect, it } from 'vitest'
import { allowSessionPermission } from '../../src/main/permissions'

describe('allowSessionPermission', () => {
  const allowMic = (senderId: number): boolean => senderId === 42

  it('allows clipboard-sanitized-write for main-frame renderer requests', () => {
    expect(allowSessionPermission('clipboard-sanitized-write', {}, 42, allowMic)).toBe(true)
    expect(
      allowSessionPermission('clipboard-sanitized-write', { isMainFrame: true }, undefined, allowMic)
    ).toBe(true)
  })

  it('denies clipboard-sanitized-write for subframes', () => {
    expect(
      allowSessionPermission('clipboard-sanitized-write', { isMainFrame: false }, 42, allowMic)
    ).toBe(false)
  })

  it('denies clipboard-read even on the main frame', () => {
    expect(allowSessionPermission('clipboard-read', { isMainFrame: true }, 42, allowMic)).toBe(
      false
    )
  })

  it('allows audio-only media only when the main-frame WebContents holds the mic lease', () => {
    expect(
      allowSessionPermission('media', { isMainFrame: true, mediaTypes: ['audio'] }, 42, allowMic)
    ).toBe(true)
    expect(
      allowSessionPermission('media', { mediaType: 'audio' }, 42, allowMic)
    ).toBe(true)
    expect(
      allowSessionPermission('media', { isMainFrame: false, mediaTypes: ['audio'] }, 42, allowMic)
    ).toBe(false)
    expect(
      allowSessionPermission('media', { isMainFrame: true, mediaTypes: ['audio'] }, 99, allowMic)
    ).toBe(false)
    expect(
      allowSessionPermission(
        'media',
        { isMainFrame: true, mediaTypes: ['audio', 'video'] },
        42,
        allowMic
      )
    ).toBe(false)
    expect(
      allowSessionPermission('media', { isMainFrame: true, mediaTypes: [] }, 42, allowMic)
    ).toBe(false)
  })

  it('denies unrelated permissions by default', () => {
    expect(allowSessionPermission('notifications', { isMainFrame: true }, 42, allowMic)).toBe(false)
    expect(allowSessionPermission('geolocation', { isMainFrame: true }, 42, allowMic)).toBe(false)
    expect(allowSessionPermission('display-capture', { isMainFrame: true }, 42, allowMic)).toBe(
      false
    )
  })
})
