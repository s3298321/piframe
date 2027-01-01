/**
 * Electron session permission policy.
 *
 * Deny by default.
 * - Subframes (`isMainFrame === false`) are always denied.
 * - `'clipboard-sanitized-write'` is allowed for main-frame renderer requests so
 *   explicit user copy actions using `navigator.clipboard.writeText()` succeed.
 * - `'media'` is allowed ONLY for audio-only requests from a main-frame WebContents
 *   that currently holds the single-owner microphone lease.
 */
export function allowSessionPermission(
  permission: string,
  details: unknown,
  senderId: number | undefined,
  wantsMic: (senderId: number) => boolean
): boolean {
  const d = (details ?? {}) as {
    isMainFrame?: boolean
    mediaTypes?: unknown
    mediaType?: unknown
  }
  if (d.isMainFrame === false) return false

  if (permission === 'clipboard-sanitized-write') {
    return true
  }

  if (permission !== 'media') return false

  const types = Array.isArray(d.mediaTypes)
    ? (d.mediaTypes as unknown[])
    : typeof d.mediaType === 'string'
      ? [d.mediaType]
      : []

  return (
    senderId !== undefined &&
    wantsMic(senderId) &&
    types.length > 0 &&
    types.every((t) => t === 'audio')
  )
}
