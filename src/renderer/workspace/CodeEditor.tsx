import { useEffect, useRef, useState, type JSX } from 'react'
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { python } from '@codemirror/lang-python'
import { cpp } from '@codemirror/lang-cpp'
import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { detectIndentUnit } from '../../core/indent'
import { onThemeApplied } from '../../core/theme'
import type { FloatingAskOffer } from './AskOfferButton'

const MODES: Record<string, () => Extension> = {
  python,
  py: python,
  c: cpp,
  cpp,
  javascript: () => javascript(),
  js: () => javascript(),
  json: () => javascript(),
  typescript: () => javascript({ typescript: true }),
  ts: () => javascript({ typescript: true }),
  jsx: () => javascript({ jsx: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  html: () => html(),
  css: () => css(),
  markdown: () => markdown({ base: markdownLanguage })
}

const externalDocument = Annotation.define<boolean>()
const EDITOR_FONT_PX = 13
const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, "Courier New", monospace'

interface EditorThemePalette {
  dark: boolean
  fg: string
  bg: string
  muted: string
  accent: string
  activeLine: string
  mono: string
}

function readEditorTheme(): EditorThemePalette {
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

function buildThemeExtensions(theme: EditorThemePalette, textScale: number): Extension {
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
    { tag: tags.self, color: palette.keyword }
  ])

  return [
    syntaxHighlighting(highlight),
    EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: `${EDITOR_FONT_PX * textScale}px`,
          backgroundColor: theme.bg,
          color: theme.fg
        },
        '.cm-scroller': { fontFamily: theme.mono, lineHeight: '1.6' },
        '.cm-gutters': { backgroundColor: theme.bg, color: theme.muted, border: 'none' },
        '.cm-activeLine': { backgroundColor: theme.activeLine },
        '.cm-activeLineGutter': { backgroundColor: 'transparent', color: theme.fg },
        '.cm-cursor': { borderLeftColor: theme.accent },
        '&.cm-focused': { outline: 'none' }
      },
      { dark: theme.dark }
    )
  ]
}

export interface CodeEditorProps {
  filePath: string
  language: string
  initialDoc: string
  value?: string
  readOnly?: boolean
  textScale?: number
  isInContext: boolean
  onChange: (value: string) => void
  onSave: () => void
  onOffer: (offer: FloatingAskOffer | null) => void
}

/** CodeMirror 6 text/code editor for non-markdown files, ported from opencourse-notebook. */
export function CodeEditor({
  filePath,
  language,
  initialDoc,
  value,
  readOnly = false,
  textScale = 1,
  isInContext,
  onChange,
  onSave,
  onOffer
}: CodeEditorProps): JSX.Element {
  const [theme, setTheme] = useState<EditorThemePalette>(readEditorTheme)
  const host = useRef<HTMLDivElement | null>(null)
  const view = useRef<EditorView | null>(null)
  const appearance = useRef(new Compartment())
  const handlers = useRef({ onChange, onSave, onOffer, filePath, isInContext })
  handlers.current = { onChange, onSave, onOffer, filePath, isInContext }

  useEffect(() => onThemeApplied(() => setTheme(readEditorTheme())), [])

  useEffect(() => {
    if (!host.current) return
    const reportSelection = (editor: EditorView): void => {
      requestAnimationFrame(() => {
        if (view.current !== editor) return
        const range = editor.state.selection.main
        if (range.empty) {
          handlers.current.onOffer(null)
          return
        }
        const text = editor.state.sliceDoc(range.from, range.to).trim()
        if (!text) {
          handlers.current.onOffer(null)
          return
        }
        const start = editor.coordsAtPos(range.from)
        const end = editor.coordsAtPos(range.to)
        if (!start || !end) return

        handlers.current.onOffer({
          quote: {
            text,
            source: 'code',
            filePath: handlers.current.filePath,
            isPrivateFile: !handlers.current.isInContext,
            lineStart: editor.state.doc.lineAt(range.from).number,
            lineEnd: editor.state.doc.lineAt(range.to).number
          },
          x: (start.left + end.right) / 2,
          y: Math.max(60, start.top),
          onAttach: () => {
            editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
          }
        })
      })
    }

    const modeFactory = MODES[language.toLowerCase()]
    const detectedIndent = detectIndentUnit(initialDoc) ?? '  '

    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-label': filePath }),
        ...(modeFactory ? [modeFactory()] : []),
        indentUnit.of(detectedIndent),
        EditorState.tabSize.of(4),
        indentOnInput(),
        appearance.current.of(buildThemeExtensions(theme, textScale)),
        EditorView.domEventHandlers({
          mouseup: (_event, editor) => {
            reportSelection(editor)
            return false
          }
        }),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              handlers.current.onSave()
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
    return () => {
      handlers.current.onOffer(null)
      view.current = null
      instance.destroy()
    }
    // Recreate editor only when file or language mode changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, language, readOnly])

  useEffect(() => {
    view.current?.dispatch({
      effects: appearance.current.reconfigure(buildThemeExtensions(theme, textScale))
    })
  }, [theme, textScale])

  useEffect(() => {
    const editor = view.current
    if (value !== undefined && editor && value !== editor.state.doc.toString()) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
        annotations: externalDocument.of(true)
      })
    }
  }, [value])

  return (
    <div className="writing-file-editor">
      <div className="editor-host" ref={host} />
    </div>
  )
}
