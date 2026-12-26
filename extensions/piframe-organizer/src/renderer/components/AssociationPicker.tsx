import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Icon, IconButton, Input, Menu, type MenuItem } from '@piframe/ui/react'
import type {
  AddAssociationInput,
  AssociationRepertoireItem,
  AssociationSourceDescriptor,
  TacticalAssociation
} from '../../shared/types'
import { getAssociationIcon } from './KanbanBoard'

export interface AssociationPickerProps {
  existingAssociations: TacticalAssociation[]
  listSources: () => Promise<AssociationSourceDescriptor[]>
  listRepertoire: (source: string) => Promise<AssociationRepertoireItem[]>
  onSourcesChanged?: (handler: () => void) => () => void
  onAttach: (input: AddAssociationInput) => Promise<boolean | void> | boolean | void
  onRemove: (associationId: string) => Promise<boolean | void> | boolean | void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

export function AssociationPicker({
  existingAssociations,
  listSources,
  listRepertoire,
  onSourcesChanged,
  onAttach,
  onRemove,
  onOpenAssociation
}: AssociationPickerProps): JSX.Element {
  const [sources, setSources] = useState<AssociationSourceDescriptor[]>([
    { source: 'filesystem', label: 'Filesystem' }
  ])
  const [selectedSource, setSelectedSource] = useState<string>('')
  const [items, setItems] = useState<AssociationRepertoireItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [attachingKey, setAttachingKey] = useState<string | null>(null)
  const reqIdRef = useRef(0)
  const filterInputRef = useRef<HTMLInputElement>(null)

  const pickerOpen = selectedSource !== ''

  const refreshSources = useCallback(async (): Promise<void> => {
    try {
      const next = await listSources()
      if (Array.isArray(next) && next.length > 0) {
        setSources(next)
        setSelectedSource((current) =>
          current && !next.some((item) => item.source === current) ? '' : current
        )
      }
    } catch {
      // Keep default Filesystem source available.
    }
  }, [listSources])

  useEffect(() => {
    void refreshSources()
    if (!onSourcesChanged) return
    return onSourcesChanged(() => {
      void refreshSources()
    })
  }, [refreshSources, onSourcesChanged])

  useEffect(() => {
    if (!selectedSource) {
      reqIdRef.current += 1
      setLoading(false)
      setError(null)
      setQuery('')
      return
    }
    const reqId = ++reqIdRef.current
    setLoading(true)
    setError(null)
    setQuery('')
    filterInputRef.current?.focus()
    void listRepertoire(selectedSource)
      .then((next) => {
        if (reqId !== reqIdRef.current) return
        setItems(Array.isArray(next) ? next : [])
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current) return
        setItems([])
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (reqId !== reqIdRef.current) return
        setLoading(false)
      })
  }, [selectedSource, listRepertoire])

  const attachedKeys = useMemo(() => {
    const set = new Set<string>()
    for (const assoc of existingAssociations) {
      set.add(`${assoc.source}\0${assoc.kind}\0${assoc.reference}`)
    }
    return set
  }, [existingAssociations])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.kind.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.reference.toLowerCase().includes(q)
    )
  }, [items, query])

  const activeSourceLabel =
    sources.find((src) => src.source === selectedSource)?.label ?? selectedSource

  const sourceMenuItems: MenuItem[] = sources.map((src) => ({
    id: `assoc-source:${src.source}`,
    label: src.label,
    onSelect: () => {
      setSelectedSource(src.source)
    }
  }))

  const handleAttach = async (item: AssociationRepertoireItem): Promise<void> => {
    const key = `${item.source}\0${item.kind}\0${item.reference}`
    if (attachingKey === key || attachedKeys.has(key)) return
    setAttachingKey(key)
    try {
      await onAttach({
        source: item.source,
        kind: item.kind,
        name: item.name,
        reference: item.reference
      })
    } finally {
      setAttachingKey((current) => (current === key ? null : current))
    }
  }

  return (
    <section className="org-section" data-field="associations">
      <div className="org-assoc-head">
        <div className="org-section-label">Associations</div>
        <div className="org-assoc-head-action">
          {pickerOpen ? (
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close association picker"
              tooltip="Close"
              onClick={() => setSelectedSource('')}
            />
          ) : (
            <Menu
              label={<Icon name="plus" size={14} />}
              ariaLabel="Add association"
              title="Add association"
              className="org-assoc-add-trigger"
              align="right"
              showCaret={false}
              items={sourceMenuItems}
            />
          )}
        </div>
      </div>

      <div className="org-assoc-body">
        <div
          className="org-assoc-shell"
          data-view="existing"
          data-open={String(!pickerOpen)}
          aria-hidden={pickerOpen || undefined}
          inert={pickerOpen || undefined}
        >
          <div className="org-assoc-shell-inner">
            {existingAssociations.length === 0 ? (
              <div className="org-muted-text">No linked files or resources yet.</div>
            ) : (
              <div className="org-assoc-list">
                {existingAssociations.map((assoc) => (
                  <div key={assoc.id} className="org-assoc-row">
                    <button
                      type="button"
                      className="org-assoc-chip"
                      title={assoc.reference}
                      onClick={() => onOpenAssociation(assoc)}
                    >
                      <Icon name={getAssociationIcon(assoc)} size={12} />
                      <span className="org-assoc-chip-label">{assoc.name}</span>
                    </button>
                    <IconButton
                      icon="close"
                      iconSize={11}
                      size="sm"
                      aria-label={`Remove ${assoc.name}`}
                      onClick={() => void onRemove(assoc.id)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div
          className="org-assoc-shell"
          data-view="picker"
          data-open={String(pickerOpen)}
          aria-hidden={!pickerOpen || undefined}
          inert={!pickerOpen || undefined}
        >
          <div className="org-assoc-shell-inner">
            <Input
              ref={filterInputRef}
              placeholder={
                activeSourceLabel ? `Filter ${activeSourceLabel.toLowerCase()}...` : 'Filter...'
              }
              aria-label="Filter associations"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setSelectedSource('')
                }
              }}
            />

            <div className="org-assoc-table-wrap">
              {loading ? (
                <div className="org-assoc-table-empty">Loading associations...</div>
              ) : error ? (
                <div className="org-assoc-table-empty org-assoc-table-error">{error}</div>
              ) : filteredItems.length === 0 ? (
                <div className="org-assoc-table-empty">
                  {items.length === 0
                    ? 'No associations offered by this source.'
                    : 'No matching associations.'}
                </div>
              ) : (
                <table className="org-assoc-table" aria-label="Available associations">
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Name</th>
                      <th>Reference</th>
                      <th aria-label="Attach" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => {
                      const key = `${item.source}\0${item.kind}\0${item.reference}`
                      const attached = attachedKeys.has(key)
                      const busy = attachingKey === key
                      return (
                        <tr key={key}>
                          <td className="org-assoc-col-kind">{item.kind}</td>
                          <td className="org-assoc-col-name" title={item.name}>
                            {item.name}
                          </td>
                          <td className="org-assoc-col-ref" title={item.reference}>
                            {item.reference}
                          </td>
                          <td className="org-assoc-col-action">
                            <IconButton
                              icon={attached ? 'check' : 'plus'}
                              iconSize={13}
                              size="sm"
                              disabled={attached || busy}
                              aria-label={attached ? `${item.name} attached` : `Attach ${item.name}`}
                              onClick={() => void handleAttach(item)}
                            />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
