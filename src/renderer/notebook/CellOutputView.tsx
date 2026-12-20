import { useMemo, type JSX } from 'react'
import DOMPurify from 'dompurify'
import type { NotebookMimeBundle, NotebookOutput } from '@shared/types'
import { renderFormula } from '../../core/formula'
import { renderMarkdown } from '../../core/markdown'
import { extractMimeText } from '../../core/notebook'
import { parseAnsi } from './ansi'

const HTML_FORBID_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base'
]

const HTML_FORBID_ATTR = [
  'onerror',
  'onload',
  'onclick',
  'onmouseover',
  'onfocus',
  'onblur',
  'onmouseenter',
  'onmouseleave',
  'onsubmit',
  'onchange',
  'oninput'
]

const SAFE_MEDIA_URI_RE =
  /^(?:(?:https?|mailto|piframe-asset):|data:image\/(?:png|jpeg|jpg|gif|webp)[;,]|#|\/(?!\/))/i

function sanitizeRichHtml(dirty: string): string {
  if (!DOMPurify.isSupported) return ''
  return DOMPurify.sanitize(dirty, {
    FORBID_TAGS: HTML_FORBID_TAGS,
    FORBID_ATTR: HTML_FORBID_ATTR,
    ALLOWED_URI_REGEXP: SAFE_MEDIA_URI_RE
  })
}

function sanitizeSvg(dirty: string): string {
  if (!DOMPurify.isSupported) return ''
  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject'],
    FORBID_ATTR: HTML_FORBID_ATTR
  })
}

function normalizeBase64(raw: string): string {
  return raw.replace(/\s+/g, '')
}

function AnsiText({ text }: { text: string }): JSX.Element {
  const segments = useMemo(() => parseAnsi(text), [text])
  return (
    <>
      {segments.map((segment, index) =>
        segment.className || segment.style ? (
          <span key={index} className={segment.className} style={segment.style}>
            {segment.text}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      )}
    </>
  )
}

function MimeBundleView({ data }: { data: NotebookMimeBundle }): JSX.Element | null {
  const png = extractMimeText(data, 'image/png')
  if (png) {
    return (
      <img
        className="nb-out-image"
        src={`data:image/png;base64,${normalizeBase64(png)}`}
        alt="Cell output"
      />
    )
  }

  const jpeg = extractMimeText(data, 'image/jpeg')
  if (jpeg) {
    return (
      <img
        className="nb-out-image"
        src={`data:image/jpeg;base64,${normalizeBase64(jpeg)}`}
        alt="Cell output"
      />
    )
  }

  const svg = extractMimeText(data, 'image/svg+xml')
  if (svg) {
    return (
      <div
        className="nb-out-svg"
        dangerouslySetInnerHTML={{ __html: sanitizeSvg(svg) }}
      />
    )
  }

  const html = extractMimeText(data, 'text/html')
  if (html) {
    return (
      <div
        className="nb-out-html"
        dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(html) }}
      />
    )
  }

  const md = extractMimeText(data, 'text/markdown')
  if (md) {
    return (
      <div
        className="nb-out-markdown prose"
        dangerouslySetInnerHTML={{ __html: renderMarkdown(md) }}
      />
    )
  }

  const latex = extractMimeText(data, 'text/latex')
  if (latex) {
    return (
      <div
        className="nb-out-latex"
        dangerouslySetInnerHTML={{ __html: renderFormula(latex, 'display') }}
      />
    )
  }

  const json = extractMimeText(data, 'application/json')
  if (json) {
    return <pre className="nb-out-json">{json}</pre>
  }

  const plain = extractMimeText(data, 'text/plain')
  if (plain !== null) {
    return (
      <pre className="nb-out-plain">
        <AnsiText text={plain} />
      </pre>
    )
  }

  return null
}

function SingleOutputView({ output }: { output: NotebookOutput }): JSX.Element | null {
  switch (output.output_type) {
    case 'stream':
      return (
        <pre
          className={`nb-out-stream ${output.name === 'stderr' ? 'nb-out-stderr' : 'nb-out-stdout'}`}
          data-stream={output.name}
        >
          <AnsiText text={output.text} />
        </pre>
      )

    case 'execute_result':
    case 'display_data':
      return <MimeBundleView data={output.data} />

    case 'error': {
      const trace = output.traceback.join('\n')
      return (
        <div className="nb-out-error" role="alert">
          <div className="nb-out-error-head">
            {output.ename}
            {output.evalue ? `: ${output.evalue}` : ''}
          </div>
          {trace && (
            <pre className="nb-out-error-trace">
              <AnsiText text={trace} />
            </pre>
          )}
        </div>
      )
    }
  }
}

export interface CellOutputViewProps {
  outputs: NotebookOutput[]
}

/** Renders rich Jupyter cell outputs (streams, MIME bundles, images, HTML, math, errors) safely under CSP. */
export function CellOutputView({ outputs }: CellOutputViewProps): JSX.Element | null {
  if (outputs.length === 0) return null
  return (
    <div className="nb-outputs" data-testid="cell-outputs">
      {outputs.map((output, index) => (
        <SingleOutputView key={index} output={output} />
      ))}
    </div>
  )
}
