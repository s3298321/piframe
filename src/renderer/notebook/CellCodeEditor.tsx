import { useEffect, useRef, useState, type JSX } from 'react'
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { python } from '@codemirror/lang-python'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { detectIndentUnit } from '../../core/indent'
import { onThemeApplied } from '../../core/theme'

const externalDocument = Annotation.define<boolean>()
const EDITOR_FONT_PX = 13
const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, "Courier New", monospace'

interface CellEditorThemePalette {
  dark: boolean
  fg: string
  bg: string
  muted: string
  accent: string
  activeLine: string
  mono: string
}

function readCellEditorTheme(): CellEditorThemePalette {
  if (typeof document === 'undefined') {
    return {
      dark: true,
      fg: '#dedee3',
      bg: '#1d1d21',
      muted: '#a5a5af',
      accent: '#e4e4e8',
      activeLine: 'rgba(255, 255, 255, 0.04)',
      mono: MONO_STACK
    }
  }
  const style = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback
  return {
    dark: document.documentElement.dataset.appearance !== 'light',
    fg: token('--fg', '#dedee3'),
    bg: token('--code-bg', '#1d1d21'),
    muted: token('--muted', '#a5a5af'),
    accent: token('--accent', '#e4e4e8'),
    activeLine: token('--editor-active-line', 'rgba(255, 255, 255, 0.04)'),
    mono: token('--font-mono', MONO_STACK)
  }
}

function highlightColors(dark: boolean): {
  keyword: string
  string: string
  comment: string
  fn: string
  number: string
  type: string
  variable: string
} {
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

function buildCellThemeExtensions(theme: CellEditorThemePalette, textScale: number): Extension {
  const palette = highlightColors(theme.dark)
  const highlight = HighlightStyle.define([
    { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: palette.keyword },
    { tag: [tags.string, tags.special(tags.string)], color: palette.string },
    { tag: [tags.comment, tags.lineComment, tags.blockComment], color: palette.comment, fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: palette.fn },
    { tag: [tags.number, tags.bool, tags.null], color: palette.number },
    { tag: [tags.className, tags.typeName, tags.definition(tags.className)], color: palette.type },
    { tag: tags.labelName, color: palette.type },
    { tag: [tags.variableName, tags.propertyName], color: palette.variable },
    { tag: tags.operator, color: palette.keyword },
    { tag: tags.self, color: palette.keyword },
    { tag: tags.heading, color: palette.fn, fontWeight: '600' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.link, color: palette.string, textDecoration: 'underline' }
  ])

  return [
    syntaxHighlighting(highlight),
    EditorView.theme(
      {
        '&': {
          height: 'auto',
          minHeight: '44px',
          fontSize: `${EDITOR_FONT_PX * textScale}px`,
          backgroundColor: theme.bg,
          color: theme.fg
        },
        '.cm-scroller': {
          fontFamily: theme.mono,
          lineHeight: '1.55',
          overflow: 'auto',
          maxHeight: '560px'
        },
        '.cm-content': {
          padding: '8px 10px'
        },
        '.cm-gutters': {
          backgroundColor: theme.bg,
          color: theme.muted,
          border: 'none',
          paddingLeft: '4px'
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

/** A non-empty text selection inside a cell editor, anchored in viewport coordinates. */
export interface CellTextSelection {
  text: string
  lineStart: number
  lineEnd: number
  x: number
  y: number
  /** Collapses the editor selection to its head (after the quote is attached). */
  collapse: () => void
}

export interface CellCodeEditorProps {
  cellId: string
  language: 'python' | 'markdown' | 'raw'
  value: string
  textScale?: number
  readOnly?: boolean
  autoFocus?: boolean
  placeholderText?: string
  ariaLabel?: string
  onChange: (nextValue: string) => void
  onRun: () => void
  onRunAdvance: () => void
  onSave: () => void
  onEscape?: () => void
  onFocus?: () => void
  onTextSelection?: (selection: CellTextSelection | null) => void
}

/** Auto-height CodeMirror 6 editor for Python, Markdown, and Raw notebook cells with dynamic Bond/Panda theming. */
export function CellCodeEditor({
  cellId,
  language,
  value,
  textScale = 1,
  readOnly = false,
  autoFocus = false,
  placeholderText,
  ariaLabel,
  onChange,
  onRun,
  onRunAdvance,
  onSave,
  onEscape,
  onFocus,
  onTextSelection
}: CellCodeEditorProps): JSX.Element {
  const [theme, setTheme] = useState<CellEditorThemePalette>(readCellEditorTheme)
  const host = useRef<HTMLDivElement | null>(null)
  const view = useRef<EditorView | null>(null)
  const appearance = useRef(new Compartment())
  const ariaCompartment = useRef(new Compartment())
  const initialValueRef = useRef(value)
  const autoFocusRef = useRef(autoFocus)
  autoFocusRef.current = autoFocus
  const ariaLabelRef = useRef(ariaLabel)
  ariaLabelRef.current = ariaLabel
  const themeRef = useRef(theme)
  themeRef.current = theme
  const scaleRef = useRef(textScale)
  scaleRef.current = textScale

  const handlers = useRef({ onChange, onRun, onRunAdvance, onSave, onEscape, onFocus, onTextSelection })
  handlers.current = { onChange, onRun, onRunAdvance, onSave, onEscape, onFocus, onTextSelection }

  useEffect(() => onThemeApplied(() => setTheme(readCellEditorTheme())), [])

  useEffect(() => {
    if (!host.current) return
    // True while this editor's selection is on offer, so unmounting clears only its own offer.
    let offering = false
    const report = (selection: CellTextSelection | null): void => {
      offering = selection !== null
      handlers.current.onTextSelection?.(selection)
    }
    const reportSelection = (editor: EditorView): void => {
      requestAnimationFrame(() => {
        if (view.current !== editor) return
        const range = editor.state.selection.main
        const text = range.empty ? '' : editor.state.sliceDoc(range.from, range.to).trim()
        if (!text) {
          report(null)
          return
        }
        const start = editor.coordsAtPos(range.from)
        const end = editor.coordsAtPos(range.to)
        if (!start || !end) return
        report({
          text,
          lineStart: editor.state.doc.lineAt(range.from).number,
          lineEnd: editor.state.doc.lineAt(range.to).number,
          x: (start.left + end.right) / 2,
          y: Math.max(60, start.top),
          collapse: () => {
            editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
          }
        })
      })
    }

    const initialDoc = initialValueRef.current
    const fallbackIndent = language === 'python' ? '    ' : '  '
    const detectedIndent = detectIndentUnit(initialDoc) ?? fallbackIndent
    const languageExtensions: Extension[] =
      language === 'python'
        ? [python()]
        : language === 'markdown'
          ? [markdown({ base: markdownLanguage })]
          : []

    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        ariaCompartment.current.of(
          EditorView.contentAttributes.of({
            'aria-label': ariaLabelRef.current ?? `${language} cell editor`
          })
        ),
        ...languageExtensions,
        ...(placeholderText ? [placeholder(placeholderText)] : []),
        indentUnit.of(detectedIndent),
        EditorState.tabSize.of(language === 'python' ? 4 : 2),
        indentOnInput(),
        appearance.current.of(buildCellThemeExtensions(themeRef.current, scaleRef.current)),
        EditorView.domEventHandlers({
          focus: () => {
            handlers.current.onFocus?.()
            return false
          },
          mouseup: (_event, editor) => {
            reportSelection(editor)
            return false
          }
        }),
        keymap.of([
          {
            key: 'Shift-Enter',
            preventDefault: true,
            run: () => {
              handlers.current.onRunAdvance()
              return true
            }
          },
          {
            key: 'Mod-Enter',
            preventDefault: true,
            run: () => {
              handlers.current.onRun()
              return true
            }
          },
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              handlers.current.onSave()
              return true
            }
          },
          {
            key: 'Escape',
            run: () => {
              if (!handlers.current.onEscape) return false
              handlers.current.onEscape()
              return true
            }
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap
        ]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.some((tr) => tr.annotation(externalDocument))
          ) {
            handlers.current.onChange(update.state.doc.toString())
          }
          if (update.selectionSet && update.view.hasFocus) {
            reportSelection(update.view)
          }
        })
      ]
    })

    const instance = new EditorView({ state, parent: host.current })
    view.current = instance
    if (autoFocusRef.current) {
      instance.focus()
    }
    return () => {
      if (offering) handlers.current.onTextSelection?.(null)
      view.current = null
      instance.destroy()
    }
    // Recreate editor only when cell identity, language mode, or readOnly changes.
  }, [cellId, language, readOnly, placeholderText])

  useEffect(() => {
    view.current?.dispatch({
      effects: ariaCompartment.current.reconfigure(
        EditorView.contentAttributes.of({
          'aria-label': ariaLabel ?? `${language} cell editor`
        })
      )
    })
  }, [ariaLabel, language])

  useEffect(() => {
    if (autoFocus) {
      view.current?.focus()
    }
  }, [autoFocus])

  useEffect(() => {
    view.current?.dispatch({
      effects: appearance.current.reconfigure(buildCellThemeExtensions(theme, textScale))
    })
  }, [theme, textScale])

  useEffect(() => {
    initialValueRef.current = value
    const editor = view.current
    if (editor && value !== editor.state.doc.toString()) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
        annotations: externalDocument.of(true)
      })
    }
  }, [value])

  return <div className="nb-cell-editor" ref={host} />
}
