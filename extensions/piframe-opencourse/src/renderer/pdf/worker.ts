import * as pdfjsLib from 'pdfjs-dist'
import type { PDFWorker } from 'pdfjs-dist'

const WORKER_FILENAME = './pdf.worker.mjs'
let cachedWorkerSourceUrl: string | null = null
let cachedWorkerSourcePromise: Promise<string> | null = null

export function resolvePdfWorkerUrl(baseUrl: string = import.meta.url): string {
  try {
    return new URL(WORKER_FILENAME, baseUrl).href
  } catch {
    return WORKER_FILENAME
  }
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
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load PDF worker (${res.status})`)
      return res.text()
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

export async function createManagedPdfWorker(
  baseUrl?: string
): Promise<ManagedPdfWorker | null> {
  const workerUrl = resolvePdfWorkerUrl(baseUrl)
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
  }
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
          // ignore
        }
        try {
          port?.terminate()
        } catch {
          // ignore
        }
        if (blobUrl) {
          try {
            URL.revokeObjectURL(blobUrl)
          } catch {
            // ignore
          }
        }
      }
    }
  } catch {
    try {
      port?.terminate()
    } catch {
      // ignore
    }
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl)
      } catch {
        // ignore
      }
    }
    return null
  }
}
