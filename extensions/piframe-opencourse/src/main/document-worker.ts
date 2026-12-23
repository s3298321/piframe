/**
 * Node worker thread for extracting PDF metadata, outline/sections, and per-page text
 * without blocking Electron main.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { open } from 'node:fs/promises'
import { DOCUMENT_INDEX_VERSION, type DocumentSection } from '../shared/types'
import { pageHeadings, pageText, type PdfTextItem } from '../core/documents/text'

async function runIndex(): Promise<void> {
  const port = parentPort!
  const { path: filePath, password } = workerData as { path: string; password?: string }
  const file = await open(filePath, 'r')
  let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined

  try {
    const { getDocument, PDFDataRangeTransport } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const { size } = await file.stat()
    const read = async (begin: number, end: number): Promise<Uint8Array> => {
      const buffer = new Uint8Array(end - begin)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, begin)
      if (bytesRead !== buffer.length) throw new Error('The PDF ended unexpectedly.')
      return buffer
    }

    class LocalRange extends PDFDataRangeTransport {
      requestDataRange(begin: number, end: number): void {
        void read(begin, end)
          .then((data) => this.onDataRange(begin, data))
          .catch((error: unknown) => {
            void task?.destroy()
            port.postMessage({
              type: 'error',
              message: error instanceof Error ? error.message : String(error)
            })
          })
      }
    }

    const range = new LocalRange(size, await read(0, Math.min(size, 65_536)))
    task = getDocument({
      range,
      password,
      disableAutoFetch: true,
      disableStream: true,
      useSystemFonts: false,
      disableFontFace: true,
      useWorkerFetch: false
    })

    const pdf = await task.promise
    if (pdf.numPages > 100_000) throw new Error('This PDF exceeds the 100,000 page limit.')

    const metadata = await pdf.getMetadata().catch(() => null)
    const rawTitle = (metadata?.info as { Title?: unknown } | undefined)?.Title
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim().slice(0, 300) : null

    const outline = await pdf.getOutline().catch(() => null)
    const sections: DocumentSection[] = []

    const visit = async (entries: NonNullable<typeof outline>, depth: number): Promise<void> => {
      for (const entry of entries) {
        if (sections.length >= 2000 || depth > 12) return
        try {
          const dest =
            typeof entry.dest === 'string' ? await pdf.getDestination(entry.dest) : entry.dest
          if (dest) {
            const page =
              typeof dest[0] === 'number' ? dest[0] + 1 : (await pdf.getPageIndex(dest[0])) + 1
            if (page >= 1 && page <= pdf.numPages) {
              const y =
                dest[1]?.name === 'XYZ' ? dest[3] : dest[1]?.name === 'FitH' ? dest[2] : null
              let top: number | undefined
              if (typeof y === 'number') {
                const target = await pdf.getPage(page)
                top = Math.max(0, target.getViewport({ scale: 1 }).convertToViewportPoint(0, y)[1]!)
              }
              sections.push({
                id: `outline-${sections.length}`,
                title: entry.title.slice(0, 200),
                page,
                depth,
                ...(top !== undefined ? { top } : {})
              })
            }
          }
        } catch {
          // Ignore malformed bookmark.
        }
        await visit(entry.items, depth + 1)
      }
    }

    if (outline) await visit(outline, 0)
    const hasOutline = sections.length > 0

    port.postMessage({ type: 'metadata', pages: pdf.numPages, title, sections })

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const items = content.items.filter(
        (item): item is typeof item & PdfTextItem => 'str' in item
      )
      const headings = hasOutline
        ? []
        : pageHeadings(items, pageNumber, page.getViewport({ scale: 1 }).height)
      const acknowledged = new Promise<void>((resolve) => port.once('message', () => resolve()))
      port.postMessage({ type: 'page', page: pageNumber, text: pageText(items), headings })
      await acknowledged
      page.cleanup()
    }

    port.postMessage({ type: 'done', version: DOCUMENT_INDEX_VERSION })
  } finally {
    await task?.destroy()
    await file.close()
  }
}

void runIndex().catch((error: unknown) => {
  const err = error as { name?: string; message?: string } | undefined
  const message =
    err?.name === 'PasswordException'
      ? 'This PDF needs a password. Unlock it to build its text index.'
      : `Could not read this PDF: ${err?.message ?? 'Unknown error'}`
  parentPort?.postMessage({ type: 'error', message })
})
