import { Annotation, Compartment, EditorState, type Extension, type StateCommand } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { detectIndentUnit } from './indent'
import { createLanguageExtension } from './languages'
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
        '.cm-scroller': { fontFamily: theme.mono, lineHeight: '1.6', cursor: 'text' },
        '.cm-content': { cursor: 'text' },
        '.cm-gutters': { backgroundColor: theme.bg, color: theme.muted, border: 'none', cursor: 'default' },
        '.cm-activeLine': { backgroundColor: theme.activeLine },
        '.cm-activeLineGutter': { backgroundColor: 'transparent', color: theme.fg },
        '.cm-cursor': { borderLeftColor: theme.accent },
        '&.cm-focused': { outline: 'none' }
      },
      { dark: theme.dark }
    )
  ]
}

const insertIndentWithTab: StateCommand = (target) => {
  const { state, dispatch } = target
  if (state.readOnly) return false
  if (state.selection.ranges.some((range) => !range.empty)) {
    return indentMore(target)
  }
  dispatch(
    state.update(state.replaceSelection(state.facet(indentUnit)), {
      scrollIntoView: true,
      userEvent: 'input'
    })
  )
  return true
}

export interface CodeEditorOptions {
  parent: HTMLElement
  filePath: string
  language: string
  initialDoc: string
  readOnly?: boolean
  textScale?: number
  wordWrap?: boolean
  theme?: ThemeState
  onChange: (value: string) => void
  onSave: () => void
  onOffer: (offer: FloatingAskOffer | null) => void
}

export interface CodeEditorHandle {
  readonly view: EditorView
  getDoc: () => string
  setDocExternal: (value: string) => void
  setTheme: (theme?: ThemeState) => void
  setTextScale: (scale: number) => void
  setWordWrap: (enabled: boolean) => void
  focus: () => void
  focusAtStart: () => void
  destroy: () => void
}

/**
 * CodeMirror 6 text/code editor controller reused from piframe's original CodeEditor.tsx.
 */
export function createCodeEditor(options: CodeEditorOptions): CodeEditorHandle {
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
        options.onOffer(null)
        return
      }
      const text = editor.state.sliceDoc(range.from, range.to).trim()
      if (!text) {
        options.onOffer(null)
        return
      }
      const start = editor.coordsAtPos(range.from)
      const end = editor.coordsAtPos(range.to)
      if (!start || !end) return

      options.onOffer({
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

  const langExt = createLanguageExtension(options.language)
  const detectedIndent = detectIndentUnit(options.initialDoc) ?? '    '
  const readOnly = Boolean(options.readOnly)

  const state = EditorState.create({
    doc: options.initialDoc,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      EditorView.contentAttributes.of({
        'aria-label': options.filePath,
        spellcheck: 'false'
      }),
      ...(langExt ? [langExt] : []),
      indentUnit.of(detectedIndent),
      EditorState.tabSize.of(4),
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
            options.onSave()
            return true
          }
        },
        {
          key: 'Tab',
          run: insertIndentWithTab,
          shift: indentLess
        },
        ...defaultKeymap,
        ...historyKeymap
      ]),
      EditorView.updateListener.of((update) => {
        if (
          update.docChanged &&
          !update.transactions.some((tr) => tr.annotation(externalDocument))
        ) {
          options.onChange(update.state.doc.toString())
        }
        if (update.selectionSet && update.view.hasFocus) {
          reportSelection(update.view)
        }
      })
    ]
  })

  view = new EditorView({ state, parent: options.parent })

  return {
    get view() {
      return view!
    },
    getDoc: () => view?.state.doc.toString() ?? '',
    setDocExternal: (value: string) => {
      if (!view || destroyed) return
      if (value === view.state.doc.toString()) return
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: externalDocument.of(true)
      })
    },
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
    focus: () => {
      view?.focus()
    },
    focusAtStart: () => {
      if (!view || destroyed) return
      view.focus()
      view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      options.onOffer(null)
      view?.destroy()
      view = null
    }
  }
}
