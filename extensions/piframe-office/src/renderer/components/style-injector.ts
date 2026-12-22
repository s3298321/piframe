/**
 * Reference-counted `<style>` tag injector for self-contained piframe renderer bundles.
 * Injects CSS on mount and cleanly removes the `<style>` element when the last mount cleans up.
 */

const styleRefCounts = new Map<string, number>()

export function injectStyles(styleId: string, cssText: string): () => void {
  if (typeof document === 'undefined') {
    return () => {}
  }

  const prevCount = styleRefCounts.get(styleId) ?? 0
  styleRefCounts.set(styleId, prevCount + 1)

  if (!document.getElementById(styleId)) {
    const styleEl = document.createElement('style')
    styleEl.id = styleId
    styleEl.textContent = cssText
    document.head.appendChild(styleEl)
  }

  let released = false
  return () => {
    if (released) return
    released = true
    const current = styleRefCounts.get(styleId) ?? 0
    if (current <= 1) {
      styleRefCounts.delete(styleId)
      const existing = document.getElementById(styleId)
      existing?.remove()
    } else {
      styleRefCounts.set(styleId, current - 1)
    }
  }
}
