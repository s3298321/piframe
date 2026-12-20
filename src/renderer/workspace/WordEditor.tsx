import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import { Extension, type Editor } from '@tiptap/core'
import Color from '@tiptap/extension-color'
import Highlight from '@tiptap/extension-highlight'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import { Table } from '@tiptap/extension-table'
import TableCell from '@tiptap/extension-table-cell'
import TableHeader from '@tiptap/extension-table-header'
import TableRow from '@tiptap/extension-table-row'
import TextAlign from '@tiptap/extension-text-align'
import { TextStyle } from '@tiptap/extension-text-style'
import Underline from '@tiptap/extension-underline'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import type { DocumentFileContentResult, TextLayout } from '@shared/types'
import { quoteSelectionText } from '../../core/quote-selection'
import type { FloatingAskOffer } from './AskOfferButton'
import { WorkspaceIcon } from './icons'
import './word-editor.css'

export interface WordEditorProps {
  file: DocumentFileContentResult
  isInContext: boolean
  textLayout?: TextLayout
  reloadVersion?: number
  onChange: (html: string) => void
  onSaveNow: () => void
  onOffer: (offer: FloatingAskOffer | null) => void
  onConvertToModern?: () => void
  onSaveAsCopy?: () => void
  onError?: (error: string) => void
}

type BlockStyleValue = 'paragraph' | 'h1' | 'h2' | 'h3' | 'h4' | 'blockquote'
type ActivePopover = 'none' | 'text-color' | 'highlight-color' | 'link'

interface SearchMatch {
  from: number
  to: number
}

interface FindPluginState {
  matches: SearchMatch[]
  activeIndex: number
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const FIND_PLUGIN_KEY = new PluginKey<FindPluginState>('wordEditorFindHighlight')

const TEXT_COLOR_SWATCHES = [
  '#dedee3',
  '#252529',
  '#8b8b96',
  '#d9534f',
  '#e07a3c',
  '#d4a017',
  '#4caf7d',
  '#3b82f6',
  '#7c5ce6',
  '#c0569c',
  '#0f766e',
  '#9a3412'
] as const

const HIGHLIGHT_SWATCHES = [
  'rgba(250, 204, 21, 0.36)',
  'rgba(74, 222, 128, 0.30)',
  'rgba(96, 165, 250, 0.30)',
  'rgba(244, 114, 182, 0.30)',
  'rgba(192, 132, 252, 0.32)',
  'rgba(251, 146, 60, 0.32)',
  'rgba(45, 212, 191, 0.30)',
  'rgba(248, 113, 113, 0.30)',
  'rgba(161, 161, 170, 0.28)',
  'rgba(56, 189, 248, 0.28)'
] as const

const ShadedTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      backgroundColor: {
        default: null,
        parseHTML: (element: HTMLElement): string | null =>
          element.style.backgroundColor || element.getAttribute('data-background-color') || null,
        renderHTML: (attributes: Record<string, unknown>): Record<string, string> => {
          const color = typeof attributes.backgroundColor === 'string' ? attributes.backgroundColor.trim() : ''
          return color ? { style: `background-color: ${color}` } : {}
        }
      }
    }
  }
})

const ShadedTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      backgroundColor: {
        default: null,
        parseHTML: (element: HTMLElement): string | null =>
          element.style.backgroundColor || element.getAttribute('data-background-color') || null,
        renderHTML: (attributes: Record<string, unknown>): Record<string, string> => {
          const color = typeof attributes.backgroundColor === 'string' ? attributes.backgroundColor.trim() : ''
          return color ? { style: `background-color: ${color}` } : {}
        }
      }
    }
  }
})

const FindHighlightExtension = Extension.create({
  name: 'wordFindHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindPluginState>({
        key: FIND_PLUGIN_KEY,
        state: {
          init: (): FindPluginState => ({ matches: [], activeIndex: -1 }),
          apply: (tr, prev): FindPluginState => {
            const meta = tr.getMeta(FIND_PLUGIN_KEY) as FindPluginState | undefined
            if (meta) return meta
            if (!tr.docChanged || prev.matches.length === 0) return prev
            const mapped: SearchMatch[] = []
            for (const match of prev.matches) {
              const from = tr.mapping.map(match.from, 1)
              const to = tr.mapping.map(match.to, -1)
              if (to > from) mapped.push({ from, to })
            }
            return {
              matches: mapped,
              activeIndex: mapped.length ? Math.min(prev.activeIndex, mapped.length - 1) : -1
            }
          }
        },
        props: {
          decorations: (state) => {
            const pluginState = FIND_PLUGIN_KEY.getState(state)
            if (!pluginState || pluginState.matches.length === 0) return DecorationSet.empty
            const decorations: Decoration[] = []
            for (let i = 0; i < pluginState.matches.length; i++) {
              const match = pluginState.matches[i]
              if (!match || match.from < 0 || match.to > state.doc.content.size || match.from >= match.to) {
                continue
              }
              decorations.push(
                Decoration.inline(match.from, match.to, {
                  class:
                    i === pluginState.activeIndex
                      ? 'word-find-match word-find-match-active'
                      : 'word-find-match'
                })
              )
            }
            return DecorationSet.create(state.doc, decorations)
          }
        }
      })
    ]
  }
})

type WordIconName =
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'alignJustify'
  | 'bulletList'
  | 'orderedList'
  | 'link'
  | 'image'
  | 'table'
  | 'code'
  | 'highlight'

const WORD_ICONS: Record<WordIconName, ReactNode> = {
  alignLeft: <path d="M4 6h16M4 10h10M4 14h16M4 18h10" />,
  alignCenter: <path d="M4 6h16M7 10h10M4 14h16M7 18h10" />,
  alignRight: <path d="M4 6h16M10 10h10M4 14h16M10 18h10" />,
  alignJustify: <path d="M4 6h16M4 10h16M4 14h16M4 18h16" />,
  bulletList: (
    <>
      <circle cx="5" cy="7" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="5" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="5" cy="17" r="1.1" fill="currentColor" stroke="none" />
      <path d="M9 7h11M9 12h11M9 17h11" />
    </>
  ),
  orderedList: (
    <>
      <path d="M10 7h10M10 12h10M10 17h10" />
      <path d="M4 6h1v3M4 11h2l-2 2h2M4 16h2v1H5m1 0v1H4" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.2" />
      <path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07L13.3 18.8" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 16-5-5-6 6-2-2-5 5" />
    </>
  ),
  table: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9.5h18M3 14.5h18M9 4v16M15 4v16" />
    </>
  ),
  code: <path d="m8 8-4 4 4 4m8-8 4 4-4 4m-5.5 2 3-12" />,
  highlight: (
    <>
      <path d="m14 4 6 6-9 9H5v-6l9-9Z" />
      <path d="M4 20h16" />
    </>
  )
}

function WordIcon({ name, size = 14 }: { name: WordIconName; size?: number }): JSX.Element {
  return (
    <svg
      className="workspace-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {WORD_ICONS[name]}
    </svg>
  )
}

function normalizeLinkHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return null
  if (/^(https?:|mailto:|tel:|\/|#)/i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Failed to read image file.'))
      }
    }
    reader.onerror = () => {
      reject(new Error('Failed to read image file.'))
    }
    reader.readAsDataURL(file)
  })
}

function findDocumentMatches(doc: ProseMirrorNode, query: string): SearchMatch[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const matches: SearchMatch[] = []

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    let blockText = ''
    const charPositions: number[] = []
    node.descendants((child, childOffset) => {
      if (child.isText && child.text) {
        const startPos = pos + 1 + childOffset
        for (let i = 0; i < child.text.length; i++) {
          blockText += child.text[i]
          charPositions.push(startPos + i)
        }
      } else if (child.type.name === 'hardBreak') {
        blockText += '\n'
        charPositions.push(pos + 1 + childOffset)
      }
      return true
    })

    if (!blockText) return false
    const lower = blockText.toLowerCase()
    let idx = lower.indexOf(needle)
    while (idx !== -1) {
      const from = charPositions[idx]
      const endPos = charPositions[idx + needle.length - 1]
      if (from !== undefined && endPos !== undefined) {
        matches.push({ from, to: endPos + 1 })
      }
      idx = lower.indexOf(needle, idx + needle.length)
    }
    return false
  })

  return matches
}

function extractProseMirrorSelectionText(editor: Editor): string {
  const { selection, doc } = editor.state
  if (selection.empty) return ''

  // Multi-cell table selection (CellSelection has multiple ranges).
  if (selection.ranges.length > 1) {
    const rows = new Map<number, string[]>()
    for (const range of selection.ranges) {
      const cellText = doc.textBetween(range.$from.pos, range.$to.pos, ' ').trim()
      let rowPos = range.$from.pos
      for (let d = range.$from.depth; d > 0; d--) {
        if (range.$from.node(d).type.name === 'tableRow') {
          rowPos = range.$from.before(d)
          break
        }
      }
      const existing = rows.get(rowPos)
      if (existing) existing.push(cellText)
      else rows.set(rowPos, [cellText])
    }
    return [...rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, cells]) => cells.join('\t'))
      .join('\n')
      .trim()
  }

  const { from, to } = selection
  let spansTable = false
  doc.nodesBetween(from, to, (node) => {
    if (node.type.name === 'tableRow') {
      spansTable = true
      return false
    }
    return true
  })

  if (!spansTable) {
    return doc.textBetween(from, to, '\n').trim()
  }

  const lines: string[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'tableRow') {
      const cells: string[] = []
      node.forEach((cell, offset) => {
        const cellStart = pos + 1 + offset
        const cellEnd = cellStart + cell.nodeSize
        const sliceFrom = Math.max(from, cellStart + 1)
        const sliceTo = Math.min(to, cellEnd - 1)
        if (sliceFrom < sliceTo) {
          const cellText = doc.textBetween(sliceFrom, sliceTo, ' ').trim()
          if (cellText) cells.push(cellText)
        }
      })
      if (cells.length) lines.push(cells.join('\t'))
      return false
    }
    if (node.isTextblock) {
      const blockFrom = Math.max(from, pos + 1)
      const blockTo = Math.min(to, pos + node.nodeSize - 1)
      if (blockFrom < blockTo) {
        lines.push(doc.textBetween(blockFrom, blockTo, '\n').trim())
      }
      return false
    }
    return true
  })

  return (lines.length ? lines.join('\n') : doc.textBetween(from, to, '\n')).trim()
}

function getBlockStyleValue(editor: Editor): BlockStyleValue {
  if (editor.isActive('blockquote')) return 'blockquote'
  if (editor.isActive('heading', { level: 1 })) return 'h1'
  if (editor.isActive('heading', { level: 2 })) return 'h2'
  if (editor.isActive('heading', { level: 3 })) return 'h3'
  if (editor.isActive('heading', { level: 4 })) return 'h4'
  return 'paragraph'
}

function getActiveAlignment(editor: Editor): 'left' | 'center' | 'right' | 'justify' {
  if (editor.isActive({ textAlign: 'center' })) return 'center'
  if (editor.isActive({ textAlign: 'right' })) return 'right'
  if (editor.isActive({ textAlign: 'justify' })) return 'justify'
  return 'left'
}

function computeSelectionAnchor(
  editor: Editor,
  surface: HTMLElement | null
): { x: number; y: number } {
  const domSelection = window.getSelection()
  if (domSelection && domSelection.rangeCount > 0 && !domSelection.isCollapsed) {
    const range = domSelection.getRangeAt(0)
    const box = range.getBoundingClientRect()
    if (box.width > 0 || box.height > 0) {
      return { x: box.left + box.width / 2, y: Math.max(60, box.top) }
    }
  }

  try {
    const { from, to } = editor.state.selection
    const start = editor.view.coordsAtPos(from)
    const end = editor.view.coordsAtPos(to)
    if (start && end && (start.left !== 0 || start.top !== 0 || end.right !== 0)) {
      return {
        x: (start.left + end.right) / 2,
        y: Math.max(60, Math.min(start.top, end.top))
      }
    }
  } catch {
    // Layout measurements may be unavailable in headless/jsdom environments.
  }

  if (surface) {
    const rect = surface.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: Math.max(60, rect.top) }
  }
  return { x: 120, y: 60 }
}

/** Rich TipTap Word (.docx / .doc) editor with toolbar, tables, find/replace, and "Ask about this". */
export function WordEditor({
  file,
  isInContext,
  textLayout = 'thin',
  reloadVersion = 0,
  onChange,
  onSaveNow,
  onOffer,
  onConvertToModern,
  onSaveAsCopy,
  onError
}: WordEditorProps): JSX.Element {
  const [activePopover, setActivePopover] = useState<ActivePopover>('none')
  const [linkDraft, setLinkDraft] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [matches, setMatches] = useState<SearchMatch[]>([])
  const [activeMatchIndex, setActiveMatchIndex] = useState(-1)
  const [docRevision, setDocRevision] = useState(0)

  const rootRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)

  const suppressUpdateRef = useRef(false)
  const findOpenRef = useRef(findOpen)
  findOpenRef.current = findOpen
  const activeMatchIndexRef = useRef(activeMatchIndex)
  activeMatchIndexRef.current = activeMatchIndex
  const pointerDownInSurfaceRef = useRef(false)
  const lastLoadedRef = useRef<{ path: string; reloadVersion: number }>({
    path: file.path,
    reloadVersion
  })
  const callbacksRef = useRef({
    onChange,
    onSaveNow,
    onOffer,
    onError,
    filePath: file.path,
    isInContext,
    readOnly: file.readOnly
  })
  callbacksRef.current = {
    onChange,
    onSaveNow,
    onOffer,
    onError,
    filePath: file.path,
    isInContext,
    readOnly: file.readOnly
  }

  const insertImageFiles = useCallback(async (targetEditor: Editor, files: File[]): Promise<void> => {
    if (callbacksRef.current.readOnly) return
    for (const imgFile of files) {
      if (!imgFile.type.startsWith('image/')) continue
      if (imgFile.size > MAX_IMAGE_BYTES) {
        callbacksRef.current.onError?.('Images must be at most 20 MiB.')
        continue
      }
      try {
        const dataUri = await readFileAsDataUrl(imgFile)
        if (targetEditor.isDestroyed) return
        const alt = imgFile.name.replace(/[\r\n]/g, '') || 'Image'
        targetEditor.chain().focus().setImage({ src: dataUri, alt }).run()
      } catch (cause: unknown) {
        callbacksRef.current.onError?.(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [])

  const reportSelection = useCallback((targetEditor: Editor | null): void => {
    const surface = surfaceRef.current
    if (!targetEditor || targetEditor.isDestroyed || !surface) {
      callbacksRef.current.onOffer(null)
      return
    }

    const collapseSelection = (): void => {
      if (!targetEditor.isDestroyed && !targetEditor.state.selection.empty) {
        targetEditor.commands.setTextSelection(targetEditor.state.selection.to)
      }
      window.getSelection()?.removeAllRanges()
    }

    if (!targetEditor.state.selection.empty) {
      const text = extractProseMirrorSelectionText(targetEditor)
      if (!text) {
        callbacksRef.current.onOffer(null)
        return
      }
      const { x, y } = computeSelectionAnchor(targetEditor, surface)
      callbacksRef.current.onOffer({
        quote: {
          text,
          source: 'document',
          filePath: callbacksRef.current.filePath,
          isPrivateFile: !callbacksRef.current.isInContext
        },
        x,
        y,
        onAttach: collapseSelection
      })
      return
    }

    const domSelection = window.getSelection()
    if (!domSelection || domSelection.isCollapsed || !domSelection.rangeCount) {
      callbacksRef.current.onOffer(null)
      return
    }
    const range = domSelection.getRangeAt(0)
    if (!surface.contains(range.startContainer) || !surface.contains(range.endContainer)) {
      callbacksRef.current.onOffer(null)
      return
    }
    const text = quoteSelectionText(domSelection).trim()
    if (!text) {
      callbacksRef.current.onOffer(null)
      return
    }
    const box = range.getBoundingClientRect()
    const anchor =
      box.width > 0 || box.height > 0
        ? { x: box.left + box.width / 2, y: Math.max(60, box.top) }
        : computeSelectionAnchor(targetEditor, surface)

    callbacksRef.current.onOffer({
      quote: {
        text,
        source: 'document',
        filePath: callbacksRef.current.filePath,
        isPrivateFile: !callbacksRef.current.isInContext
      },
      x: anchor.x,
      y: anchor.y,
      onAttach: collapseSelection
    })
  }, [])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
        underline: false,
        link: false
      }),
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https'
      }),
      Image.configure({ allowBase64: true }),
      Table.configure({ resizable: true }),
      TableRow,
      ShadedTableCell,
      ShadedTableHeader,
      Subscript,
      Superscript,
      FindHighlightExtension
    ],
    content: file.html || '<p></p>',
    editable: !file.readOnly,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        'aria-label': `Document editor: ${file.name}`,
        spellcheck: 'true'
      },
      handleKeyDown: (_view, event) => {
        const mod = event.metaKey || event.ctrlKey
        const key = event.key.toLowerCase()
        if (mod && key === 's') {
          event.preventDefault()
          if (!callbacksRef.current.readOnly) callbacksRef.current.onSaveNow()
          return true
        }
        return false
      },
      handlePaste: (_view, event) => {
        if (callbacksRef.current.readOnly) return false
        const imageFiles = Array.from(event.clipboardData?.files ?? []).filter((f) =>
          f.type.startsWith('image/')
        )
        if (!imageFiles.length) return false
        event.preventDefault()
        if (editorRef.current) {
          void insertImageFiles(editorRef.current, imageFiles)
        }
        return true
      },
      handleDrop: (_view, event) => {
        if (callbacksRef.current.readOnly) return false
        const imageFiles = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
          f.type.startsWith('image/')
        )
        if (!imageFiles.length) return false
        event.preventDefault()
        if (editorRef.current) {
          void insertImageFiles(editorRef.current, imageFiles)
        }
        return true
      }
    },
    onUpdate: ({ editor: currentEditor }) => {
      if (findOpenRef.current) setDocRevision((v) => v + 1)
      if (suppressUpdateRef.current || callbacksRef.current.readOnly) return
      callbacksRef.current.onChange(currentEditor.getHTML())
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      reportSelection(currentEditor)
    }
  })

  const editorRef = useRef<Editor | null>(null)
  editorRef.current = editor

  // Sync external document changes only when file path or reloadVersion changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const prev = lastLoadedRef.current
    if (prev.path === file.path && prev.reloadVersion === reloadVersion) return
    lastLoadedRef.current = { path: file.path, reloadVersion }
    suppressUpdateRef.current = true
    editor.commands.setContent(file.html || '<p></p>', { emitUpdate: false })
    suppressUpdateRef.current = false
    setDocRevision((v) => v + 1)
    setActivePopover('none')
    callbacksRef.current.onOffer(null)
  }, [editor, file.path, file.html, reloadVersion])

  // Sync readOnly state cleanly without recreating the editor.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (editor.isEditable === file.readOnly) {
      editor.setEditable(!file.readOnly, false)
    }
  }, [editor, file.readOnly])

  // Clear Ask-about-this offer on unmount.
  useEffect(() => {
    return () => {
      callbacksRef.current.onOffer(null)
    }
  }, [])

  // Mouseup selection listener for Ask-about-this (works in editable, read-only, and jsdom).
  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target instanceof Node ? event.target : null
      pointerDownInSurfaceRef.current = Boolean(target && surfaceRef.current?.contains(target))
    }

    const onMouseUp = (event: MouseEvent): void => {
      const startedInSurface = pointerDownInSurfaceRef.current
      pointerDownInSurfaceRef.current = false
      const target = event.target instanceof Element ? event.target : null
      if (
        target?.closest('.ask-about') ||
        target?.closest('.word-toolbar') ||
        target?.closest('.word-table-bar') ||
        target?.closest('.word-find-bar') ||
        target?.closest('.word-popover')
      ) {
        return
      }
      const inSurface = Boolean(target && surfaceRef.current?.contains(target))
      if (!inSurface && !startedInSurface) {
        callbacksRef.current.onOffer(null)
        return
      }
      reportSelection(editorRef.current)
    }

    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('mouseup', onMouseUp)
    }
  }, [reportSelection])

  // Global keyboard shortcuts (Cmd/Ctrl+S, Cmd/Ctrl+F, Cmd/Ctrl+K, Escape).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()

      if (mod && key === 's') {
        event.preventDefault()
        if (!callbacksRef.current.readOnly) callbacksRef.current.onSaveNow()
        return
      }

      if (mod && key === 'f') {
        event.preventDefault()
        const currentEditor = editorRef.current
        if (currentEditor && !currentEditor.isDestroyed && !currentEditor.state.selection.empty) {
          const selected = extractProseMirrorSelectionText(currentEditor)
          if (selected && !selected.includes('\n') && selected.length <= 80) {
            setFindQuery(selected)
          }
        }
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        })
        return
      }

      if (mod && key === 'k' && !callbacksRef.current.readOnly) {
        const currentEditor = editorRef.current
        if (currentEditor && rootRef.current?.contains(document.activeElement)) {
          event.preventDefault()
          const href = currentEditor.getAttributes('link').href
          setLinkDraft(typeof href === 'string' ? href : '')
          setActivePopover('link')
          requestAnimationFrame(() => linkInputRef.current?.focus())
        }
        return
      }

      if (event.key === 'Escape') {
        if (activePopover !== 'none') {
          setActivePopover('none')
        } else if (findOpen) {
          setFindOpen(false)
          editorRef.current?.commands.focus()
        } else {
          callbacksRef.current.onOffer(null)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePopover, findOpen])

  // Close open toolbar popover when clicking outside.
  useEffect(() => {
    if (activePopover === 'none') return
    const onPointerDown = (event: PointerEvent): void => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setActivePopover('none')
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [activePopover])

  const scrollMatchIntoView = useCallback((targetEditor: Editor, match: SearchMatch): void => {
    try {
      const domPos = targetEditor.view.domAtPos(match.from)
      const element =
        domPos.node instanceof Element ? domPos.node : domPos.node.parentElement
      if (element && typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
    } catch {
      // Ignore in headless environments without full DOM layout.
    }
  }, [])

  // Recompute Find & Replace matches and sync ProseMirror highlight decorations.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (!findOpen || !findQuery.trim()) {
      setMatches([])
      activeMatchIndexRef.current = -1
      setActiveMatchIndex(-1)
      const prevPluginState = FIND_PLUGIN_KEY.getState(editor.state)
      if (prevPluginState && prevPluginState.matches.length > 0) {
        const tr = editor.state.tr.setMeta(FIND_PLUGIN_KEY, {
          matches: [],
          activeIndex: -1
        } satisfies FindPluginState)
        editor.view.dispatch(tr)
      }
      return
    }

    const found = findDocumentMatches(editor.state.doc, findQuery)
    const prev = activeMatchIndexRef.current
    const next = found.length === 0 ? -1 : prev >= 0 && prev < found.length ? prev : 0
    activeMatchIndexRef.current = next
    setMatches(found)
    setActiveMatchIndex(next)
    const tr = editor.state.tr.setMeta(FIND_PLUGIN_KEY, {
      matches: found,
      activeIndex: next
    } satisfies FindPluginState)
    editor.view.dispatch(tr)
  }, [editor, findOpen, findQuery, docRevision])

  const stepMatch = useCallback(
    (delta: 1 | -1): void => {
      if (!editor || editor.isDestroyed || matches.length === 0) return
      const nextIndex =
        activeMatchIndex < 0
          ? 0
          : (activeMatchIndex + delta + matches.length) % matches.length
      activeMatchIndexRef.current = nextIndex
      setActiveMatchIndex(nextIndex)
      const tr = editor.state.tr.setMeta(FIND_PLUGIN_KEY, {
        matches,
        activeIndex: nextIndex
      } satisfies FindPluginState)
      editor.view.dispatch(tr)
      const target = matches[nextIndex]
      if (target) scrollMatchIntoView(editor, target)
    },
    [editor, matches, activeMatchIndex, scrollMatchIntoView]
  )

  const handleReplaceCurrent = useCallback((): void => {
    if (!editor || editor.isDestroyed || file.readOnly || matches.length === 0) return
    const idx = activeMatchIndex >= 0 && activeMatchIndex < matches.length ? activeMatchIndex : 0
    const target = matches[idx]
    if (!target) return
    const tr = editor.state.tr.insertText(replaceText, target.from, target.to)
    editor.view.dispatch(tr)
  }, [editor, file.readOnly, matches, activeMatchIndex, replaceText])

  const handleReplaceAll = useCallback((): void => {
    if (!editor || editor.isDestroyed || file.readOnly || matches.length === 0) return
    const tr = editor.state.tr
    for (let i = matches.length - 1; i >= 0; i--) {
      const target = matches[i]
      if (target) tr.insertText(replaceText, target.from, target.to)
    }
    editor.view.dispatch(tr)
  }, [editor, file.readOnly, matches, replaceText])

  const handleBlockStyleChange = (value: BlockStyleValue): void => {
    if (!editor || file.readOnly) return
    const chain = editor.chain().focus()
    if (value === 'blockquote') {
      if (editor.isActive('heading')) chain.setParagraph()
      if (!editor.isActive('blockquote')) chain.setBlockquote()
      chain.run()
      return
    }
    if (editor.isActive('blockquote')) chain.toggleBlockquote()
    if (value === 'paragraph') {
      chain.setParagraph().run()
      return
    }
    const level = Number(value.slice(1)) as 1 | 2 | 3 | 4
    chain.setHeading({ level }).run()
  }

  const handleOpenLinkPopover = (): void => {
    if (!editor || file.readOnly) return
    if (activePopover === 'link') {
      setActivePopover('none')
      return
    }
    const href = editor.getAttributes('link').href
    setLinkDraft(typeof href === 'string' ? href : '')
    setActivePopover('link')
    requestAnimationFrame(() => linkInputRef.current?.focus())
  }

  const handleApplyLink = (event: FormEvent): void => {
    event.preventDefault()
    if (!editor || file.readOnly) return
    const trimmed = linkDraft.trim()
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      setActivePopover('none')
      return
    }
    const normalized = normalizeLinkHref(trimmed)
    if (!normalized) {
      onError?.('Please enter a valid http(s), mailto, or relative link.')
      return
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run()
    setActivePopover('none')
  }

  const handleRemoveLink = (): void => {
    if (!editor || file.readOnly) return
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    setActivePopover('none')
  }

  const handleImageFileInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!selected.length || !editor) return
    void insertImageFiles(editor, selected)
  }

  const uniqueWarnings = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const warning of file.warnings) {
      const msg = warning.message.trim()
      if (msg && !seen.has(msg)) {
        seen.add(msg)
        list.push(msg)
      }
    }
    return list
  }, [file.warnings])

  const showNoticeStrip = file.format === 'doc' || file.readOnly || uniqueWarnings.length > 0
  const inTable = Boolean(editor && !file.readOnly && editor.isActive('table'))
  const currentTextColor =
    typeof editor?.getAttributes('textStyle').color === 'string'
      ? editor.getAttributes('textStyle').color
      : ''
  const currentHighlightColor =
    typeof editor?.getAttributes('highlight').color === 'string'
      ? editor.getAttributes('highlight').color
      : ''
  const blockStyle = editor ? getBlockStyleValue(editor) : 'paragraph'
  const activeAlign = editor ? getActiveAlignment(editor) : 'left'

  const preventFocusLoss = (event: ReactMouseEvent): void => {
    event.preventDefault()
  }

  return (
    <div className="word-editor" ref={rootRef} data-layout={textLayout}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="word-hidden-file-input"
        aria-label="Insert image file"
        onChange={handleImageFileInput}
      />

      {file.readOnly ? (
        <div className="word-toolbar" role="toolbar" aria-label="Document controls">
          <span className="word-toolbar-readonly-badge">
            <WorkspaceIcon name="lock" size={12} />
            <span>Read-only</span>
          </span>
          <div className="word-toolbar-group word-toolbar-right">
            <button
              type="button"
              className={`word-tool-btn${findOpen ? ' active' : ''}`}
              aria-label="Find in document"
              title="Find (⌘F)"
              onMouseDown={preventFocusLoss}
              onClick={() => {
                setFindOpen((open) => !open)
                if (!findOpen) requestAnimationFrame(() => findInputRef.current?.focus())
              }}
            >
              <WorkspaceIcon name="search" size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div className="word-toolbar" role="toolbar" aria-label="Formatting toolbar" ref={popoverRef}>
          <div className="word-toolbar-group">
            <button
              type="button"
              className="word-tool-btn"
              aria-label="Undo"
              title="Undo (⌘Z)"
              disabled={!editor?.can().undo()}
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().undo().run()}
            >
              <WorkspaceIcon name="undo" size={14} />
            </button>
            <button
              type="button"
              className="word-tool-btn"
              aria-label="Redo"
              title="Redo (⇧⌘Z)"
              disabled={!editor?.can().redo()}
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().redo().run()}
            >
              <WorkspaceIcon name="redo" size={14} />
            </button>
          </div>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <select
            className="word-block-select"
            aria-label="Block style"
            value={blockStyle}
            onChange={(event) => handleBlockStyleChange(event.target.value as BlockStyleValue)}
          >
            <option value="paragraph">Paragraph</option>
            <option value="h1">Heading 1</option>
            <option value="h2">Heading 2</option>
            <option value="h3">Heading 3</option>
            <option value="h4">Heading 4</option>
            <option value="blockquote">Blockquote</option>
          </select>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <div className="word-toolbar-group">
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('bold') ? ' active' : ''}`}
              aria-label="Bold"
              aria-pressed={Boolean(editor?.isActive('bold'))}
              title="Bold (⌘B)"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('italic') ? ' active' : ''}`}
              aria-label="Italic"
              aria-pressed={Boolean(editor?.isActive('italic'))}
              title="Italic (⌘I)"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <em>I</em>
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('underline') ? ' active' : ''}`}
              aria-label="Underline"
              aria-pressed={Boolean(editor?.isActive('underline'))}
              title="Underline (⌘U)"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
            >
              <span style={{ textDecoration: 'underline' }}>U</span>
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('strike') ? ' active' : ''}`}
              aria-label="Strikethrough"
              aria-pressed={Boolean(editor?.isActive('strike'))}
              title="Strikethrough"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleStrike().run()}
            >
              <span style={{ textDecoration: 'line-through' }}>S</span>
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('code') ? ' active' : ''}`}
              aria-label="Inline code"
              aria-pressed={Boolean(editor?.isActive('code'))}
              title="Inline code"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleCode().run()}
            >
              <WordIcon name="code" />
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('subscript') ? ' active' : ''}`}
              aria-label="Subscript"
              aria-pressed={Boolean(editor?.isActive('subscript'))}
              title="Subscript"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleSubscript().run()}
            >
              <span>
                x<sub>2</sub>
              </span>
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('superscript') ? ' active' : ''}`}
              aria-label="Superscript"
              aria-pressed={Boolean(editor?.isActive('superscript'))}
              title="Superscript"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleSuperscript().run()}
            >
              <span>
                x<sup>2</sup>
              </span>
            </button>
          </div>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <div className="word-toolbar-group">
            <div className="word-popover-anchor">
              <button
                type="button"
                className={`word-tool-btn word-color-btn${activePopover === 'text-color' ? ' active' : ''}`}
                aria-label="Text color"
                aria-expanded={activePopover === 'text-color'}
                title="Text color"
                onMouseDown={preventFocusLoss}
                onClick={() =>
                  setActivePopover((cur) => (cur === 'text-color' ? 'none' : 'text-color'))
                }
              >
                <span className="word-color-glyph">A</span>
                <span
                  className="word-color-bar"
                  style={{ backgroundColor: currentTextColor || 'currentColor' }}
                />
              </button>
              {activePopover === 'text-color' && (
                <div className="word-popover" role="dialog" aria-label="Text color swatches">
                  <div className="word-popover-title">Text color</div>
                  <div className="word-swatch-grid">
                    {TEXT_COLOR_SWATCHES.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        className={`word-swatch${currentTextColor.toLowerCase() === swatch.toLowerCase() ? ' selected' : ''}`}
                        style={{ backgroundColor: swatch }}
                        aria-label={`Set text color ${swatch}`}
                        onMouseDown={preventFocusLoss}
                        onClick={() => {
                          editor?.chain().focus().setColor(swatch).run()
                          setActivePopover('none')
                        }}
                      />
                    ))}
                  </div>
                  <div className="word-popover-footer">
                    <label className="word-custom-color-label">
                      <span>Custom</span>
                      <input
                        type="color"
                        className="word-custom-color-input"
                        value={currentTextColor.startsWith('#') ? currentTextColor : '#dedee3'}
                        onChange={(event) => {
                          editor?.chain().focus().setColor(event.target.value).run()
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="word-popover-reset"
                      onMouseDown={preventFocusLoss}
                      onClick={() => {
                        editor?.chain().focus().unsetColor().run()
                        setActivePopover('none')
                      }}
                    >
                      Reset color
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="word-popover-anchor">
              <button
                type="button"
                className={`word-tool-btn word-color-btn${activePopover === 'highlight-color' || editor?.isActive('highlight') ? ' active' : ''}`}
                aria-label="Highlight color"
                aria-expanded={activePopover === 'highlight-color'}
                title="Highlight color"
                onMouseDown={preventFocusLoss}
                onClick={() =>
                  setActivePopover((cur) => (cur === 'highlight-color' ? 'none' : 'highlight-color'))
                }
              >
                <WordIcon name="highlight" size={13} />
                <span
                  className="word-color-bar"
                  style={{ backgroundColor: currentHighlightColor || 'transparent' }}
                />
              </button>
              {activePopover === 'highlight-color' && (
                <div className="word-popover" role="dialog" aria-label="Highlight color swatches">
                  <div className="word-popover-title">Highlight</div>
                  <div className="word-swatch-grid">
                    {HIGHLIGHT_SWATCHES.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        className={`word-swatch${currentHighlightColor === swatch ? ' selected' : ''}`}
                        style={{ backgroundColor: swatch }}
                        aria-label={`Set highlight ${swatch}`}
                        onMouseDown={preventFocusLoss}
                        onClick={() => {
                          editor?.chain().focus().setHighlight({ color: swatch }).run()
                          setActivePopover('none')
                        }}
                      />
                    ))}
                  </div>
                  <div className="word-popover-footer">
                    <button
                      type="button"
                      className="word-popover-reset"
                      onMouseDown={preventFocusLoss}
                      onClick={() => {
                        editor?.chain().focus().unsetHighlight().run()
                        setActivePopover('none')
                      }}
                    >
                      Reset color
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <div className="word-toolbar-group">
            <button
              type="button"
              className={`word-tool-btn${activeAlign === 'left' ? ' active' : ''}`}
              aria-label="Align left"
              aria-pressed={activeAlign === 'left'}
              title="Align left"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().setTextAlign('left').run()}
            >
              <WordIcon name="alignLeft" />
            </button>
            <button
              type="button"
              className={`word-tool-btn${activeAlign === 'center' ? ' active' : ''}`}
              aria-label="Align center"
              aria-pressed={activeAlign === 'center'}
              title="Align center"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().setTextAlign('center').run()}
            >
              <WordIcon name="alignCenter" />
            </button>
            <button
              type="button"
              className={`word-tool-btn${activeAlign === 'right' ? ' active' : ''}`}
              aria-label="Align right"
              aria-pressed={activeAlign === 'right'}
              title="Align right"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().setTextAlign('right').run()}
            >
              <WordIcon name="alignRight" />
            </button>
            <button
              type="button"
              className={`word-tool-btn${activeAlign === 'justify' ? ' active' : ''}`}
              aria-label="Justify"
              aria-pressed={activeAlign === 'justify'}
              title="Justify"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().setTextAlign('justify').run()}
            >
              <WordIcon name="alignJustify" />
            </button>
          </div>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <div className="word-toolbar-group">
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('bulletList') ? ' active' : ''}`}
              aria-label="Bullet list"
              aria-pressed={Boolean(editor?.isActive('bulletList'))}
              title="Bullet list"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <WordIcon name="bulletList" />
            </button>
            <button
              type="button"
              className={`word-tool-btn${editor?.isActive('orderedList') ? ' active' : ''}`}
              aria-label="Numbered list"
              aria-pressed={Boolean(editor?.isActive('orderedList'))}
              title="Numbered list"
              onMouseDown={preventFocusLoss}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <WordIcon name="orderedList" />
            </button>
          </div>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <div className="word-toolbar-group">
            <div className="word-popover-anchor">
              <button
                type="button"
                className={`word-tool-btn${activePopover === 'link' || editor?.isActive('link') ? ' active' : ''}`}
                aria-label="Insert or edit link"
                aria-expanded={activePopover === 'link'}
                title="Link (⌘K)"
                onMouseDown={preventFocusLoss}
                onClick={handleOpenLinkPopover}
              >
                <WordIcon name="link" />
              </button>
              {activePopover === 'link' && (
                <div className="word-popover word-link-popover" role="dialog" aria-label="Edit link">
                  <div className="word-popover-title">Link URL</div>
                  <form className="word-link-form" onSubmit={handleApplyLink}>
                    <input
                      ref={linkInputRef}
                      type="text"
                      className="word-link-input"
                      placeholder="https://example.com"
                      aria-label="Link URL"
                      value={linkDraft}
                      onChange={(event) => setLinkDraft(event.target.value)}
                    />
                    <div className="word-link-actions">
                      {editor?.isActive('link') && (
                        <button
                          type="button"
                          className="action-button secondary danger word-notice-btn"
                          onClick={handleRemoveLink}
                        >
                          Remove
                        </button>
                      )}
                      <button
                        type="button"
                        className="action-button secondary word-notice-btn"
                        onClick={() => setActivePopover('none')}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="action-button word-notice-btn">
                        Apply
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>

            <button
              type="button"
              className="word-tool-btn"
              aria-label="Insert image"
              title="Insert image"
              onMouseDown={preventFocusLoss}
              onClick={() => fileInputRef.current?.click()}
            >
              <WordIcon name="image" />
            </button>

            <button
              type="button"
              className={`word-tool-btn${inTable ? ' active' : ''}`}
              aria-label="Insert table"
              title="Insert 3x3 table"
              onMouseDown={preventFocusLoss}
              onClick={() =>
                editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              }
            >
              <WordIcon name="table" />
            </button>
          </div>

          <div className="word-toolbar-group word-toolbar-right">
            <button
              type="button"
              className={`word-tool-btn${findOpen ? ' active' : ''}`}
              aria-label="Find and replace"
              aria-pressed={findOpen}
              title="Find & Replace (⌘F)"
              onMouseDown={preventFocusLoss}
              onClick={() => {
                setFindOpen((open) => !open)
                if (!findOpen) requestAnimationFrame(() => findInputRef.current?.focus())
              }}
            >
              <WorkspaceIcon name="search" size={14} />
            </button>
          </div>
        </div>
      )}

      {inTable && editor && (
        <div className="word-table-bar" role="toolbar" aria-label="Table controls">
          <span className="word-table-bar-label">Table</span>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().addRowBefore().run()}
          >
            + Row above
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().addRowAfter().run()}
          >
            + Row below
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().deleteRow().run()}
          >
            Delete row
          </button>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().addColumnBefore().run()}
          >
            + Col left
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().addColumnAfter().run()}
          >
            + Col right
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().deleteColumn().run()}
          >
            Delete col
          </button>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            disabled={!editor.can().mergeCells()}
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().mergeCells().run()}
          >
            Merge
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            disabled={!editor.can().splitCell()}
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().splitCell().run()}
          >
            Split
          </button>
          <button
            type="button"
            className="word-tool-btn word-tool-btn-text"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().toggleHeaderRow().run()}
          >
            Header row
          </button>

          <span className="word-toolbar-sep" aria-hidden="true" />

          <button
            type="button"
            className="word-tool-btn word-tool-btn-text word-tool-btn-danger"
            onMouseDown={preventFocusLoss}
            onClick={() => editor.chain().focus().deleteTable().run()}
          >
            Delete table
          </button>
        </div>
      )}

      {findOpen && (
        <div className="word-find-bar" role="search" aria-label="Find and replace">
          <div className="word-find-group">
            <input
              ref={findInputRef}
              type="text"
              className="word-find-input"
              placeholder="Find…"
              aria-label="Find in document"
              value={findQuery}
              onChange={(event) => setFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  stepMatch(event.shiftKey ? -1 : 1)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setFindOpen(false)
                  editor?.commands.focus()
                }
              }}
            />
            <span className="word-find-count" aria-live="polite">
              {matches.length > 0 ? `${activeMatchIndex + 1} / ${matches.length}` : '0 / 0'}
            </span>
            <button
              type="button"
              className="word-tool-btn"
              aria-label="Previous match"
              title="Previous match (⇧Enter)"
              disabled={matches.length === 0}
              onClick={() => stepMatch(-1)}
            >
              <WorkspaceIcon name="chevronUp" size={14} />
            </button>
            <button
              type="button"
              className="word-tool-btn"
              aria-label="Next match"
              title="Next match (Enter)"
              disabled={matches.length === 0}
              onClick={() => stepMatch(1)}
            >
              <WorkspaceIcon name="chevronDown" size={14} />
            </button>
          </div>

          {!file.readOnly && (
            <div className="word-find-group">
              <input
                type="text"
                className="word-find-input"
                placeholder="Replace with…"
                aria-label="Replace with"
                value={replaceText}
                onChange={(event) => setReplaceText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleReplaceCurrent()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setFindOpen(false)
                    editor?.commands.focus()
                  }
                }}
              />
              <button
                type="button"
                className="word-tool-btn word-tool-btn-text"
                disabled={matches.length === 0}
                onClick={handleReplaceCurrent}
              >
                Replace
              </button>
              <button
                type="button"
                className="word-tool-btn word-tool-btn-text"
                disabled={matches.length === 0}
                onClick={handleReplaceAll}
              >
                Replace All
              </button>
            </div>
          )}

          <div className="word-toolbar-group word-toolbar-right">
            <button
              type="button"
              className="word-tool-btn"
              aria-label="Close find and replace"
              title="Close (Esc)"
              onClick={() => {
                setFindOpen(false)
                editor?.commands.focus()
              }}
            >
              <WorkspaceIcon name="close" size={14} />
            </button>
          </div>
        </div>
      )}

      {showNoticeStrip && (
        <div className={`word-notice-strip${file.readOnly ? ' readonly' : ''}`} role="status">
          <div className="word-notice-main">
            <WorkspaceIcon
              name={file.readOnly ? 'lock' : 'warning'}
              className="word-notice-icon"
              size={14}
            />
            <div className="word-notice-copy">
              {file.format === 'doc' && (
                <span className="word-notice-title">
                  {file.readOnly
                    ? (file.readOnlyReason ??
                      'Legacy .doc file opened in read-only fallback mode.')
                    : 'Legacy .doc format — edits are saved via conversion. Convert to .docx for best fidelity.'}
                </span>
              )}
              {file.format === 'docx' && file.readOnly && (
                <span className="word-notice-title">
                  {file.readOnlyReason ?? 'This document is opened in read-only mode.'}
                </span>
              )}
              {file.format === 'docx' && !file.readOnly && uniqueWarnings.length > 0 && (
                <span className="word-notice-title">
                  Some advanced Word elements may not round-trip identically on save.
                </span>
              )}
              {uniqueWarnings.length === 1 && (
                <span className="word-notice-inline-warnings">{uniqueWarnings[0]}</span>
              )}
              {uniqueWarnings.length > 1 && (
                <ul className="word-notice-warnings">
                  {uniqueWarnings.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="word-notice-actions">
            {file.format === 'doc' && onConvertToModern && (
              <button
                type="button"
                className="action-button word-notice-btn"
                onClick={onConvertToModern}
              >
                Convert to .docx
              </button>
            )}
            {uniqueWarnings.length > 0 && onSaveAsCopy && (
              <button
                type="button"
                className="action-button secondary word-notice-btn"
                onClick={onSaveAsCopy}
              >
                Save a copy
              </button>
            )}
          </div>
        </div>
      )}

      <div className="word-editor-scroll">
        <div className="word-editor-surface" ref={surfaceRef} data-ask="document">
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  )
}
