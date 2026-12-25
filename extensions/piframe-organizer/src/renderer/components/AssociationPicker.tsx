import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { IconButton, Input, Select } from '@piframe/ui/react'
import type {
  AddAssociationInput,
  AssociationRepertoireItem,
  AssociationSourceDescriptor,
  TacticalAssociation
} from '../../shared/types'

export interface AssociationPickerProps {
  existingAssociations: TacticalAssociation[]
  listSources: () => Promise<AssociationSourceDescriptor[]>
  listRepertoire: (source: string) => Promise<AssociationRepertoireItem[]>
  onSourcesChanged?: (handler: () => void) => () => void
  onAttach: (input: AddAssociationInput) => Promise<boolean | void> | boolean | void
}

export function AssociationPicker({
  existingAssociations,
  listSources,
  listRepertoire,
  onSourcesChanged,
  onAttach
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
      setItems([])
      setLoading(false)
      setError(null)
      setQuery('')
      return
    }
    const reqId = ++reqIdRef.current
    setLoading(true)
    setError(null)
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
    <div className="org-assoc-picker">
      <div className="org-assoc-picker-controls">
        <Select
          controlSize="sm"
          aria-label="Association source"
          value={selectedSource}
          onChange={(event) => setSelectedSource(event.target.value)}
        >
          <option value="">Add association from source...</option>
          {sources.map((src) => (
            <option key={src.source} value={src.source}>
              {src.label}
            </option>
          ))}
        </Select>
        {selectedSource && (
          <Input
            controlSize="sm"
            placeholder="Filter..."
            aria-label="Filter associations"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
      </div>

      {selectedSource && (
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
      )}
    </div>
  )
}
