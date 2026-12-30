import React, { useRef, useState } from 'react'
import { Button, Checkbox, Input } from '@piframe/ui/react'
import {
  ALLOWED_TRACE_EXTENSIONS,
  MAX_TRACE_IMAGE_BYTES,
  type DisplayUnit,
  type TraceUnderlay
} from '../../shared/types'
import { parseLengthToMm } from '../../shared/units'

export interface TraceCalibrateBarProps {
  visible: boolean
  traceUnderlay: TraceUnderlay | undefined
  displayUnit: DisplayUnit
  isReadOnly: boolean
  calibrationMode: boolean
  pendingCalibrationPx: number | null
  onImportImage: (file: File) => void
  onUpdateTrace: (patch: Partial<TraceUnderlay>) => void
  onRemoveTrace: () => void
  onToggleCalibration: () => void
  onApplyCalibrationDistance: (knownMm: number) => void
  onCancelCalibration: () => void
  onClose: () => void
}

export function TraceCalibrateBar({
  visible,
  traceUnderlay,
  displayUnit,
  isReadOnly,
  calibrationMode,
  pendingCalibrationPx,
  onImportImage,
  onUpdateTrace,
  onRemoveTrace,
  onToggleCalibration,
  onApplyCalibrationDistance,
  onCancelCalibration,
  onClose
}: TraceCalibrateBarProps): React.ReactElement | null {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [distanceInput, setDistanceInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  if (!visible) return null

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const dot = file.name.lastIndexOf('.')
    const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
    if (!ALLOWED_TRACE_EXTENSIONS.includes(ext as (typeof ALLOWED_TRACE_EXTENSIONS)[number])) {
      setError('Allowed formats: PNG, JPG, JPEG, WEBP.')
      return
    }
    if (file.size > MAX_TRACE_IMAGE_BYTES) {
      setError('Trace image exceeds 20 MB limit.')
      return
    }
    setError(null)
    onImportImage(file)
  }

  const handleApply = () => {
    const mm = parseLengthToMm(distanceInput, displayUnit)
    if (!mm || mm <= 0) {
      setError(`Enter a positive distance (e.g. 5 m or 500 ${displayUnit}).`)
      return
    }
    setError(null)
    setDistanceInput('')
    onApplyCalibrationDistance(mm)
  }

  return (
    <div className="spaces-trace-bar" role="region" aria-label="Trace underlay calibration">
      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        hidden
        onChange={handleFileChange}
      />

      <Button
        size="sm"
        variant="ghost"
        icon="upload"
        disabled={isReadOnly}
        onClick={() => fileInputRef.current?.click()}
      >
        {traceUnderlay ? 'Replace Image' : 'Import Trace Image'}
      </Button>

      {traceUnderlay && (
        <>
          <span className="spaces-trace-label" title={traceUnderlay.filename}>
            {traceUnderlay.filename}
          </span>

          <div className="spaces-trace-group">
            <span className="spaces-trace-label">Opacity</span>
            <input
              type="range"
              aria-label="Trace opacity"
              className="spaces-trace-range"
              min={0}
              max={100}
              disabled={isReadOnly}
              value={Math.round(traceUnderlay.opacity * 100)}
              onChange={(e) => onUpdateTrace({ opacity: Number(e.target.value) / 100 })}
            />
          </div>

          <div className="spaces-trace-group">
            <span className="spaces-trace-label">Rotation °</span>
            <Input
              controlSize="sm"
              type="number"
              aria-label="Trace rotation"
              className="spaces-trace-input"
              disabled={isReadOnly}
              value={String(traceUnderlay.rotationDeg)}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n)) onUpdateTrace({ rotationDeg: n })
              }}
            />
          </div>

          <Checkbox
            label="Visible"
            checked={traceUnderlay.visible}
            disabled={isReadOnly}
            onChange={(e) => onUpdateTrace({ visible: e.target.checked })}
          />
          <Checkbox
            label="Locked"
            checked={traceUnderlay.locked}
            disabled={isReadOnly}
            onChange={(e) => onUpdateTrace({ locked: e.target.checked })}
          />

          <Button
            size="sm"
            variant={calibrationMode ? 'primary' : 'ghost'}
            disabled={isReadOnly}
            onClick={onToggleCalibration}
          >
            {calibrationMode ? 'Click 2 Points…' : 'Calibrate Scale'}
          </Button>

          {pendingCalibrationPx !== null && (
            <div className="spaces-trace-group">
              <Input
                controlSize="sm"
                aria-label="Known calibration distance"
                placeholder={`Distance (${displayUnit})`}
                className="spaces-trace-input"
                value={distanceInput}
                disabled={isReadOnly}
                onChange={(e) => setDistanceInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleApply()
                  }
                }}
              />
              <Button size="sm" variant="primary" disabled={isReadOnly} onClick={handleApply}>
                Apply Scale
              </Button>
              <Button size="sm" variant="ghost" onClick={onCancelCalibration}>
                Cancel
              </Button>
            </div>
          )}

          <Button
            size="sm"
            variant="ghost"
            className="spaces-btn-danger-ghost"
            icon="trash"
            disabled={isReadOnly}
            onClick={onRemoveTrace}
          >
            Remove
          </Button>
        </>
      )}

      {error && (
        <span className="pf-field-error" role="alert">
          {error}
        </span>
      )}

      <Button size="sm" variant="ghost" onClick={onClose} style={{ marginLeft: 'auto' }}>
        Done
      </Button>
    </div>
  )
}
