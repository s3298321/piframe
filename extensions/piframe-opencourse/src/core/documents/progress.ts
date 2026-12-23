import type { DocumentSummary } from '../../shared/types'

export function documentProgressPercent(doc: Pick<DocumentSummary, 'pages' | 'readPage'>): number {
  if (!doc.pages || doc.pages <= 0 || !doc.readPage || doc.readPage <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((doc.readPage / doc.pages) * 100)))
}
