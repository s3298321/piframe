import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { Badge, Banner, IconButton, LoadingState, SearchInput, Tabs } from '@piframe/ui/react'
import { documentProgressPercent } from '../../core/documents/progress'
import type { DocumentSummary, ExtensionServicesApi } from '../../shared/types'
import {
  AssociateTacticalMenu,
  formatOpenCourseAssociationReference
} from '../components/AssociateTacticalMenu'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

export function DocumentsView({
  client,
  navigate,
  coursesCount,
  documentsCount,
  onSelectTab,
  onCountChange,
  services
}: {
  client: OpenCourseClient
  navigate: (screen: Screen) => void
  coursesCount?: number
  documentsCount?: number
  onSelectTab: (tab: 'courses' | 'documents') => void
  onCountChange?: (count: number) => void
  services?: ExtensionServicesApi
}): JSX.Element {
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'incomplete' | 'completed' | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(() => {
    void client
      .listDocuments()
      .then((list) => {
        setDocuments(list)
        onCountChange?.(list.length)
      })
      .catch((err: Error) => setError(err.message))
  }, [client, onCountChange])

  useEffect(() => {
    refresh()
    return client.onDocumentsChanged(refresh)
  }, [client, refresh])

  const importPdfFile = async (file: File): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const res = await client.importDocumentBytes(file.name, bytes)
      if (res.status === 'ok') {
        navigate({ name: 'document', documentId: res.document.id })
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
      setDragging(false)
    }
  }

  const allDocs = documents ?? []
  const visible = allDocs.filter(
    (doc) =>
      doc.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) &&
      (filter === null || (filter === 'completed') === (documentProgressPercent(doc) === 100))
  )

  return (
    <div className="body">
      <main
        className={`content content-glass scroll documents-library${dragging ? ' documents-drop-active' : ''}`}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDrop={(event) => {
          event.preventDefault()
          if (!busy && event.dataTransfer.files[0]) void importPdfFile(event.dataTransfer.files[0])
          setDragging(false)
        }}
      >
        <div className="library">
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,application/pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void importPdfFile(file)
            }}
          />

          <div className="library-head">
            <div>
              <h1>Your content</h1>
            </div>
          </div>

          <div className="library-search">
            <SearchInput
              surface="card"
              aria-label="Find a document"
              placeholder="Search documents…"
              value={query}
              onValueChange={setQuery}
            />
          </div>

          <div className="course-source-bar">
            <Tabs
              value="documents"
              items={[
                { id: 'courses', label: 'Courses', count: coursesCount },
                { id: 'documents', label: 'Documents', count: documents !== null ? allDocs.length : documentsCount }
              ]}
              onChange={onSelectTab}
              ariaLabel="Your content"
            />
          </div>

          {error && (
            <Banner tone="err" onDismiss={() => setError(null)}>
              {error}
            </Banner>
          )}

          <div className="documents-library-list">
            <div className="course-status-filters" role="group" aria-label="Filter documents by status">
              {(['incomplete', 'completed'] as const).map((value) => {
                const label = value === 'incomplete' ? 'To read' : 'Completed'
                return (
                  <button
                    key={value}
                    type="button"
                    className="course-status-filter"
                    aria-label={label}
                    aria-pressed={filter === value}
                    title={
                      filter === value ? `${label} · Click to show all documents` : label
                    }
                    disabled={documents === null}
                    onClick={() => setFilter(filter === value ? null : value)}
                  >
                    <span
                      className={`course-status-circle ${value === 'incomplete' ? 'not-started' : 'completed'}`}
                      aria-hidden="true"
                    >
                      {value === 'completed' && (
                        <svg viewBox="0 0 16 16">
                          <path d="m4 8 3 3 5-6" />
                        </svg>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>

            <div>
              {documents === null ? (
                <LoadingState label="Loading documents…" />
              ) : allDocs.length === 0 ? (
                <div className="empty-library document-empty">
                  <span className="document-glyph" aria-hidden="true">
                    ▤
                  </span>
                  <h3>Bring something to read</h3>
                  <p>No documents imported yet. Import a PDF or drop one here.</p>
                </div>
              ) : visible.length === 0 ? (
                <p className="meta">No documents match this filter.</p>
              ) : (
                <div className="documents-cards">
                  {visible.map((document) => (
                    <article className="document-card" key={document.id}>
                      <button
                        type="button"
                        className="document-card-open"
                        onClick={() =>
                          navigate({ name: 'documentOverview', documentId: document.id })
                        }
                      >
                        <span className="document-glyph" aria-hidden="true">
                          ▤
                        </span>
                        <div>
                          <h3>{document.title}</h3>
                          <div className="course-card-origin">
                            <Badge>Local</Badge>
                          </div>
                          <div className="meta">
                            {document.pages ? `${document.pages} pages · ` : ''}
                            {(document.bytes / 1024 / 1024).toFixed(1)} MB
                          </div>
                          <div className="meta">
                            {documentProgressPercent(document)}% read
                            {document.status === 'indexing'
                              ? ' · Building search index…'
                              : document.status === 'error'
                                ? ' · Text index unavailable'
                                : document.searchablePages === 0
                                  ? ' · Image-only PDF'
                                  : ''}
                          </div>
                        </div>
                      </button>
                      <AssociateTacticalMenu
                        services={services}
                        kind="document"
                        reference={formatOpenCourseAssociationReference('document', document.id)}
                        name={document.title}
                        variant="icon"
                        className="document-card-menu"
                      />
                    </article>
                  ))}
                </div>
              )}
            </div>

            <div className="library-add-rail">
              <div className="library-add-sticky">
                <IconButton
                  icon="plus"
                  iconSize={16}
                  pill
                  className="library-add-button"
                  disabled={busy}
                  aria-label={busy ? 'Importing document…' : 'Import document'}
                  tooltip={busy ? 'Importing document…' : 'Import document'}
                  onClick={() => fileRef.current?.click()}
                />
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
