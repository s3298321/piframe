import * as pdfjsLib from 'pdfjs-dist'
import type { PDFWorker } from 'pdfjs-dist'

// Keep filename in a variable so Vite preserves `new URL(WORKER_FILENAME, import.meta.url)`
// at runtime instead of trying to inline or rewrite a static relative asset path.
const WORKER_FILENAME = './pdf.worker.mjs'

let cachedWorkerSourceUrl: string | null = null
let cachedWorkerSourcePromise: Promise<string> | null = null

/**
 * Resolve the sibling PDF.js worker URL relative to this ES module
 * (e.g. `piframe-ext://<extensionId>/dist/piframe/pdf.worker.mjs`).
 */
export function resolvePdfWorkerUrl(baseUrl: string = import.meta.url): string {
  try {
    return new URL(WORKER_FILENAME, baseUrl).href
  } catch {
    return WORKER_FILENAME
  }
}

/**
 * Configure `pdfjsLib.GlobalWorkerOptions.workerSrc` cleanly in both Electron
 * (`piframe-ext://`) and Node/JSDOM test environments.
 */
export function configurePdfWorkerSrc(baseUrl?: string): string {
  const url = resolvePdfWorkerUrl(baseUrl)
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = url
  }
  return url
}

export interface ManagedPdfWorker {
  worker: PDFWorker
  destroy: () => void
}

async function fetchWorkerScript(url: string): Promise<string> {
  if (cachedWorkerSourcePromise && cachedWorkerSourceUrl === url) {
    return cachedWorkerSourcePromise
  }
  cachedWorkerSourceUrl = url
  cachedWorkerSourcePromise = fetch(url)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`Failed to load PDF worker (${response.status})`)
      }
      return response.text()
    })
    .catch((err) => {
      if (cachedWorkerSourceUrl === url) {
        cachedWorkerSourceUrl = null
        cachedWorkerSourcePromise = null
      }
      throw err
    })
  return cachedWorkerSourcePromise
}

/** Clear cached worker script text (used by unit tests). */
export function resetPdfWorkerCache(): void {
  cachedWorkerSourceUrl = null
  cachedWorkerSourcePromise = null
}

/**
 * Create a PDF.js `PDFWorker` backed by a same-origin `blob:` module Worker
 * fetched from `new URL('./pdf.worker.mjs', import.meta.url).href`.
 *
 * Why: Electron renders the app from `file://` or `http://localhost:*`, while extensions
 * load from `piframe-ext://`. Chromium blocks direct `new Worker('piframe-ext://...')`
 * via Same-Origin Policy even with CORS, whereas `fetch('piframe-ext://...')` + `blob:`
 * Worker succeeds with zero external CDN requests.
 *
 * In environments without Web Worker / Blob URL support (such as JSDOM unit tests),
 * returns `null` so `pdfjsLib.getDocument({ data })` falls back cleanly.
 */
export async function createManagedPdfWorker(baseUrl?: string): Promise<ManagedPdfWorker | null> {
  const workerUrl = configurePdfWorkerSrc(baseUrl)
  if (
    typeof Worker !== 'function' ||
    typeof fetch !== 'function' ||
    typeof Blob !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof pdfjsLib.PDFWorker?.create !== 'function'
  ) {
    return null
  }

  let blobUrl: string | null = null
  let port: Worker | null = null
  try {
    const source = await fetchWorkerScript(workerUrl)
    blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    port = new Worker(blobUrl, { type: 'module' })
    const worker = pdfjsLib.PDFWorker.create({ port })
    return {
      worker,
      destroy: () => {
        try {
          worker.destroy()
        } catch {
          // Best-effort worker teardown.
        }
        try {
          port?.terminate()
        } catch {
          // Best-effort worker termination.
        }
        if (blobUrl && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(blobUrl)
        }
      }
    }
  } catch {
    if (port) {
      try {
        port.terminate()
      } catch {
        // Ignore.
      }
    }
    if (blobUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(blobUrl)
    }
    return null
  }
}
