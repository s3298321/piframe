import { useCallback, useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import type {
  CourseProgress,
  ExerciseSession,
  ExerciseTarget,
  PythonEnvSelection
} from '../../shared/types'
import ActionButton from '../components/ActionButton'
import { AnsiText } from '../components/CellOutputView'
import { PythonCodeEditor } from '../components/PythonCodeEditor'
import ReadingSize from '../components/ReadingSize'
import type { OpenCourseClient } from '../rpc-client'

type Status =
  | { kind: 'idle' }
  | { kind: 'busy'; message: string }
  | { kind: 'passed'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'error'; message: string }

const AUTOSAVE_MS = 800
const MIN_PANE = 120
const MIN_BRIEF = 200
const MIN_EDITOR = 320

function initialBriefWidth(): number {
  const room = Math.max(560, window.innerWidth - 268)
  return Math.round(Math.max(MIN_BRIEF, Math.min(480, room * 0.38)))
}

export function WorkbenchView({
  target,
  title,
  starterCode,
  lastRun,
  appearance,
  readingScale,
  onReadingScaleChange,
  client,
  envSelection,
  brief,
  onClose,
  onProgress
}: {
  target: ExerciseTarget
  title: string
  starterCode: string
  lastRun?: { at: string; passed: boolean }
  appearance: 'dark' | 'light'
  readingScale: number
  onReadingScaleChange: (scale: number) => void
  client: OpenCourseClient
  envSelection: PythonEnvSelection | null
  onOpenEnvPicker: () => void
  brief: ReactNode
  onClose: () => void
  onProgress: (progress: CourseProgress) => void
}): JSX.Element {
  const [session, setSession] = useState<ExerciseSession | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [dirty, setDirty] = useState(false)
  const [running, setRunning] = useState(false)
  const [output, setOutput] = useState('')
  const [conflict, setConflict] = useState<{ content: string; mtimeMs: number } | null>(null)
  const [editorRevision, setEditorRevision] = useState(0)
  const [bottomHeight, setBottomHeight] = useState(220)
  const [briefWidth, setBriefWidth] = useState(initialBriefWidth)
  const [status, setStatus] = useState<Status>(
    lastRun
      ? {
          kind: lastRun.passed ? 'passed' : 'failed',
          message: lastRun.passed
            ? 'Passed last time you ran the checks.'
            : 'Did not pass last time you ran the checks.'
        }
      : { kind: 'idle' }
  )

  const bufferRef = useRef('')
  const mtimeRef = useRef<number | null>(null)
  const autosaveTimer = useRef<number | undefined>(undefined)
  const rowRef = useRef<HTMLElement | null>(null)
  const shellRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setSession(null)
    setLoadError(null)
    setConflict(null)
    setDirty(false)
    void client
      .openExercise(target)
      .then((opened) => {
        if (cancelled) return
        bufferRef.current = opened.content
        mtimeRef.current = opened.mtimeMs
        setCode(opened.content)
        setSession(opened)
        setEditorRevision((n) => n + 1)
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [client, target.courseId, target.blockId])

  useEffect(() => {
    return client.onRunData((event) => {
      if (event.blockId === target.blockId) {
        setOutput((prev) => prev + event.chunk)
      }
    })
  }, [client, target.blockId])

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!session) return false
      const res = await client.writeExerciseFile(
        target,
        bufferRef.current,
        force ? null : mtimeRef.current
      )
      if (res.ok) {
        mtimeRef.current = res.mtimeMs
        setDirty(false)
        setConflict(null)
        return true
      }
      if (res.reason === 'conflict') {
        setConflict({ content: res.content, mtimeMs: res.mtimeMs })
      } else {
        setStatus({ kind: 'error', message: 'File is too large to save.' })
      }
      return false
    },
    [client, session, target]
  )

  const handleChange = useCallback(
    (next: string) => {
      bufferRef.current = next
      setCode(next)
      setDirty(true)
      window.clearTimeout(autosaveTimer.current)
      autosaveTimer.current = window.setTimeout(() => void save(), AUTOSAVE_MS)
    },
    [save]
  )

  useEffect(() => () => window.clearTimeout(autosaveTimer.current), [])

  const envReady = envSelection?.environment?.status === 'ready'

  const runChecks = useCallback(async (): Promise<void> => {
    if (!session || running) return
    if (!envReady) {
      setStatus({
        kind: 'error',
        message: 'No Python 3 environment selected — choose an existing interpreter first.'
      })
      return
    }
    window.clearTimeout(autosaveTimer.current)
    setRunning(true)
    setOutput('')
    setStatus({ kind: 'busy', message: 'Running the checks…' })
    try {
      const result = await client.runExerciseTests(target, bufferRef.current, mtimeRef.current)
      if (result.status === 'conflict') {
        setConflict({ content: result.content, mtimeMs: result.mtimeMs })
        setStatus({ kind: 'error', message: `${session.learnerFile} changed outside the app.` })
        return
      }
      if (result.status === 'no-env') {
        setStatus({ kind: 'error', message: result.message })
        return
      }
      if (result.status === 'unsupported') {
        setStatus({ kind: 'error', message: `Cannot run in-app: ${result.reason}.` })
        return
      }
      setDirty(false)
      const fresh = await client.readExerciseFile(target)
      mtimeRef.current = fresh.mtimeMs
      onProgress(result.progress)
      if (result.outcome.cancelled) {
        setStatus({ kind: 'idle' })
      } else if (result.outcome.timedOut) {
        setStatus({ kind: 'error', message: 'The checks ran too long and were stopped.' })
      } else if (result.outcome.exitCode === 0) {
        setStatus({ kind: 'passed', message: 'All checks passed — exercise complete.' })
      } else {
        setStatus({ kind: 'failed', message: 'Some checks did not pass yet.' })
      }
    } catch (err) {
      setStatus({ kind: 'error', message: (err as Error).message })
    } finally {
      setRunning(false)
    }
  }, [client, envReady, onProgress, running, session, target])

  const resetToStarter = async (): Promise<void> => {
    if (!session) return
    if (!window.confirm('Replace your code with the original starter? This cannot be undone.')) {
      return
    }
    bufferRef.current = starterCode
    setCode(starterCode)
    setEditorRevision((n) => n + 1)
    await client.writeExerciseFile(target, starterCode, null)
    const fresh = await client.readExerciseFile(target)
    mtimeRef.current = fresh.mtimeMs
    setDirty(false)
  }

  const startBriefDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const row = rowRef.current
    if (!row) return
    const onMove = (move: PointerEvent): void => {
      const rect = row.getBoundingClientRect()
      const room = Math.max(MIN_BRIEF, rect.width - MIN_EDITOR)
      setBriefWidth(Math.max(MIN_BRIEF, Math.min(room, move.clientX - rect.left)))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [])

  const startBottomDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const shell = shellRef.current
    if (!shell) return
    const onMove = (move: PointerEvent): void => {
      const rect = shell.getBoundingClientRect()
      const next = rect.bottom - move.clientY
      setBottomHeight(Math.max(MIN_PANE, Math.min(rect.height - MIN_PANE, next)))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [])

  const briefColumn = (
    <>
      <section
        className="workbench-brief"
        style={{ width: briefWidth, flex: '0 1 auto' }}
        aria-label="Exercise"
      >
        <div className="workbench-brief-content scroll">
          <ActionButton
            icon="left"
            className="secondary workbench-back"
            onClick={onClose}
            title="Back to the lesson"
          >
            Back to lesson
          </ActionButton>
          {brief}
        </div>
        <ReadingSize scale={readingScale} onChange={onReadingScaleChange} />
      </section>
      <div
        className="workbench-grip"
        onPointerDown={startBriefDrag}
        role="separator"
        aria-orientation="vertical"
        title="Drag to resize"
      />
    </>
  )

  if (loadError) {
    return (
      <aside className="workbench" ref={rowRef}>
        {briefColumn}
        <div className="workbench-main">
          <div className="workbench-head">
            <strong>{title}</strong>
          </div>
          <div style={{ padding: '1rem' }} className="error">
            Could not open this exercise: {loadError}
          </div>
        </div>
      </aside>
    )
  }

  return (
    <aside className="workbench" ref={rowRef}>
      {briefColumn}
      <div className="workbench-main" ref={shellRef}>
        <div className="workbench-head">
          <strong title={title}>{title}</strong>
          {session && (
            <span
              className="workbench-lang"
              title={`${session.languageLabel} — editing ${session.learnerFile}`}
            >
              {session.languageLabel}
            </span>
          )}
          <span className={`save-state${dirty ? ' dirty' : ''}`}>
            {dirty ? 'Unsaved' : 'Saved'}
          </span>
        </div>

        {conflict && (
          <div className="workbench-conflict">
            <span>{session?.learnerFile ?? 'File'} changed outside the app.</span>
            <ActionButton
              icon="download"
              onClick={() => {
                bufferRef.current = conflict.content
                mtimeRef.current = conflict.mtimeMs
                setCode(conflict.content)
                setEditorRevision((n) => n + 1)
                setDirty(false)
                setConflict(null)
              }}
            >
              Load theirs
            </ActionButton>
            <ActionButton icon="save" className="secondary" onClick={() => void save(true)}>
              Keep mine
            </ActionButton>
          </div>
        )}

        <div className="workbench-editor">
          {session && (
            <PythonCodeEditor
              value={code}
              revision={editorRevision}
              appearance={appearance}
              onChange={handleChange}
              onSave={() => void save()}
              onRun={() => void runChecks()}
            />
          )}
        </div>

        <div className="workbench-actions">
          <ActionButton
            icon="play"
            disabled={!session || running || !session.canRun || !envReady}
            title={
              !envReady
                ? 'Select an existing Python 3 environment first'
                : !session?.canRun
                  ? 'This exercise cannot be checked in-app'
                  : 'Run exercise checks'
            }
            onClick={() => void runChecks()}
          >
            {running ? 'Running' : 'Run checks'}
          </ActionButton>
          {running && (
            <ActionButton
              icon="stop"
              className="secondary"
              onClick={() => void client.cancelExerciseRun()}
            >
              Stop
            </ActionButton>
          )}
          <ActionButton
            icon="refresh"
            className="secondary"
            disabled={!session}
            onClick={() => void resetToStarter()}
          >
            Reset
          </ActionButton>
          <span className={`run-status ${status.kind}`}>
            {status.kind !== 'idle' && status.message}
          </span>
        </div>

        <div
          className="workbench-split"
          onPointerDown={startBottomDrag}
          role="separator"
          aria-orientation="horizontal"
        />

        <div className="workbench-bottom" style={{ height: bottomHeight }}>
          <div className="workbench-tabs">
            <button type="button" className="active">
              Checks
            </button>
          </div>
          <div className="workbench-panes">
            {output ? (
              <AnsiText text={output} />
            ) : (
              <span className="meta">
                {envReady
                  ? 'Click Run checks (or press Shift+Enter) to verify your solution.'
                  : 'Select an existing Python 3 environment to run checks.'}
              </span>
            )}
          </div>
        </div>
      </div>
    </aside>
  )
}
