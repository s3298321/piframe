/**
 * CodeMirror 6 Python editor aligned with piframe-notebook's CellCodeEditor.
 * Syncs with piframe Bond (dark) / Panda (light) theme tokens and live textScale
 * via Compartment without destroying editor state or cursor.
 */
import { useEffect, useRef, useState, type JSX } from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { python } from '@codemirror/lang-python'
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers, placeholder } from '@codemirror/view'
import { tags } from '@lezer/highlight'

const externalDocument = Annotation.define<boolean>()
const EDITOR_FONT_PX = 13
const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, "Courier New", monospace'
const THEME_APPLIED_EVENT = 'piframe:theme-applied'

interface CellEditorThemePalette {
  dark: boolean
  fg: string
  bg: string
  muted: string
  accent: string
  activeLine: string
  mono: string
}

function readCellEditorTheme(appearance: 'dark' | 'light'): CellEditorThemePalette {
  const dark = appearance !== 'light'
  if (typeof document === 'undefined') {
    return {
      dark,
      fg: dark ? '#dedee3' : '#252529',
      bg: dark ? '#1d1d21' : '#f6f4f0',
      muted: dark ? '#a5a5af' : '#686873',
      accent: dark ? '#e4e4e8' : '#35353c',
      activeLine: dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(53, 53, 60, 0.04)',
      mono: MONO_STACK
    }
  }
  const style = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback
  return {
    dark,
    fg: token('--fg', dark ? '#dedee3' : '#252529'),
    bg: token('--code-bg', dark ? '#1d1d21' : '#f6f4f0'),
    muted: token('--muted', dark ? '#a5a5af' : '#686873'),
    accent: token('--accent', dark ? '#e4e4e8' : '#35353c'),
    activeLine: token(
      '--editor-active-line',
      dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(53, 53, 60, 0.04)'
    ),
    mono: token('--font-mono', MONO_STACK)
  }
}

function highlightColors(dark: boolean) {
  return dark
    ? {
        keyword: '#ff7b72',
        string: '#a5d6ff',
        comment: '#8b949e',
        fn: '#d2a8ff',
        number: '#79c0ff',
        type: '#ffa657',
        variable: '#e6edf3'
      }
    : {
        keyword: '#cf222e',
        string: '#0a3069',
        comment: '#6e7781',
        fn: '#8250df',
        number: '#0550ae',
        type: '#953800',
        variable: '#24292f'
      }
}

function buildCellThemeExtensions(
  theme: CellEditorThemePalette,
  textScale: number,
  minHeight?: string
): Extension {
  const palette = highlightColors(theme.dark)
  const highlight = HighlightStyle.define([
    { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: palette.keyword },
    { tag: [tags.string, tags.special(tags.string)], color: palette.string },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment],
      color: palette.comment,
      fontStyle: 'italic'
    },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: palette.fn },
    { tag: [tags.number, tags.bool, tags.null], color: palette.number },
    {
      tag: [tags.className, tags.typeName, tags.definition(tags.className)],
      color: palette.type
    },
    { tag: tags.labelName, color: palette.type },
    { tag: [tags.variableName, tags.propertyName], color: palette.variable },
    { tag: tags.operator, color: palette.keyword },
    { tag: tags.self, color: palette.keyword },
    { tag: tags.heading, color: palette.fn, fontWeight: '600' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.link, color: palette.string, textDecoration: 'underline' }
  ])

  const fullHeight = minHeight === '100%'

  return [
    syntaxHighlighting(highlight),
    EditorView.theme(
      {
        '&': {
          height: fullHeight ? '100%' : 'auto',
          minHeight: minHeight ?? '44px',
          fontSize: `${EDITOR_FONT_PX * textScale}px`,
          backgroundColor: theme.bg,
          color: theme.fg
        },
        '.cm-scroller': {
          fontFamily: theme.mono,
          lineHeight: '1.55',
          overflow: 'auto',
          cursor: 'text',
          ...(fullHeight ? {} : { maxHeight: '560px' })
        },
        '.cm-content': {
          padding: '8px 10px',
          cursor: 'text'
        },
        '.cm-gutters': {
          backgroundColor: theme.bg,
          color: theme.muted,
          border: 'none',
          paddingLeft: '4px',
          cursor: 'default'
        },
        '.cm-activeLine': { backgroundColor: theme.activeLine },
        '.cm-activeLineGutter': { backgroundColor: 'transparent', color: theme.fg },
        '.cm-cursor': { borderLeftColor: theme.accent },
        '.cm-placeholder': { color: theme.muted, opacity: '0.7' },
        '&.cm-focused': { outline: 'none' }
      },
      { dark: theme.dark }
    )
  ]
}

export interface CodeTextSelection {
  text: string
  lineStart: number
  lineEnd: number
  x: number
  y: number
  collapse: () => void
}

export interface PythonCodeEditorProps {
  value: string
  revision?: number
  appearance: 'dark' | 'light'
  textScale?: number
  indent?: string
  showLineNumbers?: boolean
  readOnly?: boolean
  minHeight?: string
  placeholderText?: string
  ariaLabel?: string
  onChange: (value: string) => void
  onRun?: () => void
  onRunAdvance?: () => void
  onSave?: () => void
  onFocus?: () => void
  onTextSelection?: (selection: CodeTextSelection | null) => void
}

export function PythonCodeEditor({
  value,
  revision = 0,
  appearance,
  textScale = 1,
  indent = '    ',
  showLineNumbers = true,
  readOnly = false,
  minHeight,
  placeholderText,
  ariaLabel,
  onChange,
  onRun,
  onRunAdvance,
  onSave,
  onFocus,
  onTextSelection
}: PythonCodeEditorProps): JSX.Element {
  const [palette, setPalette] = useState<CellEditorThemePalette>(() =>
    readCellEditorTheme(appearance)
  )
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeCompRef = useRef(new Compartment())
  const indentCompRef = useRef(new Compartment())
  const readOnlyCompRef = useRef(new Compartment())
  const ariaCompRef = useRef(new Compartment())
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  const scaleRef = useRef(textScale)
  scaleRef.current = textScale
  const minHeightRef = useRef(minHeight)
  minHeightRef.current = minHeight
  const ariaLabelRef = useRef(ariaLabel)
  ariaLabelRef.current = ariaLabel
  const callbacksRef = useRef({ onChange, onRun, onRunAdvance, onSave, onFocus, onTextSelection })
  callbacksRef.current = { onChange, onRun, onRunAdvance, onSave, onFocus, onTextSelection }

  useEffect(() => {
    setPalette(readCellEditorTheme(appearance))
  }, [appearance])

  useEffect(() => {
    const onThemeApplied = (): void => setPalette(readCellEditorTheme(appearance))
    window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)
    return () => window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
  }, [appearance])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let offering = false
    let rafId: number | null = null
    const report = (selection: CodeTextSelection | null): void => {
      offering = selection !== null
      callbacksRef.current.onTextSelection?.(selection)
    }
    const reportSelection = (editor: EditorView): void => {
      const run = (): void => {
        rafId = null
        if (viewRef.current !== editor) return
        const range = editor.state.selection.main
        if (range.empty) {
          report(null)
          return
        }
        const raw = editor.state.sliceDoc(range.from, range.to)
        const text = raw.trim()
        if (!text) {
          report(null)
          return
        }
        const leadWs = raw.length - raw.trimStart().length
        const trailWs = raw.length - raw.trimEnd().length
        const trimmedFrom = range.from + leadWs
        const trimmedTo = Math.max(trimmedFrom, range.to - trailWs)
        const start = editor.coordsAtPos(trimmedFrom)
        const end = editor.coordsAtPos(trimmedTo)
        let x: number
        let y: number
        if (start && end) {
          x = (start.left + end.right) / 2
          y = Math.max(60, Math.min(start.top, end.top))
        } else {
          const fallback = start ?? end ?? editor.coordsAtPos(range.head)
          if (fallback) {
            x = (fallback.left + fallback.right) / 2
            y = Math.max(60, fallback.top)
          } else {
            const domSel = typeof window !== 'undefined' ? window.getSelection() : null
            const box =
              domSel && domSel.rangeCount > 0
                ? domSel.getRangeAt(0).getBoundingClientRect()
                : editor.dom.getBoundingClientRect()
            if (!box.width && !box.height) return
            x = box.left + box.width / 2
            y = Math.max(60, box.top)
          }
        }
        report({
          text,
          lineStart: editor.state.doc.lineAt(trimmedFrom).number,
          lineEnd: editor.state.doc.lineAt(trimmedTo).number,
          x,
          y,
          collapse: () => {
            if (viewRef.current !== editor) return
            editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
          }
        })
      }
      if (typeof requestAnimationFrame === 'function') {
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId)
        }
        rafId = requestAnimationFrame(run)
      } else {
        run()
      }
    }

    const customKeys = keymap.of([
      {
        key: 'Shift-Enter',
        preventDefault: true,
        run: () => {
          if (callbacksRef.current.onRunAdvance) {
            callbacksRef.current.onRunAdvance()
            return true
          }
          if (callbacksRef.current.onRun) {
            callbacksRef.current.onRun()
            return true
          }
          return false
        }
      },
      {
        key: 'Mod-Enter',
        preventDefault: true,
        run: () => {
          if (callbacksRef.current.onRun) {
            callbacksRef.current.onRun()
            return true
          }
          return false
        }
      },
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          callbacksRef.current.onSave?.()
          return true
        }
      }
    ])

    const state = EditorState.create({
      doc: value,
      extensions: [
        ...(showLineNumbers ? [lineNumbers()] : []),
        highlightActiveLine(),
        history(),
        readOnlyCompRef.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly)
        ]),
        ariaCompRef.current.of(
          EditorView.contentAttributes.of({
            'aria-label': ariaLabelRef.current ?? 'python cell editor'
          })
        ),
        python(),
        ...(placeholderText ? [placeholder(placeholderText)] : []),
        indentCompRef.current.of(indentUnit.of(indent)),
        EditorState.tabSize.of(4),
        indentOnInput(),
        themeCompRef.current.of(
          buildCellThemeExtensions(paletteRef.current, scaleRef.current, minHeightRef.current)
        ),
        EditorView.domEventHandlers({
          focus: () => {
            callbacksRef.current.onFocus?.()
            return false
          },
          mouseup: (_event, editor) => {
            reportSelection(editor)
            return false
          }
        }),
        customKeys,
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.some((tr) => tr.annotation(externalDocument))
          ) {
            callbacksRef.current.onChange(update.state.doc.toString())
          }
          if (update.selectionSet && update.view.hasFocus) {
            reportSelection(update.view)
          }
        })
      ]
    })

    const view = new EditorView({ state, parent: host })
    viewRef.current = view

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      if (offering) callbacksRef.current.onTextSelection?.(null)
      view.destroy()
      viewRef.current = null
    }
    // Mount once per editor identity (or explicit revision / placeholder / line-number toggle).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, showLineNumbers, placeholderText])

  // Sync external value updates without remounting.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: externalDocument.of(true)
      })
    }
  }, [value])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: ariaCompRef.current.reconfigure(
        EditorView.contentAttributes.of({
          'aria-label': ariaLabel ?? 'python cell editor'
        })
      )
    })
  }, [ariaLabel])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompRef.current.reconfigure(
        buildCellThemeExtensions(palette, textScale, minHeight)
      )
    })
  }, [palette, textScale, minHeight])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: indentCompRef.current.reconfigure(indentUnit.of(indent))
    })
  }, [indent])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyCompRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly)
      ])
    })
  }, [readOnly])

  return (
    <div
      ref={hostRef}
      className="nb-cell-editor oc-cm-host"
      style={minHeight ? { minHeight } : undefined}
    />
  )
}
