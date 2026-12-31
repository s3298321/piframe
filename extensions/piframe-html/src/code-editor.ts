import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { html } from '@codemirror/lang-html'
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { detectIndentUnit } from './indent'
import type { FloatingAskOffer, ThemeState } from './types'

const externalDocument = Annotation.define<boolean>()
const EDITOR_FONT_PX = 14
const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, "Courier New", monospace'

export interface EditorThemePalette {
  dark: boolean
  fg: string
  bg: string
  muted: string
  accent: string
  activeLine: string
  mono: string
}

export function readEditorTheme(themeOverride?: ThemeState): EditorThemePalette {
  if (typeof document === 'undefined') {
    const dark = themeOverride ? themeOverride.effectiveAppearance !== 'light' : true
    return {
      dark,
      fg: dark ? '#dedee3' : '#252529',
      bg: dark ? '#131313' : '#f6f4f0',
      muted: dark ? '#a5a5af' : '#686873',
      accent: dark ? '#e4e4e8' : '#35353c',
      activeLine: dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(53, 53, 60, 0.04)',
      mono: MONO_STACK
    }
  }

  const style = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback
  const dark = themeOverride
    ? themeOverride.effectiveAppearance !== 'light'
    : document.documentElement.dataset.appearance !== 'light'

  return {
    dark,
    fg: token('--fg', dark ? '#dedee3' : '#252529'),
    bg: token('--text-editor-bg', dark ? '#131313' : '#f6f4f0'),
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
        tag: '#7ee787',
        attribute: '#79c0ff',
        string: '#a5d6ff',
        comment: '#8b949e',
        punctuation: '#8b949e',
        keyword: '#ff7b72',
        number: '#79c0ff',
        type: '#ffa657',
        variable: '#e6edf3'
      }
    : {
        tag: '#116329',
        attribute: '#0550ae',
        string: '#0a3069',
        comment: '#6e7781',
        punctuation: '#57606a',
        keyword: '#cf222e',
        number: '#0550ae',
        type: '#953800',
        variable: '#24292f'
      }
}

function buildThemeExtensions(theme: EditorThemePalette, textScale: number): Extension {
  const palette = highlightColors(theme.dark)
  const highlight = HighlightStyle.define([
    { tag: [tags.tagName, tags.standard(tags.tagName)], color: palette.tag },
    { tag: [tags.attributeName, tags.propertyName], color: palette.attribute },
    { tag: [tags.attributeValue, tags.string, tags.special(tags.string)], color: palette.string },
    { tag: [tags.angleBracket, tags.punctuation], color: palette.punctuation },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment],
      color: palette.comment,
      fontStyle: 'italic'
    },
    { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], color: palette.keyword },
    { tag: [tags.number, tags.bool, tags.null], color: palette.number },
    { tag: [tags.className, tags.typeName, tags.labelName], color: palette.type },
    { tag: tags.variableName, color: palette.variable }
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
        '.cm-scroller': { fontFamily: theme.mono, lineHeight: '1.6', cursor: 'text' },
        '.cm-content': { cursor: 'text' },
        '.cm-gutters': {
          backgroundColor: theme.bg,
          color: theme.muted,
          border: 'none',
          cursor: 'default'
        },
        '.cm-activeLine': { backgroundColor: theme.activeLine },
        '.cm-activeLineGutter': { backgroundColor: 'transparent', color: theme.fg },
        '.cm-cursor': { borderLeftColor: theme.accent },
        '&.cm-focused': { outline: 'none' }
      },
      { dark: theme.dark }
    )
  ]
}

export interface HtmlCodeEditorOptions {
  parent: HTMLElement
  filePath: string
  initialDoc: string
  textScale?: number
  wordWrap?: boolean
  theme?: ThemeState
  onChange?: (value: string) => void
  onSave?: () => void
  onOffer?: (offer: FloatingAskOffer | null) => void
}

export interface HtmlCodeEditorHandle {
  readonly view: EditorView
  getDoc: () => string
  setContent: (value: string) => void
  setDocExternal: (value: string) => void
  setTheme: (theme?: ThemeState) => void
  setTextScale: (scale: number) => void
  setWordWrap: (enabled: boolean) => void
  requestMeasure: () => void
  focus: () => void
  destroy: () => void
}

/**
 * CodeMirror 6 HTML code editor controller (highlighting HTML, embedded CSS, and JS).
 */
export function createHtmlCodeEditor(options: HtmlCodeEditorOptions): HtmlCodeEditorHandle {
  const appearanceCompartment = new Compartment()
  const wrapCompartment = new Compartment()

  let currentTheme = readEditorTheme(options.theme)
  let currentScale = options.textScale ?? 1
  let destroyed = false
  let view: EditorView | null = null

  const reportSelection = (editor: EditorView): void => {
    const run = (): void => {
      if (destroyed || view !== editor) return
      const range = editor.state.selection.main
      if (range.empty) {
        options.onOffer?.(null)
        return
      }
      const text = editor.state.sliceDoc(range.from, range.to).trim()
      if (!text) {
        options.onOffer?.(null)
        return
      }
      const start = editor.coordsAtPos(range.from)
      const end = editor.coordsAtPos(range.to)
      if (!start || !end) return

      options.onOffer?.({
        quote: {
          text,
          source: 'code',
          filePath: options.filePath,
          lineStart: editor.state.doc.lineAt(range.from).number,
          lineEnd: editor.state.doc.lineAt(range.to).number
        },
        x: (start.left + end.right) / 2,
        y: Math.max(60, start.top),
        onAttach: () => {
          editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
        }
      })
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run)
    } else {
      run()
    }
  }

  const detectedIndent = detectIndentUnit(options.initialDoc)

  const state = EditorState.create({
    doc: options.initialDoc,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      EditorView.contentAttributes.of({ 'aria-label': options.filePath }),
      html(),
      indentUnit.of(detectedIndent),
      EditorState.tabSize.of(2),
      indentOnInput(),
      appearanceCompartment.of(buildThemeExtensions(currentTheme, currentScale)),
      wrapCompartment.of(options.wordWrap ? EditorView.lineWrapping : []),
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
            options.onSave?.()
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
          options.onChange?.(update.state.doc.toString())
        }
        if (update.selectionSet && update.view.hasFocus) {
          reportSelection(update.view)
        }
      })
    ]
  })

  view = new EditorView({ state, parent: options.parent })

  const applyExternalDoc = (value: string): void => {
    if (!view || destroyed) return
    if (value === view.state.doc.toString()) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: externalDocument.of(true)
    })
  }

  return {
    get view() {
      return view!
    },
    getDoc: () => view?.state.doc.toString() ?? '',
    setContent: applyExternalDoc,
    setDocExternal: applyExternalDoc,
    setTheme: (theme?: ThemeState) => {
      if (!view || destroyed) return
      currentTheme = readEditorTheme(theme)
      view.dispatch({
        effects: appearanceCompartment.reconfigure(buildThemeExtensions(currentTheme, currentScale))
      })
    },
    setTextScale: (scale: number) => {
      if (!view || destroyed) return
      currentScale = scale
      view.dispatch({
        effects: appearanceCompartment.reconfigure(buildThemeExtensions(currentTheme, currentScale))
      })
    },
    setWordWrap: (enabled: boolean) => {
      if (!view || destroyed) return
      view.dispatch({
        effects: wrapCompartment.reconfigure(enabled ? EditorView.lineWrapping : [])
      })
    },
    requestMeasure: () => {
      view?.requestMeasure()
    },
    focus: () => {
      view?.focus()
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      options.onOffer?.(null)
      view?.destroy()
      view = null
    }
  }
}
