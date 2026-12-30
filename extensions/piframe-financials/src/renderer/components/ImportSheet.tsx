/**
 * Origin-animated in-root Import & Migration Sheet:
 * - Bank CSV Upload (auto-detects CE, Revolut Consolidated, Revolut CFD, or Generic CSV column mapper)
 * - Migrate existing `finance-tracker` folder via browser `webkitdirectory` upload (no host path RPC)
 * - Import History (`import-manifest.json` + running-balance `quality-checks.csv`)
 */

import { useRef, useState, type ChangeEvent, type DragEvent, type JSX } from 'react'
import { Badge, Banner, Button, Icon, Input, SegmentedControl, Select } from '@piframe/ui/react'
import type {
  CsvAdapterSelection,
  CsvImportProfile,
  FinancialsSettings,
  FinancialsSnapshot,
  ImportLegacyResult,
  ImportRawCsvResult
} from '../../shared/types'
import { usePopupOriginMotion, type PopupOrigin } from '../popup-motion'
import type { FinancialsRpcClient } from '../rpc-client'

export interface ImportSheetProps {
  snapshot: FinancialsSnapshot
  rpcClient: FinancialsRpcClient
  origin: PopupOrigin | null
  onImported: (snap: FinancialsSnapshot) => void
  onClose: () => void
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function ImportSheet({
  snapshot,
  rpcClient,
  origin,
  onImported,
  onClose
}: ImportSheetProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const csvInputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const { animateClose } = usePopupOriginMotion({
    backdropRef,
    dialogRef,
    origin,
    openKey: 'import'
  })

  const [subtab, setSubtab] = useState<'csv' | 'migrate' | 'history'>('csv')
  const [adapter, setAdapter] = useState<CsvAdapterSelection>('auto')
  const [profileId, setProfileId] = useState<string>(snapshot.settings.csvProfiles[0]?.id ?? '')
  const [batchDate, setBatchDate] = useState<string>(new Date().toISOString().slice(0, 10))
  const [busy, setBusy] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Generic CSV quick-mapper state
  const [pendingGeneric, setPendingGeneric] = useState<{
    filename: string
    contentBase64: string
    headers: string[]
    sampleRows: string[][]
  } | null>(null)
  const [mapperDraft, setMapperDraft] = useState({
    name: 'Custom Bank CSV',
    bank: 'Custom Bank',
    account: 'Custom-EUR',
    delimiter: ',' as ',' | ';' | '\t',
    encoding: 'utf-8' as 'utf-8' | 'windows-1252',
    dateFormat: 'auto' as CsvImportProfile['dateFormat'],
    decimalSeparator: '.' as '.' | ',',
    defaultCurrency: snapshot.baseCurrency,
    dateCol: '',
    descCol: '',
    amountCol: ''
  })

  const handleClose = (): void => animateClose(onClose)

  const processCsvFile = async (file: File): Promise<void> => {
    setBusy(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const contentBase64 = arrayBufferToBase64(await file.arrayBuffer())
      try {
        const res: ImportRawCsvResult = await rpcClient.importRawCsv({
          filename: file.name,
          contentBase64,
          batchDate,
          adapter,
          profileId: adapter === 'generic-csv' ? profileId : undefined
        })
        setStatusMsg(
          `Imported ${file.name} (${res.adapter}): +${res.addedTransactions} transactions, ${res.deduplicatedTransactions} deduplicated, ${res.learnedOverridesCount} auto-matched.`
        )
        setPendingGeneric(null)
        onImported(res.snapshot)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/Unknown CSV schema/i.test(msg)) {
          const preview = await rpcClient.previewGenericCsv({
            contentBase64,
            delimiter: mapperDraft.delimiter,
            encoding: mapperDraft.encoding
          })
          setPendingGeneric({
            filename: file.name,
            contentBase64,
            headers: preview.headers,
            sampleRows: preview.sampleRows
          })
          setMapperDraft((prev) => ({
            ...prev,
            dateCol: preview.headers[0] ?? '',
            descCol: preview.headers[1] ?? '',
            amountCol: preview.headers[2] ?? ''
          }))
          setErrorMsg('Unrecognized bank schema — map columns below to import and save a profile.')
        } else {
          setErrorMsg(msg)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  const handleCsvFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await processCsvFile(file)
    } finally {
      e.target.value = ''
    }
  }

  const handleCsvDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragActive(false)
    if (busy) return
    const file = e.dataTransfer?.files?.[0]
    if (file) {
      void processCsvFile(file)
    }
  }

  const handleSaveAndImportGeneric = async (): Promise<void> => {
    if (!pendingGeneric) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const newProfile: CsvImportProfile = {
        id: `prof-${Date.now().toString(36)}`,
        name: mapperDraft.name.trim() || 'Custom Bank',
        bank: mapperDraft.bank.trim() || 'Custom Bank',
        account: mapperDraft.account.trim() || 'Custom-EUR',
        delimiter: mapperDraft.delimiter,
        encoding: mapperDraft.encoding,
        skipRows: 0,
        dateFormat: mapperDraft.dateFormat,
        decimalSeparator: mapperDraft.decimalSeparator,
        defaultCurrency: mapperDraft.defaultCurrency.toUpperCase() || snapshot.baseCurrency,
        columns: {
          date: mapperDraft.dateCol,
          description: mapperDraft.descCol,
          amount: mapperDraft.amountCol
        }
      }
      const nextProfiles = [...snapshot.settings.csvProfiles, newProfile]
      await rpcClient.updateSettings({ csvProfiles: nextProfiles } as Partial<FinancialsSettings>)
      const res = await rpcClient.importRawCsv({
        filename: pendingGeneric.filename,
        contentBase64: pendingGeneric.contentBase64,
        batchDate,
        adapter: 'generic-csv',
        profileId: newProfile.id
      })
      setPendingGeneric(null)
      setStatusMsg(
        `Saved profile "${newProfile.name}" and imported +${res.addedTransactions} transactions.`
      )
      onImported(res.snapshot)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleLegacyFolderPick = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    setBusy(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const files: Array<{ relPath: string; contentBase64: string }> = []
      for (let i = 0; i < fileList.length; i++) {
        const f = fileList[i]
        const rawRel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
        // Strip top-level folder prefix so "finance-tracker/raw/x.csv" -> "raw/x.csv"
        const parts = rawRel.replaceAll('\\', '/').split('/')
        const stripped = parts.length > 1 ? parts.slice(1).join('/') : rawRel
        const lower = stripped.toLowerCase()
        if (
          lower.startsWith('raw/') ||
          lower.startsWith('config/') ||
          lower.startsWith('state/') ||
          lower === 'data/latest-quotes.json' ||
          lower.startsWith('data/valuation-history/')
        ) {
          files.push({
            relPath: stripped,
            contentBase64: arrayBufferToBase64(await f.arrayBuffer())
          })
        }
      }
      const res: ImportLegacyResult = await rpcClient.importLegacyFiles({ files })
      setStatusMsg(
        `Migrated ${res.importedRawFiles} raw CSVs, ${res.importedOverrides} overrides, ${res.importedCashSnapshots} cash snapshots, ${res.importedHoldingSnapshots} holding snapshots.`
      )
      onImported(res.snapshot)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      e.target.value = ''
    }
  }

  return (
    <div
      ref={backdropRef}
      className="fin-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div ref={dialogRef} className="fin-sheet-dialog" role="dialog" aria-label="Import & Migration">
        <div className="fin-sheet-header">
          <div className="fin-inline-group">
            <h3 className="fin-section-title">Import & Migration</h3>
            <SegmentedControl
              ariaLabel="Import mode"
              value={subtab}
              onChange={(v) => setSubtab(v as 'csv' | 'migrate' | 'history')}
              options={[
                { value: 'csv', label: 'Bank CSV' },
                { value: 'migrate', label: 'Migrate Folder' },
                { value: 'history', label: `Manifest (${snapshot.manifest.length})` }
              ]}
            />
          </div>
          <Button variant="ghost" size="sm" onClick={handleClose}>
            Close
          </Button>
        </div>

        <div className="fin-sheet-body">
          {statusMsg ? <Banner tone="ok">{statusMsg}</Banner> : null}
          {errorMsg ? <Banner tone="err">{errorMsg}</Banner> : null}

          {subtab === 'csv' ? (
            <>
              <div className="fin-sheet-inset">
                <div className="fin-form-grid">
                  <div className="fin-field">
                    <label>Adapter</label>
                    <Select
                      controlSize="sm"
                      value={adapter}
                      onChange={(e) => setAdapter(e.target.value as CsvAdapterSelection)}
                    >
                      <option value="auto">Auto-detect (CE, Revolut, Revolut CFD)</option>
                      <option value="caisse-epargne-fr">Caisse d’épargne (CP1252 ;)</option>
                      <option value="revolut-consolidated-fr">Revolut Consolidated (FR)</option>
                      <option value="revolut-cfd-statement">Revolut CFD Statement</option>
                      <option value="generic-csv">Generic CSV Profile</option>
                    </Select>
                  </div>
                  <div className="fin-field">
                    <label>Batch Date Subfolder</label>
                    <Input
                      controlSize="sm"
                      value={batchDate}
                      onChange={(e) => setBatchDate(e.target.value)}
                    />
                  </div>
                  {adapter === 'generic-csv' ? (
                    <div className="fin-field">
                      <label>Saved Profile</label>
                      <Select
                        controlSize="sm"
                        value={profileId}
                        onChange={(e) => setProfileId(e.target.value)}
                      >
                        {snapshot.settings.csvProfiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.account})
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                </div>

                <div
                  className={`fin-dropzone${dragActive ? ' is-dragover' : ''}${busy ? ' is-disabled' : ''}`}
                  role="button"
                  tabIndex={busy ? -1 : 0}
                  onClick={() => {
                    if (!busy) csvInputRef.current?.click()
                  }}
                  onKeyDown={(e) => {
                    if (!busy && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      csvInputRef.current?.click()
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault()
                    if (!busy) setDragActive(true)
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleCsvDrop}
                >
                  <input
                    ref={csvInputRef}
                    className="fin-sr-file-input"
                    type="file"
                    accept=".csv,text/csv"
                    disabled={busy}
                    aria-label="Upload bank CSV"
                    onChange={(e) => void handleCsvFileChange(e)}
                  />
                  <div className="fin-dropzone-icon" aria-hidden="true">
                    <Icon name="upload" size={18} />
                  </div>
                  <div className="fin-dropzone-title">
                    {busy ? 'Importing statement…' : 'Drop a bank CSV here, or browse'}
                  </div>
                  <p className="fin-subtitle">
                    Original bytes are archived immutably in{' '}
                    <code className="fin-mono">raw/{batchDate}/</code>
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      csvInputRef.current?.click()
                    }}
                  >
                    {busy ? 'Importing…' : 'Choose CSV File'}
                  </Button>
                </div>
              </div>

              {pendingGeneric ? (
                <div className="fin-sheet-inset">
                  <h4 className="fin-section-title">Generic CSV Column Mapper ({pendingGeneric.filename})</h4>
                  <div className="fin-form-grid">
                    <div className="fin-field">
                      <label>Profile Name</label>
                      <Input
                        controlSize="sm"
                        value={mapperDraft.name}
                        onChange={(e) => setMapperDraft({ ...mapperDraft, name: e.target.value })}
                      />
                    </div>
                    <div className="fin-field">
                      <label>Account Name</label>
                      <Input
                        controlSize="sm"
                        value={mapperDraft.account}
                        onChange={(e) => setMapperDraft({ ...mapperDraft, account: e.target.value })}
                      />
                    </div>
                    <div className="fin-field">
                      <label>Date Column</label>
                      <Select
                        controlSize="sm"
                        value={mapperDraft.dateCol}
                        onChange={(e) => setMapperDraft({ ...mapperDraft, dateCol: e.target.value })}
                      >
                        {pendingGeneric.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="fin-field">
                      <label>Description Column</label>
                      <Select
                        controlSize="sm"
                        value={mapperDraft.descCol}
                        onChange={(e) => setMapperDraft({ ...mapperDraft, descCol: e.target.value })}
                      >
                        {pendingGeneric.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="fin-field">
                      <label>Amount Column</label>
                      <Select
                        controlSize="sm"
                        value={mapperDraft.amountCol}
                        onChange={(e) => setMapperDraft({ ...mapperDraft, amountCol: e.target.value })}
                      >
                        {pendingGeneric.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  <div className="fin-inline-group">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleSaveAndImportGeneric()}
                    >
                      Save Profile & Import
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {subtab === 'migrate' ? (
            <div className="fin-sheet-inset">
              <h4 className="fin-section-title">
                Migrate Existing <code className="fin-mono">finance-tracker</code> Folder
              </h4>
              <p className="fin-subtitle">
                Pick your existing folder to import <code className="fin-mono">raw/</code>,{' '}
                <code className="fin-mono">config/</code> (overrides, rules, snapshots, price
                sources, recurring merchants), and saved quotes. Your original folder is never
                modified.
              </p>
              <div
                className={`fin-dropzone${busy ? ' is-disabled' : ''}`}
                role="button"
                tabIndex={busy ? -1 : 0}
                onClick={() => {
                  if (!busy) folderInputRef.current?.click()
                }}
                onKeyDown={(e) => {
                  if (!busy && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    folderInputRef.current?.click()
                  }
                }}
              >
                <input
                  ref={folderInputRef}
                  className="fin-sr-file-input"
                  type="file"
                  webkitdirectory=""
                  multiple
                  disabled={busy}
                  aria-label="Select legacy finance-tracker folder"
                  onChange={(e) => void handleLegacyFolderPick(e)}
                />
                <div className="fin-dropzone-icon" aria-hidden="true">
                  <Icon name="folderOpen" size={18} />
                </div>
                <div className="fin-dropzone-title">
                  {busy ? 'Migrating folder…' : 'Select your finance-tracker folder'}
                </div>
                <p className="fin-subtitle">
                  Reads <code className="fin-mono">raw/</code>,{' '}
                  <code className="fin-mono">config/</code>,{' '}
                  <code className="fin-mono">state/</code>, and{' '}
                  <code className="fin-mono">data/latest-quotes.json</code>
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation()
                    folderInputRef.current?.click()
                  }}
                >
                  {busy ? 'Migrating…' : 'Choose Folder'}
                </Button>
              </div>
            </div>
          ) : null}

          {subtab === 'history' ? (
            <div className="fin-sheet-inset">
              <h4 className="fin-section-title">Import Manifest & Quality Checks</h4>
              <div className="fin-table-wrap">
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Adapter</th>
                      <th>Coverage</th>
                      <th className="fin-num">Cash Txs</th>
                      <th className="fin-num">Inv. Events</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.manifest.map((m) => (
                      <tr key={m.file}>
                        <td className="fin-mono">{m.file}</td>
                        <td>
                          <Badge tone="neutral">{m.adapter}</Badge>
                        </td>
                        <td className="fin-mono">
                          {m.firstDate && m.lastDate ? `${m.firstDate} → ${m.lastDate}` : '—'}
                        </td>
                        <td className="fin-num">{m.cashTransactions}</td>
                        <td className="fin-num">{m.investmentEvents}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
