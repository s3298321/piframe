import { useEffect, useId, useMemo, useRef, useState, type JSX } from 'react'
import { Button, Disclosure, Input } from '@piframe/ui/react'
import { renderFormula } from '../../core/formula'
import { APP_SOURCE, parseVizMessage, type AppToViz } from '../../core/vizbridge'
import type {
  Block,
  CellExecution,
  CourseProgress,
  ExerciseBlock,
  ImageAttribution,
  ImageBlock,
  PythonCellBlock,
  PythonEnvSelection,
  QuizAttempt,
  QuizBlock,
  QuizVerdict,
  VideoBlock,
  VisualizationBlock
} from '../../shared/types'
import { CellOutputView } from '../components/CellOutputView'
import { Html } from '../components/Html'
import { PythonCodeEditor, type CodeTextSelection } from '../components/PythonCodeEditor'
import type { OpenCourseClient } from '../rpc-client'

export interface VizSelectionOffer {
  text: string
  x: number
  y: number
  mark: () => void
  unmark: () => void
}

function ImageCredit({
  credit,
  onOpenExternal
}: {
  credit: ImageAttribution
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  const link = (url: string | undefined, label: string): JSX.Element =>
    url && /^https?:/i.test(url) ? (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (onOpenExternal) {
            e.preventDefault()
            void onOpenExternal(url)
          }
        }}
      >
        {label}
      </a>
    ) : (
      <>{label}</>
    )

  return (
    <span className="image-credit">
      Source: {link(credit.source_url, credit.title || 'Original image')}
      {(credit.author || credit.author_url) && (
        <> · {link(credit.author_url, credit.author || 'Author')}</>
      )}
      {(credit.license || credit.license_url) && (
        <> · {link(credit.license_url, credit.license || 'License')}</>
      )}
    </span>
  )
}

export function FormulaBlockView({ content }: { content: string }): JSX.Element {
  const html = useMemo(() => ({ __html: renderFormula(content) }), [content])
  return <div className="block prose" dangerouslySetInnerHTML={html} />
}

export function ImageBlockView({
  block,
  onOpenExternal
}: {
  block: ImageBlock
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  return (
    <figure className="block">
      <img src={block.src} alt={block.alt ?? ''} />
      {(block.caption || block.attribution) && (
        <figcaption>
          {block.caption && <span>{block.caption}</span>}
          {block.attribution && (
            <ImageCredit credit={block.attribution} onOpenExternal={onOpenExternal} />
          )}
        </figcaption>
      )}
    </figure>
  )
}

export function VideoBlockView({ block }: { block: VideoBlock }): JSX.Element {
  return (
    <figure className="block">
      <video
        src={block.src}
        poster={block.poster}
        controls
        style={{ width: '100%', borderRadius: 8 }}
      />
      {block.caption && <figcaption>{block.caption}</figcaption>}
    </figure>
  )
}

export function VisualizationBlockView({
  block,
  onSelection,
  onAskDirect
}: {
  block: VisualizationBlock
  onSelection: (offer: VizSelectionOffer | null) => void
  onAskDirect?: (text: string) => void
}): JSX.Element {
  const frameRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [held, setHeld] = useState<VizSelectionOffer | null>(null)

  useEffect(() => {
    const sync = (): void => {
      setIsFullscreen(document.fullscreenElement === frameRef.current)
      setHeld(null)
      onSelection(null)
    }
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [onSelection])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const iframe = iframeRef.current
      if (!iframe || event.source !== iframe.contentWindow) return
      const parsed = parseVizMessage(event.data)
      if (!parsed) return
      if (!parsed.text || !parsed.rect) {
        setHeld(null)
        onSelection(null)
        return
      }
      const box = iframe.getBoundingClientRect()
      const frame = iframe.contentWindow
      const post = (type: AppToViz['type']): void => {
        frame?.postMessage({ source: APP_SOURCE, type } satisfies AppToViz, '*')
      }
      const offer: VizSelectionOffer = {
        text: parsed.text,
        x: box.left + iframe.clientLeft + parsed.rect.left + parsed.rect.width / 2,
        y: box.top + iframe.clientTop + parsed.rect.top,
        mark: () => post('mark'),
        unmark: () => post('unmark')
      }
      if (document.fullscreenElement === frameRef.current) setHeld(offer)
      else onSelection(offer)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onSelection])

  const toggleFullscreen = (): void => {
    const el = frameRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen()
  }

  return (
    <div className="block">
      {block.title && <div className="viz-title">{block.title}</div>}
      <div className={`viz-frame${isFullscreen ? ' fullscreen' : ''}`} ref={frameRef}>
        <div className="viz-bar">
          <span className="viz-bar-title">{block.title}</span>
          {isFullscreen && held && onAskDirect && (
            <button
              type="button"
              className="viz-ask"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const text = held.text
                setHeld(null)
                void document.exitFullscreen().finally(() => onAskDirect(text))
              }}
            >
              Ask about this
            </button>
          )}
          <button
            type="button"
            className="viz-fullscreen"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
          >
            {isFullscreen ? '✕' : '⛶'}
          </button>
        </div>
        <iframe
          ref={iframeRef}
          src={block.src}
          title={block.title ?? 'visualization'}
          height={block.height ?? 480}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      </div>
    </div>
  )
}

export function QuizBlockView({
  courseId,
  block,
  attempt,
  client,
  onAnswered,
  onOpenExternal
}: {
  courseId: string
  block: QuizBlock
  attempt?: QuizAttempt
  client: OpenCourseClient
  onAnswered: (blockId: string, attempt: QuizAttempt) => void
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  const group = useId()
  const [selected, setSelected] = useState<string[]>(attempt?.submitted ?? [])
  const [verdict, setVerdict] = useState<QuizVerdict | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (): Promise<void> => {
    if (!selected.length || !selected.some((s) => s.trim())) return
    setBusy(true)
    try {
      const result = await client.submitQuiz(courseId, block.id, selected)
      setVerdict(result)
      onAnswered(block.id, {
        submitted: selected,
        isCorrect: result.isCorrect,
        at: new Date().toISOString()
      })
    } finally {
      setBusy(false)
    }
  }

  const toggle = (id: string): void => {
    setVerdict(null)
    setSelected((prev) =>
      block.kind === 'multiple'
        ? prev.includes(id)
          ? prev.filter((x) => x !== id)
          : [...prev, id]
        : [id]
    )
  }

  const answeredEarlier = !verdict && attempt

  return (
    <div className="block card quiz">
      <Html className="question" lesson source={block.question} onOpenExternal={onOpenExternal} />

      {block.kind === 'text' ? (
        <Input
          type="text"
          surface="card"
          value={selected[0] ?? ''}
          placeholder="Your answer"
          onChange={(e) => {
            setVerdict(null)
            setSelected([e.target.value])
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
        />
      ) : (
        block.options?.map((option) => (
          <label key={option.id}>
            <input
              type={block.kind === 'multiple' ? 'checkbox' : 'radio'}
              name={`quiz-${group}`}
              checked={selected.includes(option.id)}
              onChange={() => toggle(option.id)}
            />
            <Html
              as="span"
              className="quiz-choice-text"
              inline
              lesson
              source={option.text}
              onOpenExternal={onOpenExternal}
            />
          </label>
        ))
      )}

      <div className="actions">
        <Button
          icon="check"
          variant="primary"
          onClick={() => void submit()}
          disabled={busy || selected.length === 0}
        >
          {block.kind === 'multiple' ? 'Check answers' : 'Check answer'}
        </Button>
        {answeredEarlier && (
          <span className="meta">
            Last attempt: {attempt.isCorrect ? 'correct' : 'incorrect'}
          </span>
        )}
      </div>

      {verdict && (
        <div className={`feedback ${verdict.isCorrect ? 'ok' : 'err'}`}>
          <strong>{verdict.isCorrect ? 'Correct.' : 'Not quite.'}</strong>
          {verdict.explanation && (
            <Html
              className="explanation"
              lesson
              source={verdict.explanation}
              onOpenExternal={onOpenExternal}
            />
          )}
        </div>
      )}
    </div>
  )
}

export function ExerciseBlockView({
  courseId,
  block,
  done,
  client,
  onToggleDone,
  onOpenWorkbench,
  isOpen = false,
  mode = 'lesson',
  onOpenExternal
}: {
  courseId: string
  block: ExerciseBlock
  done: boolean
  client: OpenCourseClient
  onToggleDone: (blockId: string, done: boolean) => void
  onOpenWorkbench?: (blockId: string) => void
  isOpen?: boolean
  mode?: 'lesson' | 'brief'
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  const [solution, setSolution] = useState<string | null>(null)
  const brief = mode === 'brief'

  const showSolution = async (): Promise<void> => {
    const res = await client.getExerciseSolution(courseId, block.id)
    setSolution(res ?? '')
  }

  return (
    <div className={brief ? 'exercise exercise-brief' : 'block card exercise'}>
      <h3>Exercise: {block.title}</h3>
      <Html className="prompt prose" lesson source={block.prompt} onOpenExternal={onOpenExternal} />

      {!brief && block.starter_code && (
        <Disclosure title="Starter code" className="exercise-disclosure">
          <pre>
            <code>{block.starter_code}</code>
          </pre>
        </Disclosure>
      )}

      <div className="verify">
        <strong>How to verify:</strong>
        <Html lesson source={block.verification_instructions} onOpenExternal={onOpenExternal} />
      </div>

      {block.hints && block.hints.length > 0 && (
        <Disclosure title={`Hints (${block.hints.length})`} className="exercise-disclosure">
          <ul className="exercise-hints-list">
            {block.hints.map((hint, i) => (
              <Html as="li" key={i} lesson source={hint} onOpenExternal={onOpenExternal} />
            ))}
          </ul>
        </Disclosure>
      )}

      <div className="actions">
        {!brief && onOpenWorkbench && (
          <Button
            icon="terminal"
            variant="primary"
            onClick={() => onOpenWorkbench(block.id)}
            disabled={isOpen}
          >
            {isOpen ? 'Editor open →' : 'Open editor'}
          </Button>
        )}
        <Button
          icon="eye"
          variant="secondary"
          onClick={() => void showSolution()}
          disabled={solution !== null}
        >
          Show solution
        </Button>
        <Button
          icon="check"
          variant={done ? 'secondary' : 'primary'}
          onClick={() => onToggleDone(block.id, !done)}
          style={{ marginLeft: 'auto' }}
        >
          {done ? 'Completed' : 'Mark completed'}
        </Button>
      </div>

      {solution !== null && (
        <Disclosure
          title="Reference solution"
          className="exercise-disclosure exercise-disclosure--solution"
          defaultExpanded
        >
          <pre>
            <code>{solution || 'This exercise has no reference solution yet.'}</code>
          </pre>
        </Disclosure>
      )}
    </div>
  )
}

export function LessonPythonCellView({
  courseId,
  block,
  appearance,
  client,
  envSelection,
  onOpenEnvPicker,
  onCodeSelection
}: {
  courseId: string
  block: PythonCellBlock
  appearance: 'dark' | 'light'
  client: OpenCourseClient
  envSelection: PythonEnvSelection | null
  onOpenEnvPicker: () => void
  onCodeSelection?: (selection: CodeTextSelection | null) => void
}): JSX.Element {
  const cellId = block.nodeId ?? block.slug ?? 'python-cell'
  const [content, setContent] = useState(block.content)
  const [execution, setExecution] = useState<CellExecution | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const activeReqRef = useRef<string | null>(null)

  useEffect(() => {
    setContent(block.content)
    setExecution(undefined)
    setError('')
  }, [block.content, cellId])

  useEffect(() => {
    return client.onNotebookEvent((event) => {
      if (
        event.type === 'execution' &&
        event.target.kind === 'lesson' &&
        event.target.courseId === courseId &&
        event.target.cellId === cellId &&
        event.target.requestId === activeReqRef.current
      ) {
        setExecution(event.execution)
      }
    })
  }, [client, courseId, cellId])

  const envReady = envSelection?.environment?.status === 'ready'

  const run = async (): Promise<void> => {
    if (!envReady || busy) return
    const requestId = crypto.randomUUID()
    activeReqRef.current = requestId
    setBusy(true)
    setError('')
    try {
      const result = await client.runPythonCell(
        { courseId, cellId, kind: 'lesson', requestId },
        content
      )
      if (activeReqRef.current === requestId) setExecution(result)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const stop = (): void => {
    void client
      .stopLessonCell({ courseId, cellId, kind: 'lesson' })
      .catch((err: Error) => setError(err.message))
  }

  const reset = (): void => {
    activeReqRef.current = null
    setContent(block.content)
    setExecution(undefined)
    setError('')
    void client.stopLessonCell({ courseId, cellId, kind: 'lesson' }).catch(() => undefined)
  }

  return (
    <>
      <section className="python-cell panel" data-cell-id={cellId}>
        <div className="python-cell-toolbar">
          <span className="meta">
            {execution ? `[${execution.count}] · ${execution.status}` : 'Python'}
          </span>
          <span className="spacer" />
          <Button
            icon="reset"
            variant="secondary"
            size="sm"
            className="python-cell-reset"
            disabled={!busy && !execution && !error && content === block.content}
            onClick={reset}
          >
            Reset
          </Button>
          {busy ? (
            <Button
              icon="stop"
              variant="secondary"
              size="sm"
              className="python-cell-stop"
              onClick={stop}
            >
              Stop
            </Button>
          ) : (
            <Button
              icon="play"
              variant="primary"
              size="sm"
              className="python-cell-run"
              disabled={!envReady}
              tooltip={envReady ? 'Run cell (Shift+Enter)' : undefined}
              onClick={() => void run()}
            >
              Run
            </Button>
          )}
        </div>

        <div className="editor-host">
          <PythonCodeEditor
            value={content}
            appearance={appearance}
            onChange={setContent}
            onRun={() => void run()}
            onTextSelection={onCodeSelection}
          />
        </div>

        {execution && (
          <div className="python-cell-output" data-ask="lesson">
            {execution.code !== content && (
              <p className="meta">Output is from an earlier version of this code.</p>
            )}
            <CellOutputView outputs={execution.outputs} truncated={execution.truncated} />
          </div>
        )}
      </section>
      {error && <p className="error">{error}</p>}
    </>
  )
}

export function renderLessonBlock(
  block: Block,
  index: number,
  opts: {
    courseId: string
    appearance: 'dark' | 'light'
    progress: CourseProgress
    client: OpenCourseClient
    envSelection: PythonEnvSelection | null
    onOpenEnvPicker: () => void
    onQuizAnswered: (blockId: string, attempt: QuizAttempt) => void
    onExerciseToggled: (blockId: string, done: boolean) => void
    onOpenWorkbench: (blockId: string) => void
    openExerciseId: string | null
    onVizSelection: (offer: VizSelectionOffer | null) => void
    onCodeSelection?: (selection: CodeTextSelection | null) => void
    onAskDirect?: (text: string) => void
    onOpenExternal?: (url: string) => Promise<void>
  }
): JSX.Element {
  const key = block.nodeId ?? `${block.type}-${index}`
  switch (block.type) {
    case 'markdown':
      return (
        <Html
          key={key}
          className="block prose"
          lesson
          source={block.content}
          onOpenExternal={opts.onOpenExternal}
        />
      )
    case 'latex':
      return <FormulaBlockView key={key} content={block.content} />
    case 'image':
      return <ImageBlockView key={key} block={block} onOpenExternal={opts.onOpenExternal} />
    case 'video':
      return <VideoBlockView key={key} block={block} />
    case 'visualization':
      return (
        <VisualizationBlockView
          key={key}
          block={block}
          onSelection={opts.onVizSelection}
          onAskDirect={opts.onAskDirect}
        />
      )
    case 'quiz':
      return (
        <QuizBlockView
          key={key}
          courseId={opts.courseId}
          block={block}
          attempt={opts.progress.quizAttempts[block.id]}
          client={opts.client}
          onAnswered={opts.onQuizAnswered}
          onOpenExternal={opts.onOpenExternal}
        />
      )
    case 'exercise':
      return (
        <ExerciseBlockView
          key={key}
          courseId={opts.courseId}
          block={block}
          done={Boolean(opts.progress.exercises[block.id]?.completedAt)}
          client={opts.client}
          onToggleDone={opts.onExerciseToggled}
          onOpenWorkbench={opts.onOpenWorkbench}
          isOpen={opts.openExerciseId === block.id}
          onOpenExternal={opts.onOpenExternal}
        />
      )
    case 'python-cell':
      return (
        <LessonPythonCellView
          key={key}
          courseId={opts.courseId}
          block={block}
          appearance={opts.appearance}
          client={opts.client}
          envSelection={opts.envSelection}
          onOpenEnvPicker={opts.onOpenEnvPicker}
          onCodeSelection={opts.onCodeSelection}
        />
      )
  }
}
