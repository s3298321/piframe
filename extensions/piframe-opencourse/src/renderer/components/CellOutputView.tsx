import { useMemo, type JSX } from 'react'
import DOMPurify from 'dompurify'
import { parseAnsi } from '../../core/ansi'
import { renderFormula } from '../../core/formula'
import { renderMarkdown } from '../../core/markdown'
import type { NotebookMimeBundle, NotebookOutput } from '../../shared/types'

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

export function AnsiText({ text }: { text: string }): JSX.Element {
  const segments = useMemo(() => parseAnsi(text), [text])
  return (
    <>
      {segments.map((seg, idx) =>
        seg.className || seg.style ? (
          <span key={idx} className={seg.className} style={seg.style}>
            {seg.text}
          </span>
        ) : (
          <span key={idx}>{seg.text}</span>
        )
      )}
    </>
  )
}

function asString(val: unknown): string {
  if (typeof val === 'string') return val
  if (Array.isArray(val)) return val.map(String).join('')
  if (val && typeof val === 'object') return JSON.stringify(val, null, 2)
  return ''
}

function RichMimeView({ data }: { data: NotebookMimeBundle }): JSX.Element | null {
  if (data['image/png']) {
    const b64 = asString(data['image/png']).replace(/\s+/g, '')
    return (
      <img
        className="nb-out-image"
        src={`data:image/png;base64,${b64}`}
        alt="Cell output"
      />
    )
  }
  if (data['image/jpeg']) {
    const b64 = asString(data['image/jpeg']).replace(/\s+/g, '')
    return (
      <img
        className="nb-out-image"
        src={`data:image/jpeg;base64,${b64}`}
        alt="Cell output"
      />
    )
  }
  if (data['image/svg+xml']) {
    const clean = DOMPurify.isSupported
      ? DOMPurify.sanitize(asString(data['image/svg+xml']), {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ['script', 'foreignObject'],
          FORBID_ATTR: HTML_FORBID_ATTR
        })
      : ''
    return <div className="nb-out-svg" dangerouslySetInnerHTML={{ __html: clean }} />
  }
  if (data['text/html']) {
    const clean = DOMPurify.isSupported
      ? DOMPurify.sanitize(asString(data['text/html']), {
          FORBID_TAGS: HTML_FORBID_TAGS,
          FORBID_ATTR: HTML_FORBID_ATTR,
          ALLOWED_URI_REGEXP: SAFE_MEDIA_URI_RE
        })
      : ''
    return <div className="nb-out-html" dangerouslySetInnerHTML={{ __html: clean }} />
  }
  if (data['text/markdown']) {
    return (
      <div
        className="nb-out-markdown prose"
        dangerouslySetInnerHTML={{ __html: renderMarkdown(asString(data['text/markdown'])) }}
      />
    )
  }
  if (data['text/latex']) {
    const math = renderFormula(asString(data['text/latex']), 'display')
    return <div className="nb-out-latex" dangerouslySetInnerHTML={{ __html: math }} />
  }
  if (data['application/json']) {
    return <pre className="nb-out-json">{asString(data['application/json'])}</pre>
  }
  if (data['text/plain']) {
    return (
      <pre className="nb-out-plain">
        <AnsiText text={asString(data['text/plain'])} />
      </pre>
    )
  }
  return null
}

export function CellOutputView({
  outputs,
  truncated
}: {
  outputs: NotebookOutput[]
  truncated?: boolean
}): JSX.Element | null {
  if (!outputs.length && !truncated) return null
  return (
    <div className="nb-outputs" data-testid="cell-outputs" data-ask="notebook">
      {outputs.map((out, index) => {
        if (out.output_type === 'stream') {
          return (
            <pre
              key={index}
              className={`nb-out-stream ${out.name === 'stderr' ? 'nb-out-stderr' : 'nb-out-stdout'}`}
              data-stream={out.name}
            >
              <AnsiText text={out.text} />
            </pre>
          )
        }
        if (out.output_type === 'error') {
          const trace = out.traceback.join('\n')
          return (
            <div key={index} className="nb-out-error" role="alert">
              <div className="nb-out-error-head">
                {out.ename}
                {out.evalue ? `: ${out.evalue}` : ''}
              </div>
              {trace && (
                <pre className="nb-out-error-trace">
                  <AnsiText text={trace} />
                </pre>
              )}
            </div>
          )
        }
        return <RichMimeView key={index} data={out.data} />
      })}
      {truncated && <p className="meta">Output truncated at 1 MiB.</p>}
    </div>
  )
}
