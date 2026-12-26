import { useCallback, useEffect, useState, type JSX } from 'react'
import { Badge, Banner, Button, ConfirmDialog, Input, LoadingState, PillBar } from '@piframe/ui/react'
import { documentProgressPercent } from '../../core/documents/progress'
import type { DocumentView, ExtensionServicesApi } from '../../shared/types'
import {
  AssociateTacticalMenu,
  formatOpenCourseAssociationReference
} from '../components/AssociateTacticalMenu'
import { DocumentReviewControls } from '../components/PersonalCardsModal'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

export function DocumentOverviewView({
  documentId,
  client,
  navigate,
  services
}: {
  documentId: string
  client: OpenCourseClient
  onOpenExternal?: (url: string) => Promise<void>
  navigate: (screen: Screen) => void
  services?: ExtensionServicesApi
}): JSX.Element {
  const [doc, setDoc] = useState<DocumentView | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [removing, setRemoving] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    void client
      .getDocument(documentId)
      .then((d) => {
        setDoc(d)
        setTitleDraft(d.title)
      })
      .catch((err: Error) => setError(err.message))
  }, [client, documentId])

  useEffect(() => {
    load()
    return client.onDocumentsChanged((id) => {
      if (!id || id === documentId) load()
    })
  }, [client, documentId, load])

  const performRemove = async (): Promise<void> => {
    if (!doc || removing) return
    setRemoving(true)
    setError(null)
    try {
      await client.removeDocument(documentId)
      navigate({ name: 'documents' })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRemoving(false)
    }
  }

  const saveTitle = async (): Promise<void> => {
    if (!titleDraft.trim() || !doc) return
    try {
      const updated = await client.renameDocument(documentId, titleDraft.trim())
      setDoc(updated)
      setEditingTitle(false)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const openAt = (page: number): void => {
    void client
      .setDocumentPage(documentId, page)
      .catch(() => undefined)
      .finally(() => navigate({ name: 'document', documentId, initialPage: page }))
  }

  if (!doc) {
    return (
      <div className="body">
        <div className="content content-glass scroll">
          <div className="detail">
            {error ? <Banner tone="err">{error}</Banner> : <LoadingState label="Loading document…" />}
          </div>
        </div>
      </div>
    )
  }

  const percent = documentProgressPercent(doc)
  const started = doc.readPage > 0 || doc.lastPage > 1

  return (
    <div className="body">
      <div className="content content-glass scroll">
        <div className="detail document-detail">
          <div className="course-server-toolbar">
            <div className="course-card-origin course-origin-line">
              <Badge>Local</Badge>
            </div>
            <PillBar className="actions course-server-actions">
              <AssociateTacticalMenu
                services={services}
                kind="document"
                reference={formatOpenCourseAssociationReference('document', doc.id)}
                name={doc.title}
                variant="button"
              />
              <Button
                icon="edit"
                variant="secondary"
                onClick={() => setEditingTitle((v) => !v)}
              >
                {editingTitle ? 'Cancel rename' : 'Rename'}
              </Button>
              <Button
                icon="trash"
                variant="danger-subtle"
                disabled={removing}
                onClick={() => setConfirmDeleteOpen(true)}
              >
                Delete document
              </Button>
            </PillBar>
          </div>

          {editingTitle ? (
            <div className="pf-inline-form" style={{ marginBottom: '0.75rem' }}>
              <Input
                type="text"
                surface="control"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveTitle()
                  if (e.key === 'Escape') setEditingTitle(false)
                }}
              />
              <Button icon="check" variant="primary" onClick={() => void saveTitle()}>
                Save
              </Button>
            </div>
          ) : (
            <h1>{doc.title}</h1>
          )}

          <div style={{ margin: '0.5rem 0 0.75rem' }}>
            <DocumentReviewControls
              client={client}
              documentId={documentId}
              navigate={navigate}
              from={{ name: 'documentOverview', documentId }}
            />
          </div>

          <div className="meta">
            PDF · {doc.pages === 1 ? '1 page' : `${doc.pages} pages`} ·{' '}
            {(doc.bytes / 1024 / 1024).toFixed(1)} MB
            {doc.status === 'indexing'
              ? ' · Building search index…'
              : doc.status === 'error'
                ? ' · Text index unavailable'
                : doc.searchablePages === 0
                  ? ' · Image-only PDF'
                  : ''}
          </div>

          {error && (
            <Banner tone="err" onDismiss={() => setError(null)}>
              {error}
            </Banner>
          )}

          <div className="summary">
            <div className="course-progress">
              <div className="progress-bar">
                <span style={{ width: `${percent}%` }} />
              </div>
              <div className="meta" style={{ marginTop: '0.35rem' }}>
                {percent}% read
                {doc.readPage ? ` · read to page ${doc.readPage} of ${doc.pages}` : ''}
              </div>
            </div>
            <Button
              icon="play"
              variant="primary"
              className="course-continue"
              onClick={() => navigate({ name: 'document', documentId })}
            >
              {started ? 'Continue reading' : 'Start reading'}
            </Button>
          </div>

          {doc.sections.length > 0 && (
            <div className="panel">
              <h2>Contents</h2>
              {doc.sections.map((section) => (
                <button
                  type="button"
                  className="lesson-row document-outline-row"
                  key={section.id}
                  style={{ paddingLeft: `${0.5 + Math.min(section.depth, 4)}rem` }}
                  onClick={() => openAt(section.page)}
                >
                  <span>{section.title}</span>
                  <span className="mins">p. {section.page}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {confirmDeleteOpen && (
        <ConfirmDialog
          request={{
            title: `Delete “${doc.title}”?`,
            detail: 'This removes the document from your library. The original PDF is kept.',
            confirmLabel: 'Delete document',
            cancelLabel: 'Cancel',
            confirmIcon: 'trash',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmDeleteOpen(false)
            if (confirmed) void performRemove()
          }}
        />
      )}
    </div>
  )
}
