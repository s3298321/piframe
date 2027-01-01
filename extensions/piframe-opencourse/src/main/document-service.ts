/**
 * Local PDF library stored purely as files under `<project>/.pi/piframe-extension-data/piframe-opencourse/documents/<id>/`:
 *   - `document.pdf` — original imported PDF bytes
 *   - `meta.json`    — DocumentMeta (title, pages, sections, progress, overview, index status)
 *   - `pages.json`   — extracted page text map for file-based search & Pi reading tools
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  DOCUMENT_INDEX_VERSION,
  MAX_PAGE_TEXT,
  type DocumentImportResult,
  type DocumentSearch,
  type DocumentSection,
  type DocumentSummary,
  type DocumentView
} from '../shared/types'
import { searchDocumentPages } from '../core/documents/search'
import {
  atomicWriteJson,
  documentDir,
  documentMetaPath,
  documentPagesPath,
  documentPdfAssetUrl,
  documentPdfPath,
  documentsRoot,
  readJsonFile
} from './paths'

export interface StoredDocumentMeta extends DocumentSummary {
  sections: DocumentSection[]
  lastPage: number
  indexVersion: number
}

export interface StoredDocumentPages {
  version: number
  pages: Record<string, string>
}

const MAX_PDF_BYTES = 512 * 1024 * 1024 // 512 MiB

export class DocumentService {
  private readonly projectPath: string
  private readonly workerScriptPath: string
  private readonly onChanged?: (documentId: string) => void
  private readonly workers = new Map<string, Worker>()

  constructor(options: {
    projectPath: string
    workerScriptPath: string
    onChanged?: (documentId: string) => void
  }) {
    this.projectPath = options.projectPath
    this.workerScriptPath = options.workerScriptPath
    this.onChanged = options.onChanged
  }

  private readMeta(id: string): StoredDocumentMeta | null {
    return readJsonFile<StoredDocumentMeta>(documentMetaPath(this.projectPath, id))
  }

  private writeMeta(meta: StoredDocumentMeta): void {
    atomicWriteJson(documentMetaPath(this.projectPath, meta.id), meta)
  }

  private readPages(id: string): StoredDocumentPages {
    const stored = readJsonFile<StoredDocumentPages>(documentPagesPath(this.projectPath, id))
    if (stored && typeof stored.pages === 'object' && stored.pages !== null) {
      return stored
    }
    return { version: DOCUMENT_INDEX_VERSION, pages: {} }
  }

  private toSummary(meta: StoredDocumentMeta): DocumentSummary {
    return {
      id: meta.id,
      title: meta.title,
      description: meta.description ?? '',
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      bytes: meta.bytes,
      fingerprint: meta.fingerprint,
      pages: meta.pages,
      indexedPages: meta.indexedPages,
      searchablePages: meta.searchablePages,
      status: meta.status,
      error: meta.error,
      readPage: meta.readPage,
      createdAt: meta.createdAt
    }
  }

  listDocuments(): DocumentSummary[] {
    const root = documentsRoot(this.projectPath)
    if (!existsSync(root)) return []
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      return []
    }
    const list: DocumentSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const meta = this.readMeta(entry.name)
      if (!meta) continue
      if (meta.status === 'indexing' && !this.workers.has(meta.id)) {
        this.startIndex(meta.id)
      }
      list.push(this.toSummary(meta))
    }
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    return list
  }

  getDocument(id: string): DocumentView {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('This document is no longer in your library.')
    if (
      (meta.status === 'indexing' ||
        (meta.status === 'ready' && meta.indexVersion !== DOCUMENT_INDEX_VERSION)) &&
      !this.workers.has(id)
    ) {
      this.startIndex(id)
    }
    return {
      ...this.toSummary(meta),
      sections: Array.isArray(meta.sections) ? meta.sections : [],
      lastPage: meta.lastPage ?? 1,
      pdfUrl: documentPdfAssetUrl(id)
    }
  }

  importDocumentBytes(filename: string, bytes: Uint8Array): DocumentImportResult {
    if (bytes.byteLength < 5 || bytes.byteLength > MAX_PDF_BYTES) {
      throw new Error('Choose a PDF file smaller than 512 MiB.')
    }
    const headerSlice = Buffer.from(bytes.subarray(0, Math.min(1024, bytes.byteLength)))
    if (!headerSlice.includes(Buffer.from('%PDF-'))) {
      throw new Error('This file is not a PDF document.')
    }

    const fingerprint = createHash('sha256').update(bytes).digest('hex')
    for (const existing of this.listDocuments()) {
      if (existing.fingerprint === fingerprint) {
        return { status: 'ok', document: existing, duplicate: true }
      }
    }

    const id = randomUUID()
    const dir = documentDir(this.projectPath, id)
    mkdirSync(dir, { recursive: true })

    const pdfPath = documentPdfPath(this.projectPath, id)
    writeFileSync(pdfPath, bytes)

    const cleanTitle =
      path
        .basename(filename || 'Untitled.pdf')
        .replace(/\.pdf$/i, '')
        .trim()
        .slice(0, 300) || 'Untitled PDF'

    const meta: StoredDocumentMeta = {
      id,
      title: cleanTitle,
      description: '',
      tags: [],
      bytes: bytes.byteLength,
      fingerprint,
      pages: 0,
      indexedPages: 0,
      searchablePages: 0,
      status: 'indexing',
      error: null,
      readPage: 0,
      lastPage: 1,
      sections: [],
      indexVersion: DOCUMENT_INDEX_VERSION,
      createdAt: new Date().toISOString()
    }
    this.writeMeta(meta)
    atomicWriteJson(documentPagesPath(this.projectPath, id), {
      version: DOCUMENT_INDEX_VERSION,
      pages: {}
    })

    this.startIndex(id)
    this.onChanged?.(id)
    return { status: 'ok', document: this.toSummary(meta), duplicate: false }
  }

  startIndex(id: string, password?: string): void {
    if (this.workers.has(id)) return
    const meta = this.readMeta(id)
    if (!meta) return
    if (!existsSync(this.workerScriptPath)) {
      // In unit-test mode without built worker bundle, leave indexing deferred cleanly.
      meta.status = 'error'
      meta.error = 'PDF indexing worker is not built yet. Run npm run build.'
      this.writeMeta(meta)
      this.onChanged?.(id)
      return
    }

    const pdfPath = documentPdfPath(this.projectPath, id)
    meta.status = 'indexing'
    meta.error = null
    meta.indexedPages = 0
    meta.searchablePages = 0
    meta.sections = []
    this.writeMeta(meta)

    const pagesStore: StoredDocumentPages = { version: DOCUMENT_INDEX_VERSION, pages: {} }
    let sections: DocumentSection[] = []
    let finished = false
    let titleOverridden = false

    const worker = new Worker(this.workerScriptPath, {
      workerData: { path: pdfPath, password }
    })
    this.workers.set(id, worker)

    const isCurrent = (): boolean =>
      this.workers.get(id) === worker && existsSync(documentMetaPath(this.projectPath, id))

    const fail = (message: string): void => {
      if (!isCurrent() || finished) return
      finished = true
      const latest = this.readMeta(id)
      if (latest) {
        latest.status = 'error'
        latest.error = message.slice(0, 500)
        this.writeMeta(latest)
      }
      this.workers.delete(id)
      void worker.terminate()
      this.onChanged?.(id)
    }

    worker.on(
      'message',
      (msg: {
        type: string
        pages?: number
        title?: string | null
        sections?: DocumentSection[]
        page?: number
        text?: string
        headings?: DocumentSection[]
        message?: string
        version?: number
      }) => {
        if (!isCurrent()) {
          void worker.terminate()
          return
        }
        try {
          if (msg.type === 'metadata') {
            sections = msg.sections ?? []
            const latest = this.readMeta(id)
            if (latest) {
              latest.pages = msg.pages ?? latest.pages
              if (msg.title && !titleOverridden && latest.title === meta.title) {
                latest.title = msg.title
                titleOverridden = true
              }
              latest.sections = sections
              this.writeMeta(latest)
            }
            this.onChanged?.(id)
          } else if (msg.type === 'page') {
            const pageNum = msg.page!
            const text = (msg.text ?? '').slice(0, MAX_PAGE_TEXT)
            pagesStore.pages[String(pageNum)] = text
            if (msg.headings?.length) {
              sections = [...sections, ...msg.headings].slice(0, 2000)
            }
            const indexedCount = Object.keys(pagesStore.pages).length
            const searchableCount = Object.values(pagesStore.pages).filter((t) => t.length > 0).length
            if (pageNum % 15 === 0 || pageNum === 1) {
              atomicWriteJson(documentPagesPath(this.projectPath, id), pagesStore)
              const latest = this.readMeta(id)
              if (latest) {
                latest.indexedPages = indexedCount
                latest.searchablePages = searchableCount
                latest.sections = sections
                this.writeMeta(latest)
              }
              this.onChanged?.(id)
            }
            worker.postMessage('next')
          } else if (msg.type === 'done') {
            finished = true
            atomicWriteJson(documentPagesPath(this.projectPath, id), pagesStore)
            const latest = this.readMeta(id)
            if (latest) {
              latest.indexedPages = Object.keys(pagesStore.pages).length
              latest.searchablePages = Object.values(pagesStore.pages).filter((t) => t.length > 0).length
              latest.sections = sections
              latest.status = 'ready'
              latest.error = null
              latest.indexVersion = msg.version ?? DOCUMENT_INDEX_VERSION
              this.writeMeta(latest)
            }
            this.workers.delete(id)
            this.onChanged?.(id)
          } else if (msg.type === 'error') {
            fail(msg.message ?? 'PDF indexing failed.')
          }
        } catch (err) {
          fail((err as Error).message)
        }
      }
    )

    worker.on('error', (err) => fail(`PDF indexing failed: ${err.message}`))
    worker.on('exit', (code) => {
      if (!finished) fail(`PDF indexing stopped (${code}). Reopen or retry this document.`)
    })
  }

  async retryIndex(id: string, password?: string): Promise<void> {
    const existing = this.workers.get(id)
    if (existing) {
      this.workers.delete(id)
      await existing.terminate()
    }
    this.startIndex(id, password)
    this.onChanged?.(id)
  }

  renameDocument(id: string, title: string): DocumentView {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('Document not found.')
    const clean = title.trim()
    if (!clean || clean.length > 300) {
      throw new Error('Enter a document title between 1 and 300 characters.')
    }
    meta.title = clean
    this.writeMeta(meta)
    this.onChanged?.(id)
    return this.getDocument(id)
  }

  updateOverview(
    id: string,
    patch: { title?: string; description?: string; tags?: string[] }
  ): DocumentView {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('Document not found.')
    if (patch.title !== undefined) {
      const clean = patch.title.trim()
      if (!clean || clean.length > 300) {
        throw new Error('Enter a document title between 1 and 300 characters.')
      }
      meta.title = clean
    }
    if (patch.description !== undefined) {
      meta.description = patch.description.slice(0, 20_000)
    }
    if (patch.tags !== undefined) {
      meta.tags = patch.tags
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 30)
    }
    this.writeMeta(meta)
    this.onChanged?.(id)
    return this.getDocument(id)
  }

  setPage(id: string, page: number): void {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('Document not found.')
    if (!Number.isSafeInteger(page) || page < 1 || (meta.pages > 0 && page > meta.pages)) {
      throw new Error('Invalid page number.')
    }
    meta.lastPage = page
    this.writeMeta(meta)
  }

  setProgress(id: string, page: number): DocumentView {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('Document not found.')
    if (!Number.isSafeInteger(page) || page < 0 || (meta.pages > 0 && page > meta.pages)) {
      throw new Error('Invalid page number.')
    }
    meta.readPage = page
    this.writeMeta(meta)
    this.onChanged?.(id)
    return this.getDocument(id)
  }

  searchDocument(id: string, query: string, cursor = 0): DocumentSearch {
    const meta = this.readMeta(id)
    if (!meta) throw new Error('Document not found.')
    const stored = this.readPages(id)
    return searchDocumentPages(
      stored.pages,
      query,
      {
        indexedPages: meta.indexedPages,
        pages: meta.pages,
        complete: meta.status === 'ready'
      },
      cursor
    )
  }

  async removeDocument(id: string): Promise<void> {
    const worker = this.workers.get(id)
    if (worker) {
      this.workers.delete(id)
      await worker.terminate()
    }
    rmSync(documentDir(this.projectPath, id), { recursive: true, force: true })
    this.onChanged?.(id)
  }

  async dispose(): Promise<void> {
    const list = [...this.workers.values()]
    this.workers.clear()
    await Promise.allSettled(list.map((w) => w.terminate()))
  }
}
