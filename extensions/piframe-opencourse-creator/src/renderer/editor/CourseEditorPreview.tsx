import { useEffect, useId, useMemo, useState, type JSX } from 'react'
import { Button, Input } from '@piframe/ui/react'
import { renderFormula } from '../../core/formula'
import { grade } from '../../core/grading'
import { PYTHON_LAYOUT } from '../../core/toolchains/python'
import type {
  Block,
  CourseManifest,
  ExerciseBlock,
  Flashcard,
  ImageAttribution,
  Lesson,
  QuizBlock
} from '../../shared/types'
import CoursePrerequisites from '../components/CoursePrerequisites'
import { Html } from '../components/Html'
import LessonHeader from '../components/LessonHeader'
import ProjectBrief from '../components/ProjectBrief'
import { PythonCodeEditor } from '../components/PythonCodeEditor'
import type { CreatorClient } from '../rpc-client'

export interface PreviewEditing {
  appearance: 'dark' | 'light'
  client: CreatorClient
  editable?: boolean
  locked?: boolean
  onEdit?: () => void
  onChange?: (ref: string, fields: Partial<ExerciseBlock>) => void
  onOpenExternal?: (url: string) => Promise<void>
}

function useAuthoringAsset(client: CreatorClient, courseId: string, relPath?: string): string | undefined {
  const [resolved, setResolved] = useState<{ path: string; url: string }>()
  useEffect(() => {
    let alive = true
    if (relPath) {
      void client
        .resolveAsset(courseId, relPath)
        .then((url) => {
          if (alive) setResolved({ path: relPath, url })
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [client, courseId, relPath])
  return relPath ? (resolved?.path === relPath ? resolved.url : undefined) : undefined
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

function QuizPreview({
  block,
  onOpenExternal
}: {
  block: QuizBlock
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  const group = useId()
  const [selected, setSelected] = useState<string[]>([])
  const [checked, setChecked] = useState(false)

  const toggle = (id: string): void => {
    setChecked(false)
    setSelected((prev) =>
      block.kind === 'multiple'
        ? prev.includes(id)
          ? prev.filter((x) => x !== id)
          : [...prev, id]
        : [id]
    )
  }

  const verdict = checked ? grade(block, selected) : null

  return (
    <div className="block quiz panel">
      <div className="quiz-question">
        <Html className="prose" source={block.question || '*Quiz question*'} onOpenExternal={onOpenExternal} />
      </div>
      {block.kind === 'text' ? (
        <Input
          aria-label="Preview answer"
          placeholder="Type an answer to test grading…"
          value={selected[0] ?? ''}
          onChange={(e) => {
            setChecked(false)
            setSelected([e.target.value])
          }}
        />
      ) : (
        <div className="quiz-options" role={block.kind === 'single' ? 'radiogroup' : 'group'}>
          {(block.options ?? []).map((opt) => {
            const isChecked = selected.includes(opt.id)
            return (
              <label key={opt.nodeId ?? opt.id} className="quiz-option">
                <input
                  type={block.kind === 'single' ? 'radio' : 'checkbox'}
                  name={group}
                  checked={isChecked}
                  onChange={() => toggle(opt.id)}
                />
                <span>
                  <Html as="span" inline source={opt.text || '(empty option)'} />
                </span>
              </label>
            )
          })}
        </div>
      )}
      <div className="actions" style={{ marginTop: '0.6rem' }}>
        <Button
          variant="secondary"
          size="sm"
          disabled={!selected.length || !selected.some((s) => s.trim())}
          onClick={() => setChecked(true)}
        >
          Check preview
        </Button>
      </div>
      {verdict && (
        <div className={`quiz-verdict ${verdict.isCorrect ? 'ok' : 'err'}`}>
          <strong>{verdict.isCorrect ? 'Correct' : 'Not quite'}</strong>
          {block.explanation && <Html className="prose" source={block.explanation} />}
        </div>
      )}
    </div>
  )
}

function PresetFiles({
  block,
  appearance,
  editable = false,
  locked = false,
  onEdit,
  onChange
}: PreviewEditing & { block: ExerciseBlock }): JSX.Element {
  const group = useId()
  const files = [
    {
      key: 'starter',
      path: PYTHON_LAYOUT.learnerFile,
      kind: 'Starter code',
      content: block.starter_code ?? PYTHON_LAYOUT.emptyStarter,
      fields: (content: string): Partial<ExerciseBlock> => ({ starter_code: content })
    },
    ...(block.extra_files ?? []).map((file, index) => ({
      key: `support/${file.nodeId ?? index}`,
      path: file.path,
      kind: 'Support file',
      content: file.content,
      fields: (content: string): Partial<ExerciseBlock> => ({
        extra_files: block.extra_files!.map((entry, i) =>
          i === index ? { ...entry, content } : entry
        )
      })
    })),
    ...(block.tests !== undefined
      ? [
          {
            key: 'tests',
            path: PYTHON_LAYOUT.testFile,
            kind: 'Tests',
            content: block.tests,
            fields: (content: string): Partial<ExerciseBlock> => ({ tests: content })
          }
        ]
      : []),
    ...(block.solution !== undefined
      ? [
          {
            key: 'solution',
            path: PYTHON_LAYOUT.solutionFile,
            kind: 'Reference solution',
            content: block.solution,
            fields: (content: string): Partial<ExerciseBlock> => ({ solution: content })
          }
        ]
      : [])
  ]

  const [active, setActive] = useState('starter')
  const [editing, setEditing] = useState(false)
  const file = files.find((entry) => entry.key === active) ?? files[0]!
  const readOnly = !editing || !editable || locked

  return (
    <div className="author-preset-files">
      <div className="author-preset-header" data-ask="none">
        <strong>Preset files</strong>
        {onChange && (
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (editing && editable) setEditing(false)
              else {
                onEdit?.()
                setEditing(true)
              }
            }}
          >
            {editing && editable ? 'Done editing' : 'Edit file'}
          </Button>
        )}
      </div>
      <div
        className="author-preset-tabs"
        role="tablist"
        aria-label="Exercise preset files"
        data-ask="none"
      >
        {files.map((entry, index) => (
          <button
            type="button"
            key={entry.key}
            id={`${group}-tab-${index}`}
            role="tab"
            aria-selected={file.key === entry.key}
            aria-controls={`${group}-buffer`}
            className={file.key === entry.key ? 'active' : ''}
            title={`${entry.kind}: ${entry.path}`}
            onClick={() => setActive(entry.key)}
          >
            {entry.path}
          </button>
        ))}
      </div>
      <div className="author-preset-meta meta" data-ask="none">
        {file.kind}
        {readOnly ? '' : ' · Editing course draft'}
      </div>
      <div
        className="author-code"
        role="tabpanel"
        id={`${group}-buffer`}
        aria-labelledby={`${group}-tab-${files.indexOf(file)}`}
        data-ask={readOnly ? undefined : 'none'}
      >
        <PythonCodeEditor
          key={`${block.nodeId}/${file.key}`}
          value={file.content}
          appearance={appearance}
          readOnly={readOnly}
          ariaLabel={`${file.kind}: ${file.path}`}
          onChange={(content) => {
            if (!readOnly && block.nodeId) onChange?.(block.nodeId, file.fields(content))
          }}
          onSave={() => {
            if (!readOnly) document.dispatchEvent(new Event('authoring:save'))
          }}
        />
      </div>
    </div>
  )
}

function ExercisePreview({
  block,
  ...editing
}: PreviewEditing & { block: ExerciseBlock }): JSX.Element {
  return (
    <div className="block exercise panel">
      <div className="exercise-head">
        <strong>{block.title || 'Untitled exercise'}</strong>
        <span className="meta">Python exercise · Preview</span>
      </div>
      {block.prompt && (
        <Html className="prose" source={block.prompt} onOpenExternal={editing.onOpenExternal} />
      )}
      {block.verification_instructions && (
        <p className="meta" style={{ marginTop: '0.5rem' }}>
          <strong>Verification:</strong> {block.verification_instructions}
        </p>
      )}
      {block.hints && block.hints.length > 0 && (
        <details className="author-section" style={{ marginTop: '0.5rem' }}>
          <summary>Hints ({block.hints.length})</summary>
          <ul>
            {block.hints.map((h, i) => (
              <li key={i}>
                <Html as="span" inline source={h} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <PresetFiles block={block} {...editing} />
    </div>
  )
}

export function BlockPreview({
  block,
  courseId,
  ...editing
}: PreviewEditing & { block: Block; courseId: string }): JSX.Element {
  const src = useAuthoringAsset(editing.client, courseId, 'src' in block ? block.src : undefined)
  const poster = useAuthoringAsset(
    editing.client,
    courseId,
    block.type === 'video' ? block.poster : undefined
  )
  const formulaHtml = useMemo(
    () => (block.type === 'latex' ? { __html: renderFormula(block.content) } : null),
    [block]
  )

  switch (block.type) {
    case 'python-cell':
      return (
        <div className="block python-cell panel">
          <p className="meta">Python cell · Preview only</p>
          <pre className="python-cell-preview-code">{block.content || '# empty cell'}</pre>
        </div>
      )
    case 'latex':
      return <div className="block prose" dangerouslySetInnerHTML={formulaHtml!} />
    case 'markdown':
      return (
        <div className="block">
          <Html className="prose" source={block.content} onOpenExternal={editing.onOpenExternal} />
        </div>
      )
    case 'image':
      return src ? (
        <figure className="block">
          <img src={src} alt={block.alt ?? ''} />
          {(block.caption || block.attribution) && (
            <figcaption>
              {block.caption && <span>{block.caption}</span>}
              {block.attribution && (
                <ImageCredit credit={block.attribution} onOpenExternal={editing.onOpenExternal} />
              )}
            </figcaption>
          )}
        </figure>
      ) : (
        <p className="meta">Upload an image to preview it.</p>
      )
    case 'video':
      return src ? (
        <figure className="block">
          <video
            src={src}
            poster={poster}
            controls
            style={{ width: '100%', borderRadius: 8 }}
          />
          {block.caption && <figcaption>{block.caption}</figcaption>}
        </figure>
      ) : (
        <p className="meta">Upload a video to preview it.</p>
      )
    case 'visualization':
      return src ? (
        <div className="block">
          {block.title && <div className="viz-title">{block.title}</div>}
          <div className="viz-frame">
            <iframe
              src={src}
              title={block.title ?? 'visualization'}
              height={block.height ?? 480}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              loading="lazy"
            />
          </div>
        </div>
      ) : (
        <p className="meta">Upload an HTML visualization to preview it.</p>
      )
    case 'quiz':
      return (
        <QuizPreview
          key={JSON.stringify(block)}
          block={block}
          onOpenExternal={editing.onOpenExternal}
        />
      )
    case 'exercise':
      return <ExercisePreview key={block.nodeId ?? block.slug} block={block} {...editing} />
  }
}

export function FlashcardPreview({
  card,
  courseId,
  client
}: {
  card: Flashcard
  courseId: string
  client: CreatorClient
}): JSX.Element {
  const [revealed, setRevealed] = useState(false)
  const src = useAuthoringAsset(client, courseId, card.image?.src)
  useEffect(() => setRevealed(false), [card.question, card.answer, card.image?.src])

  return (
    <div className="flashcard-preview panel">
      <span className="review-label">Flashcard · {card.id}</span>
      <Html className="prose" source={card.question || '*Question*'} />
      {src && <img className="review-image" src={src} alt={card.image?.alt ?? ''} />}
      <Button
        icon="eye"
        variant="secondary"
        size="sm"
        onClick={() => setRevealed((v) => !v)}
      >
        {revealed ? 'Hide answer' : 'Reveal answer'}
      </Button>
      {revealed && (
        <div className="review-answer">
          <Html className="prose" source={card.answer || '*Answer*'} />
        </div>
      )}
      <p className="meta">Preview only</p>
    </div>
  )
}

export function LessonPreview({
  lesson,
  manifest,
  courseId,
  ...editing
}: PreviewEditing & {
  lesson: Lesson
  manifest: CourseManifest
  courseId: string
}): JSX.Element {
  const lessons = manifest.modules.flatMap((mod) => (mod.type === 'project' ? [] : mod.lessons))
  const lessonIndex = Math.max(
    0,
    lessons.findIndex((entry) => entry.nodeId === lesson.nodeId)
  )

  return (
    <>
      <div className="author-preview-part" data-authoring-preview-key={`${lesson.nodeId}/header`}>
        <LessonHeader lesson={lesson} index={lessonIndex} total={lessons.length} />
      </div>
      {lesson.blocks.map((block, index) => (
        <div
          className="author-preview-part"
          data-authoring-preview-key={block.nodeId ?? `${lesson.nodeId}/block/${index}`}
          key={block.nodeId ?? index}
        >
          <BlockPreview block={block} courseId={courseId} {...editing} />
        </div>
      ))}
      {!!lesson.flashcards?.length && (
        <>
          <h2>Flashcards</h2>
          {lesson.flashcards.map((card) => (
            <div
              className="author-preview-part"
              data-authoring-preview-key={card.nodeId ?? card.id}
              key={card.nodeId ?? card.id}
            >
              <FlashcardPreview card={card} courseId={courseId} client={editing.client} />
            </div>
          ))}
        </>
      )}
    </>
  )
}

export function CourseOverviewPreview({
  courseId,
  manifest,
  client,
  onOpenExternal
}: {
  courseId: string
  manifest: CourseManifest
  client: CreatorClient
  onOpenExternal?: (url: string) => Promise<void>
}): JSX.Element {
  const coverUrl = useAuthoringAsset(client, courseId, manifest.cover_image)
  return (
    <>
      {coverUrl && <img className="author-cover" src={coverUrl} alt="Course cover" />}
      <h1>{manifest.title || 'Untitled course'}</h1>
      {manifest.description && (
        <Html
          className="prose course-description-markdown"
          source={manifest.description}
          onOpenExternal={onOpenExternal}
        />
      )}
      <CoursePrerequisites items={manifest.prerequisites} />
    </>
  )
}

export { ProjectBrief as ProjectPreview }
