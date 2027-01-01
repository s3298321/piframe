import { forwardRef, useEffect, useImperativeHandle, useRef, type JSX } from 'react'
import {
  Compartment,
  EditorState,
  RangeSet,
  StateEffect,
  StateField,
  Transaction,
  type Range
} from '@codemirror/state'
import {
  BlockType,
  Decoration,
  EditorView,
  GutterMarker,
  WidgetType,
  keymap,
  lineNumberMarkers,
  lineNumberWidgetMarker,
  lineNumbers,
  type DecorationSet
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  undo
} from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
  DEFAULT_SKETCH_SETTINGS,
  type ExtensionFilesApi,
  type FloatingAskOffer,
  type SketchSettings,
  type TextLayout,
  type ThemeState
} from '../shared/types'
import { renderFormula } from '../core/formula'
import { renderMarkdown } from '../core/markdown'
import {
  isSketchLine,
  normalizeAssetsDir,
  normalizeSketchSettings,
  piframeAssetUrl,
  resolveRelativeAssetPath,
  toRelativeAssetLink
} from '../core/sketch'
import { SketchAssets } from './sketch-assets'
import { codeBlockSyntaxHighlighting, resolveCodeBlockLanguage } from './code-highlighting'
import { dismissSketch, insertSketchAtCursor, sketchExtensions, sketchKeymap } from './sketch-editor'

const THEME_APPLIED_EVENT = 'piframe:theme-applied'
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const EXT_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif'
}

function inferImageExtension(file: File): string {
  const fromMime = EXT_BY_IMAGE_MIME[file.type.toLowerCase()]
  if (fromMime) return fromMime
  const match = /\.([a-z0-9]{2,5})$/i.exec(file.name)
  const ext = match?.[1]?.toLowerCase()
  if (ext && ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'].includes(ext)) {
    return ext === 'jpeg' ? 'jpg' : ext
  }
  return 'png'
}

class HeadingNumber extends GutterMarker {
  readonly elementClass: string
  constructor(
    readonly number: number,
    readonly level: string
  ) {
    super()
    this.elementClass = `writing-heading writing-h${level}`
  }
  eq(other: HeadingNumber): boolean {
    return this.number === other.number && this.level === other.level
  }
  toDOM(): HTMLElement {
    const number = document.createElement('span')
    number.className = 'writing-heading-line-number'
    number.textContent = String(this.number)
    return number
  }
}

function headingNumberMarkers(state: EditorState): RangeSet<GutterMarker> {
  const markers: Range<GutterMarker>[] = []
  syntaxTree(state).iterate({
    enter(node) {
      if (!/^ATXHeading[1-6]$/.test(node.name)) return
      const line = state.doc.lineAt(node.from)
      markers.push(new HeadingNumber(line.number, node.name.slice(-1)).range(line.from))
    }
  })
  return RangeSet.of(markers, true)
}

const headingNumbers = StateField.define<RangeSet<GutterMarker>>({
  create: headingNumberMarkers,
  update: (value, tr) =>
    tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? headingNumberMarkers(tr.state)
      : value,
  provide: (field) => lineNumberMarkers.from(field)
})

class BlockLineNumbersMarker extends GutterMarker {
  readonly elementClass = 'writing-block-line-numbers'
  constructor(
    readonly startLine: number,
    readonly endLine: number
  ) {
    super()
  }
  eq(other: BlockLineNumbersMarker): boolean {
    return this.startLine === other.startLine && this.endLine === other.endLine
  }
  toDOM(): HTMLElement {
    const list = document.createElement('div')
    list.className = 'writing-block-line-number-list'
    for (let line = this.startLine; line <= this.endLine; line++) {
      const item = document.createElement('div')
      item.className = 'writing-block-line-number'
      item.textContent = String(line)
      list.append(item)
    }
    return list
  }
}

const blockLineNumbers = lineNumberWidgetMarker.of((view, widget, block) => {
  if (block.type !== BlockType.WidgetRange) return null
  const startLine = view.state.doc.lineAt(block.from).number
  if (widget instanceof FrontmatterWidget) {
    return new BlockLineNumbersMarker(startLine, startLine)
  }
  const endLine = view.state.doc.lineAt(block.to).number
  return new BlockLineNumbersMarker(startLine, endLine)
})

const notebookLineNumbers = [lineNumbers(), headingNumbers, blockLineNumbers]

class HtmlPreviewWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly className = 'writing-preview',
    readonly block = false,
    readonly lineCount = 1
  ) {
    super()
  }
  eq(other: HtmlPreviewWidget): boolean {
    return (
      other.html === this.html &&
      other.className === this.className &&
      other.block === this.block &&
      other.lineCount === this.lineCount
    )
  }
  toDOM(): HTMLElement {
    const element = document.createElement(this.block ? 'div' : 'span')
    element.className = this.block ? `${this.className} writing-preview-block` : this.className
    if (this.block) {
      element.style.setProperty('--block-lines', String(this.lineCount))
    }
    element.innerHTML = this.html
    return element
  }
  ignoreEvent(): boolean {
    return false
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
    readonly rawLength: number
  ) {
    super()
  }
  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos
  }
  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `writing-task-checkbox${this.checked ? ' checked' : ''}`
    button.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete')
    button.setAttribute('aria-pressed', String(this.checked))
    if (this.checked) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 12 12')
      svg.setAttribute('aria-hidden', 'true')
      svg.setAttribute('class', 'writing-task-checkbox-mark')
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', 'M2.4 6.2 4.8 8.6 9.6 3.5')
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', 'currentColor')
      path.setAttribute('stroke-width', '1.85')
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      svg.append(path)
      button.append(svg)
    }
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const current = view.state.doc.sliceString(this.pos, this.pos + this.rawLength)
      const replacement = this.checked ? '[ ]' : '[x]'
      if (current.startsWith('[') && current.endsWith(']')) {
        view.dispatch({
          changes: { from: this.pos, to: this.pos + this.rawLength, insert: replacement }
        })
      }
    })
    return button
  }
  ignoreEvent(): boolean {
    return true
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string
  ) {
    super()
  }
  eq(other: ImagePreviewWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    const image = document.createElement('img')
    wrap.className = 'writing-image'
    image.src = this.src
    image.alt = this.alt
    image.onload = () => {
      const view = EditorView.findFromDOM(wrap)
      view?.requestMeasure()
    }
    wrap.append(image)
    return wrap
  }
  ignoreEvent(): boolean {
    return false
  }
}

class MathPreviewWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly mode: 'inline' | 'display',
    readonly lineCount = 1
  ) {
    super()
  }
  eq(other: MathPreviewWidget): boolean {
    return other.tex === this.tex && other.mode === this.mode && other.lineCount === this.lineCount
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.mode === 'display' ? 'div' : 'span')
    el.className = this.mode === 'display' ? 'writing-math-block' : 'writing-math-inline'
    if (this.mode === 'display') {
      el.style.setProperty('--math-lines', String(this.lineCount))
    }
    el.innerHTML = renderFormula(this.tex, this.mode)
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

interface FrontmatterEntry {
  key: string
  value: string
}

class FrontmatterWidget extends WidgetType {
  constructor(
    readonly entries: FrontmatterEntry[],
    readonly lineCount: number
  ) {
    super()
  }
  eq(other: FrontmatterWidget): boolean {
    return (
      other.lineCount === this.lineCount &&
      other.entries.length === this.entries.length &&
      other.entries.every(
        (entry, index) =>
          entry.key === this.entries[index]?.key && entry.value === this.entries[index]?.value
      )
    )
  }
  toDOM(): HTMLElement {
    const host = document.createElement('div')
    host.className = 'writing-frontmatter-block'
    const wrap = document.createElement('div')
    wrap.className = 'writing-frontmatter'
    wrap.setAttribute('role', 'region')
    wrap.setAttribute('aria-label', 'Frontmatter properties')
    const badge = document.createElement('span')
    badge.className = 'writing-frontmatter-label'
    badge.textContent = 'Properties'
    wrap.append(badge)

    if (!this.entries.length) {
      const empty = document.createElement('span')
      empty.className = 'writing-frontmatter-empty'
      empty.textContent = `${this.lineCount} lines`
      wrap.append(empty)
    } else {
      for (const entry of this.entries.slice(0, 6)) {
        const chip = document.createElement('span')
        chip.className = 'writing-frontmatter-chip'
        const key = document.createElement('strong')
        key.textContent = entry.key
        chip.append(key)
        if (entry.value) {
          const val = document.createElement('span')
          val.textContent = entry.value
          chip.append(val)
        }
        wrap.append(chip)
      }
      if (this.entries.length > 6) {
        const more = document.createElement('span')
        more.className = 'writing-frontmatter-more'
        more.textContent = `+${this.entries.length - 6}`
        wrap.append(more)
      }
    }
    host.append(wrap)
    return host
  }
  ignoreEvent(): boolean {
    return false
  }
}

function parseFrontmatterRange(state: EditorState): {
  from: number
  to: number
  entries: FrontmatterEntry[]
  lineCount: number
} | null {
  if (state.doc.lines < 2) return null
  const firstLine = state.doc.line(1)
  if (firstLine.text.trim() !== '---') return null

  for (let lineNum = 2; lineNum <= Math.min(state.doc.lines, 120); lineNum++) {
    const line = state.doc.line(lineNum)
    const trimmed = line.text.trim()
    if (trimmed === '---' || trimmed === '...') {
      const entries: FrontmatterEntry[] = []
      for (let i = 2; i < lineNum; i++) {
        const raw = state.doc.line(i).text
        const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw)
        if (match) {
          entries.push({ key: match[1]!, value: match[2]!.trim().replace(/^['"]|['"]$/g, '') })
        }
      }
      return { from: 0, to: line.to, entries, lineCount: lineNum }
    }
  }
  return null
}

function collectMathDecorations(
  state: EditorState,
  excludedRanges: Array<{ from: number; to: number }>,
  active: (from: number, to: number) => boolean
): Range<Decoration>[] {
  const results: Range<Decoration>[] = []
  const isExcluded = (from: number, to: number): boolean =>
    excludedRanges.some((range) => from < range.to && to > range.from)

  // Block display math: $$ ... $$ (single-line or multi-line)
  let lineNum = 1
  while (lineNum <= state.doc.lines) {
    const line = state.doc.line(lineNum)
    if (isExcluded(line.from, line.to)) {
      lineNum++
      continue
    }
    const trimmed = line.text.trim()
    if (trimmed.startsWith('$$')) {
      if (trimmed.length >= 4 && trimmed.endsWith('$$')) {
        const tex = trimmed.slice(2, -2).trim()
        if (tex && !active(line.from, line.to)) {
          results.push(
            Decoration.replace({
              widget: new MathPreviewWidget(tex, 'display', 1),
              block: true
            }).range(line.from, line.to)
          )
        }
        excludedRanges.push({ from: line.from, to: line.to })
        lineNum++
        continue
      }
      if (trimmed === '$$') {
        let endLineNum = lineNum + 1
        while (endLineNum <= state.doc.lines) {
          const candidate = state.doc.line(endLineNum)
          if (candidate.text.trim() === '$$') break
          endLineNum++
        }
        if (endLineNum <= state.doc.lines) {
          const endLine = state.doc.line(endLineNum)
          const tex = state.doc.sliceString(line.to + 1, endLine.from).trim()
          excludedRanges.push({ from: line.from, to: endLine.to })
          if (tex && !active(line.from, endLine.to)) {
            results.push(
              Decoration.replace({
                widget: new MathPreviewWidget(tex, 'display', endLineNum - lineNum + 1),
                block: true
              }).range(line.from, endLine.to)
            )
          }
          lineNum = endLineNum + 1
          continue
        }
      }
    }
    lineNum++
  }

  // Inline math: $...$
  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i)
    if (!line.text.includes('$') || isExcluded(line.from, line.to)) continue
    const text = line.text
    let pos = 0
    while (pos < text.length) {
      if (text[pos] === '\\') {
        pos += 2
        continue
      }
      if (text[pos] !== '$' || text[pos + 1] === '$' || text[pos - 1] === '$') {
        pos++
        continue
      }
      const start = pos + 1
      if (start >= text.length || /\s/.test(text[start]!)) {
        pos++
        continue
      }
      let end = start
      let closed = false
      while (end < text.length) {
        if (text[end] === '\\') {
          end += 2
          continue
        }
        if (text[end] === '`') break
        if (text[end] === '$') {
          if (end > start && !/\s/.test(text[end - 1]!) && !/[\d$]/.test(text[end + 1] ?? '')) {
            closed = true
          }
          break
        }
        end++
      }
      if (closed) {
        const from = line.from + pos
        const to = line.from + end + 1
        if (!isExcluded(from, to) && !active(from, to)) {
          const tex = text.slice(start, end)
          results.push(
            Decoration.replace({
              widget: new MathPreviewWidget(tex, 'inline')
            }).range(from, to)
          )
        }
        pos = end + 1
      } else {
        pos++
      }
    }
  }

  return results
}

function livePreview(filePath: string) {
  const build = (state: EditorState): DecorationSet => {
    const decorations: Range<Decoration>[] = []
    const lines = new Set<number>()
    const excludedForMath: Array<{ from: number; to: number }> = []
    const active = (from: number, to: number): boolean =>
      state.selection.ranges.some((range) => range.from <= to && range.to >= from)

    // Subtle YAML frontmatter preview at top of file.
    const frontmatter = parseFrontmatterRange(state)
    if (frontmatter) {
      excludedForMath.push({ from: frontmatter.from, to: frontmatter.to })
      if (!active(frontmatter.from, frontmatter.to)) {
        decorations.push(
          Decoration.replace({
            widget: new FrontmatterWidget(frontmatter.entries, frontmatter.lineCount),
            block: true
          }).range(frontmatter.from, frontmatter.to)
        )
      }
    }

    syntaxTree(state).iterate({
      enter(node) {
        const { name, from, to } = node
        if (frontmatter && name !== 'Document' && from < frontmatter.to) return false

        const source = state.doc.sliceString(from, to)
        const editing = active(from, to)

        if (name === 'FencedCode' || name === 'CodeBlock' || name === 'InlineCode') {
          excludedForMath.push({ from, to })
        }

        if (name === 'CodeText') {
          return false
        }

        if (name === 'CodeInfo') {
          decorations.push(Decoration.mark({ class: 'writing-code-info' }).range(from, to))
          return false
        }

        if (name === 'Table') {
          excludedForMath.push({ from, to })
          if (!editing) {
            const lineCount = state.doc.lineAt(to).number - state.doc.lineAt(from).number + 1
            decorations.push(
              Decoration.replace({
                widget: new HtmlPreviewWidget(renderMarkdown(source), 'writing-preview', true, lineCount),
                block: true
              }).range(from, to)
            )
            return false
          }
        }

        if (name === 'Image' && isSketchLine(source) && state.doc.lineAt(from).text === source) {
          excludedForMath.push({ from, to })
          return false
        }

        if (name === 'Image' && !editing) {
          const match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/i.exec(source)
          if (match) {
            const alt = match[1] ?? ''
            const rawTarget = match[2] ?? ''
            const resolvedProjectPath = resolveRelativeAssetPath(filePath, rawTarget)
            if (resolvedProjectPath) {
              decorations.push(
                Decoration.replace({
                  widget: new ImagePreviewWidget(piframeAssetUrl(resolvedProjectPath), alt)
                }).range(from, to)
              )
              excludedForMath.push({ from, to })
              return false
            }
          }
        }

        if (name === 'HorizontalRule' && !editing) {
          decorations.push(
            Decoration.replace({ widget: new HtmlPreviewWidget('<hr>', 'writing-preview writing-hr') }).range(
              from,
              to
            )
          )
          return false
        }

        const style =
          name === 'StrongEmphasis'
            ? 'writing-bold'
            : name === 'Emphasis'
              ? 'writing-italic'
              : name === 'Strikethrough'
                ? 'writing-strike'
                : name === 'InlineCode'
                  ? 'writing-code'
                  : name === 'Link'
                    ? 'writing-link'
                    : null
        if (style) decorations.push(Decoration.mark({ class: style }).range(from, to))

        if (
          /^ATXHeading[1-6]$/.test(name) ||
          name === 'Blockquote' ||
          name === 'FencedCode' ||
          name === 'CodeBlock' ||
          name === 'ListItem'
        ) {
          const startLine = state.doc.lineAt(from)
          const endLine = name === 'FencedCode' || name === 'CodeBlock' ? state.doc.lineAt(to) : startLine
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            const line = state.doc.line(ln)
            if (!lines.has(line.from)) {
              lines.add(line.from)
              decorations.push(
                Decoration.line({
                  class: name.startsWith('ATX')
                    ? `writing-heading writing-h${name.slice(-1)}`
                    : name.includes('Code')
                      ? 'writing-code-line'
                      : name === 'Blockquote'
                        ? 'writing-blockquote'
                        : 'writing-list-line'
                }).range(line.from)
              )
            }
          }
        }

        if (
          ['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'HeaderMark', 'QuoteMark', 'LinkMark'].includes(
            name
          )
        ) {
          const parent = node.node.parent
          if (parent && !active(parent.from, parent.to)) {
            const separator =
              name === 'HeaderMark' && parent.firstChild?.from === from
                ? (state.doc.sliceString(to, parent.to).match(/^[ \t]+/)?.[0].length ?? 0)
                : 0
            decorations.push(Decoration.replace({}).range(from, to + separator))
          } else if (name === 'CodeMark' && parent?.name === 'FencedCode') {
            decorations.push(Decoration.mark({ class: 'writing-code-mark' }).range(from, to))
          }
        }

        if (
          name === 'URL' &&
          node.node.parent?.name === 'Link' &&
          !active(node.node.parent.from, node.node.parent.to)
        ) {
          decorations.push(Decoration.replace({}).range(from, to))
        }

        if (name === 'TaskMarker' && !editing) {
          const checked = source.includes('x') || source.includes('X')
          decorations.push(
            Decoration.replace({
              widget: new TaskCheckboxWidget(checked, from, to - from)
            }).range(from, to)
          )
          return false
        }
      }
    })

    decorations.push(...collectMathDecorations(state, excludedForMath, active))

    return Decoration.set(decorations, true)
  }

  return StateField.define<DecorationSet>({
    create: build,
    update: (value, tr) =>
      tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? build(tr.state)
        : value,
    provide: (field) => EditorView.decorations.from(field)
  })
}

function collectLinkReplacements(
  doc: string,
  remapped: ReadonlyMap<string, string>
): Array<{ from: number; to: number; insert: string }> {
  const changes: Array<{ from: number; to: number; insert: string }> = []
  for (const [oldLink, newLink] of remapped) {
    if (!oldLink || oldLink === newLink) continue
    let index = doc.indexOf(oldLink)
    while (index !== -1) {
      changes.push({ from: index, to: index + oldLink.length, insert: newLink })
      index = doc.indexOf(oldLink, index + oldLink.length)
    }
  }
  changes.sort((a, b) => a.from - b.from)
  const nonOverlapping: Array<{ from: number; to: number; insert: string }> = []
  let lastTo = 0
  for (const change of changes) {
    if (change.from < lastTo) continue
    nonOverlapping.push(change)
    lastTo = change.to
  }
  return nonOverlapping
}

export interface MarkdownEditorHandle {
  waitForImages: () => Promise<void>
  flushSketches: (markdown: string) => Promise<string>
  getSketchAssets: () => SketchAssets | null
  focusAtStart: () => void
  clearSelection: () => void
  insertSketch: () => void
  setDocExternal: (content: string) => void
  requestMeasure: () => void
}

export interface MarkdownEditorProps {
  filePath: string
  initial: string
  autoFocus?: boolean
  assetsDir: string
  files: ExtensionFilesApi
  showLineNumbers?: boolean
  textLayout?: TextLayout
  sketchSettings?: SketchSettings
  theme?: ThemeState
  onChange: (text: string) => void
  onOffer: (offer: FloatingAskOffer | null) => void
  onError: (error: string) => void
  onSave: () => void
}

function canAutoFocusEditor(root: HTMLElement): boolean {
  if (!root.isConnected || root.closest('[inert]')) return false
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement) return true
  if (root.contains(active)) return true
  if (active.closest('[role="dialog"], [aria-modal="true"]')) return false
  const tag = active.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false
  if (
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.getAttribute('contenteditable') === 'true' ||
      active.getAttribute('contenteditable') === '')
  ) {
    return false
  }
  return true
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(props, ref): JSX.Element {
    const host = useRef<HTMLDivElement>(null)
    const view = useRef<EditorView | null>(null)
    const callbacks = useRef(props)
    const images = useRef(new Set<Promise<void>>())
    const numberGutter = useRef(new Compartment())
    const shortcutCompartment = useRef(new Compartment())
    const sketchAssets = useRef<SketchAssets | null>(null)
    const suppressChange = useRef(false)
    callbacks.current = props

    useImperativeHandle(
      ref,
      () => ({
        waitForImages: async () => {
          await Promise.all([...images.current])
        },
        flushSketches: async (text: string) => {
          const assets = sketchAssets.current
          if (!assets) return text
          const remapped = await assets.flush(text)
          if (!remapped.size) return text
          let updated = text
          for (const [oldLink, newLink] of remapped) {
            updated = updated.split(oldLink).join(newLink)
          }
          const editor = view.current
          if (editor) {
            const currentDoc = editor.state.doc.toString()
            const changes = collectLinkReplacements(currentDoc, remapped)
            if (changes.length > 0) {
              editor.dispatch({
                changes,
                annotations: [isolateHistory.of('full'), Transaction.addToHistory.of(false)]
              })
            }
          }
          return updated
        },
        getSketchAssets: () => sketchAssets.current,
        focusAtStart: () => {
          const editor = view.current
          if (!editor) return
          editor.focus()
          editor.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
        },
        clearSelection: () => {
          const editor = view.current
          if (editor) editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
          window.getSelection()?.removeAllRanges()
        },
        insertSketch: () => {
          const editor = view.current
          const assets = sketchAssets.current
          if (!editor || !assets) return
          const normalized = normalizeSketchSettings(callbacks.current.sketchSettings ?? DEFAULT_SKETCH_SETTINGS)
          insertSketchAtCursor(editor, normalized, assets)
        },
        setDocExternal: (content: string) => {
          const editor = view.current
          if (!editor) return
          const current = editor.state.doc.toString()
          if (current === content) return
          suppressChange.current = true
          try {
            const anchor = Math.min(editor.state.selection.main.anchor, content.length)
            editor.dispatch({
              changes: { from: 0, to: current.length, insert: content },
              selection: { anchor },
              annotations: [isolateHistory.of('full'), Transaction.addToHistory.of(false)]
            })
          } finally {
            suppressChange.current = false
          }
        },
        requestMeasure: () => {
          view.current?.requestMeasure()
        }
      }),
      []
    )

    useEffect(() => {
      const filePath = props.filePath
      const assets = new SketchAssets(filePath, props.assetsDir, props.files)
      sketchAssets.current = assets
      let alive = true

      const insertImages = (files: File[], position: number, editor: EditorView): void => {
        const tracking = new Compartment()
        let at = position
        const track = EditorView.updateListener.of((update) => {
          at = update.changes.mapPos(at, 1)
        })
        editor.dispatch({ effects: StateEffect.appendConfig.of(tracking.of(track)) })

        const task = (async () => {
          for (const file of files) {
            if (file.size > MAX_IMAGE_BYTES) {
              throw new Error('Images must be at most 20 MiB.')
            }
            const bytes = new Uint8Array(await file.arrayBuffer())
            const ext = inferImageExtension(file)
            const assetsDir = normalizeAssetsDir(callbacks.current.assetsDir)
            const projectRelAsset = `${assetsDir}/${crypto.randomUUID()}.${ext}`
            await callbacks.current.files.writeBytes(projectRelAsset, bytes, null)
            if (!alive) return
            const relLink = toRelativeAssetLink(callbacks.current.filePath, projectRelAsset)
            const alt = file.name.replace(/[\[\]\\\r\n]/g, '') || 'Image'
            const text = `![${alt}](${relLink})`
            editor.dispatch({
              changes: { from: at, insert: text },
              selection: { anchor: at + text.length }
            })
            editor.focus()
          }
        })()

        images.current.add(task)
        void task
          .catch((error: unknown) => {
            callbacks.current.onError(error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            images.current.delete(task)
            if (alive) editor.dispatch({ effects: tracking.reconfigure([]) })
          })
      }

      const reportSelection = (editor: EditorView): void => {
        const range = editor.state.selection.main
        if (range.empty) {
          callbacks.current.onOffer(null)
          return
        }
        const selected = editor.state.sliceDoc(range.from, range.to).trim()
        if (!selected) {
          callbacks.current.onOffer(null)
          return
        }
        const start = editor.coordsAtPos(range.from)
        const end = editor.coordsAtPos(range.to)
        if (!start || !end) return

        const lineStart = editor.state.doc.lineAt(range.from).number
        const lineEnd = editor.state.doc.lineAt(range.to).number

        callbacks.current.onOffer({
          quote: {
            text: selected,
            source: 'editor',
            filePath: callbacks.current.filePath,
            lineStart,
            lineEnd
          },
          x: (start.left + end.right) / 2,
          y: Math.max(60, start.top),
          onAttach: () => {
            editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
          }
        })
      }

      const initialSketch = normalizeSketchSettings(props.sketchSettings ?? DEFAULT_SKETCH_SETTINGS)

      const editor = new EditorView({
        parent: host.current!,
        state: EditorState.create({
          doc: props.initial,
          extensions: [
            markdown({
              base: markdownLanguage,
              codeLanguages: resolveCodeBlockLanguage,
              completeHTMLTags: false
            }),
            codeBlockSyntaxHighlighting,
            history(),
            shortcutCompartment.current.of(sketchKeymap(initialSketch, assets)),
            sketchExtensions(assets, () => callbacks.current.onSave()),
            keymap.of([
              {
                key: 'Mod-s',
                run: () => {
                  callbacks.current.onSave()
                  return true
                }
              },
              ...defaultKeymap,
              ...historyKeymap,
              { mac: 'Ctrl-z', run: undo },
              indentWithTab
            ]),
            EditorView.lineWrapping,
            numberGutter.current.of(props.showLineNumbers ? notebookLineNumbers : []),
            livePreview(filePath),
            EditorView.contentAttributes.of({
              'aria-label': 'Markdown editor',
              spellcheck: 'true'
            }),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !suppressChange.current) {
                callbacks.current.onChange(update.state.doc.toString())
              }
              if (update.selectionSet && update.view.hasFocus) reportSelection(update.view)
            }),
            EditorView.domEventHandlers({
              mouseup: (_event, currentView) => {
                reportSelection(currentView)
              },
              paste: (event, currentView) => {
                const files = [...(event.clipboardData?.files ?? [])].filter((file) =>
                  file.type.startsWith('image/')
                )
                if (!files.length) return false
                event.preventDefault()
                insertImages(files, currentView.state.selection.main.from, currentView)
                return true
              },
              dragover: (event) => {
                if (event.dataTransfer?.types.includes('Files')) {
                  event.preventDefault()
                  return true
                }
                return false
              },
              drop: (event, currentView) => {
                const files = [...(event.dataTransfer?.files ?? [])]
                if (!files.length) return false
                event.preventDefault()
                if (files.some((file) => !file.type.startsWith('image/'))) {
                  callbacks.current.onError('Drop PNG, JPEG, WebP, or GIF images.')
                  return true
                }
                insertImages(
                  files,
                  currentView.posAtCoords({ x: event.clientX, y: event.clientY }) ??
                    currentView.state.selection.main.from,
                  currentView
                )
                return true
              }
            })
          ]
        })
      })

      view.current = editor

      if (callbacks.current.autoFocus && host.current && canAutoFocusEditor(host.current)) {
        editor.focus()
        editor.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
      }

      const outside = (event: Event): void => dismissSketch(editor, event.target)
      const onCopyOrCut = (): void => {
        const { from, to } = editor.state.selection.main
        const text = from === to ? editor.state.doc.lineAt(from).text : editor.state.sliceDoc(from, to)
        void assets.flush(text).catch((error: unknown) => {
          callbacks.current.onError(error instanceof Error ? error.message : String(error))
        })
      }

      document.addEventListener('pointerdown', outside, true)
      document.addEventListener('focusin', outside, true)
      editor.dom.addEventListener('copy', onCopyOrCut, true)
      editor.dom.addEventListener('cut', onCopyOrCut, true)

      return () => {
        alive = false
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('focusin', outside, true)
        editor.dom.removeEventListener('copy', onCopyOrCut, true)
        editor.dom.removeEventListener('cut', onCopyOrCut, true)
        editor.destroy()
        view.current = null
        sketchAssets.current = null
      }
    }, [props.filePath])

    useEffect(() => {
      sketchAssets.current?.setAssetsDir(props.assetsDir)
    }, [props.assetsDir])

    useEffect(() => {
      if (!view.current || !sketchAssets.current) return
      const normalized = normalizeSketchSettings(props.sketchSettings ?? DEFAULT_SKETCH_SETTINGS)
      view.current.dispatch({
        effects: shortcutCompartment.current.reconfigure(sketchKeymap(normalized, sketchAssets.current))
      })
    }, [props.sketchSettings?.shortcut, props.sketchSettings?.width, props.sketchSettings?.height])

    useEffect(() => {
      view.current?.dispatch({
        effects: numberGutter.current.reconfigure(props.showLineNumbers ? notebookLineNumbers : [])
      })
    }, [props.showLineNumbers])

    useEffect(() => {
      view.current?.requestMeasure()
    }, [props.textLayout, props.theme?.theme, props.theme?.effectiveAppearance])

    useEffect(() => {
      const onThemeApplied = (): void => {
        view.current?.requestMeasure()
      }
      window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)
      return () => {
        window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
      }
    }, [])

    return <div ref={host} className="writing-editor" data-layout={props.textLayout ?? 'thin'} />
  }
)
