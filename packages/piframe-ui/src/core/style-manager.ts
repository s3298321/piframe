/**
 * Reference-counted `<style>` injector for extension domain stylesheets.
 * Ensures mounted extensions inject their CSS once and cleanly remove it when the
 * last active instance unmounts.
 */

export interface StyleManager {
  readonly id: string
  acquire: () => () => void
  release: () => void
  refCount: () => number
}

export function createStyleManager(id: string, css: string): StyleManager {
  let count = 0

  const release = (): void => {
    if (count <= 0) return
    count -= 1
    if (count === 0 && typeof document !== 'undefined') {
      document.getElementById(id)?.remove()
    }
  }

  const acquire = (): (() => void) => {
    count += 1
    if (typeof document !== 'undefined') {
      let el = document.getElementById(id) as HTMLStyleElement | null
      if (!el) {
        el = document.createElement('style')
        el.id = id
        el.textContent = css
        document.head.appendChild(el)
      } else if (el.textContent !== css) {
        el.textContent = css
      }
    }
    let released = false
    return () => {
      if (released) return
      released = true
      release()
    }
  }

  return {
    id,
    acquire,
    release,
    refCount: () => count
  }
}
