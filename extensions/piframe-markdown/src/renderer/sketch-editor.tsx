import { createRoot, type Root } from 'react-dom/client'
import { EditorState, Prec, StateEffect, StateField, type Range } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'
import { insertBlankLine, isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { SketchData, SketchSettings } from '../shared/types'
import { extractSketchPath, isSketchLine } from '../core/sketch'
import { SketchAssets } from './sketch-assets'
import { SketchCanvas, type SketchHistory } from './SketchCanvas'

const activate = StateEffect.define<number | null>()

const activeSketch = StateField.define<{ at: number; session: object } | null>({
  create: () => null,
  update(active, tr) {
    for (const effect of tr.effects) {
      if (effect.is(activate)) return effect.value === null ? null : { at: effect.value, session: {} }
    }
    if (!active) return null
    const pos = tr.changes.mapPos(active.at)
    const line = tr.state.doc.lineAt(pos)
    if (
      !isSketchLine(line.text) ||
      (tr.selection && tr.state.doc.lineAt(tr.selection.main.head).from !== line.from)
    ) {
      return null
    }
    return line.from === active.at ? active : { ...active, at: line.from }
  }
})

const mounts = new WeakMap<HTMLElement, Root>()

function placeSketchCursor(view: EditorView, at: number): void {
  view.dispatch({ selection: { anchor: at }, effects: activate.of(null) })
  view.focus()
}

class SketchWidget extends WidgetType {
  constructor(
    readonly assets: SketchAssets,
    readonly asset: string,
    readonly session: object | undefined,
    readonly history: SketchHistory,
    readonly save: () => void
  ) {
    super()
  }

  eq(other: SketchWidget): boolean {
    return (
      this.asset === other.asset &&
      this.session === other.session &&
      this.assets === other.assets &&
      this.history === other.history
    )
  }

  render(host: HTMLElement, view: EditorView): void {
    const line = () => view.state.doc.lineAt(view.posAtDOM(host))
    const activeLine = () => {
      const active = view.state.field(activeSketch)
      return active && active.session === this.session ? view.state.doc.lineAt(active.at) : undefined
    }
    const currentAsset = () => extractSketchPath(activeLine()?.text ?? '') ?? undefined
    const replace = (expected: string, next: string): boolean => {
      const here = activeLine()
      if (!here || extractSketchPath(here.text) !== expected) return false
      const from = here.from + here.text.lastIndexOf(expected)
      view.dispatch({
        changes: { from, to: from + expected.length, insert: next },
        annotations: isolateHistory.of('full')
      })
      return true
    }

    mounts.get(host)!.render(
      <SketchCanvas
        history={this.history}
        active={!!this.session}
        asset={this.asset}
        assets={this.assets}
        currentAsset={currentAsset}
        getDoc={() => view.state.doc.toString()}
        replace={replace}
        open={() => {
          const at = line().from
          view.dispatch({ selection: { anchor: at }, effects: activate.of(at) })
        }}
        exit={() => {
          const here = line()
          const last = here.number === view.state.doc.lines
          view.dispatch({
            changes: last ? { from: here.to, insert: '\n' } : undefined,
            selection: { anchor: here.to + 1 },
            effects: activate.of(null),
            scrollIntoView: true
          })
          view.focus()
        }}
        measure={() => view.requestMeasure()}
        save={this.save}
      />
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('span')
    host.className = 'writing-sketch'
    host.contentEditable = 'false'
    host.addEventListener('click', (event) => {
      if (event.target === host) {
        const at = view.state.doc.lineAt(view.posAtDOM(host)).from
        placeSketchCursor(view, at)
      }
    })
    mounts.set(host, createRoot(host))
    this.render(host, view)
    return host
  }

  updateDOM(host: HTMLElement, view: EditorView, old: SketchWidget): boolean {
    if (!this.session || this.session !== old.session || this.assets !== old.assets) return false
    this.render(host, view)
    return true
  }

  destroy(host: HTMLElement): void {
    const root = mounts.get(host)
    mounts.delete(host)
    if (root) queueMicrotask(() => root.unmount())
  }
}

/** CodeMirror 6 extensions rendering inline vector sketches and managing caret/delete/enter interactions. */
export function sketchExtensions(assets: SketchAssets, save: () => void) {
  function build(state: EditorState, previous = Decoration.none): DecorationSet {
    const ranges: Range<Decoration>[] = []
    syntaxTree(state).iterate({
      enter(node) {
        if (node.name !== 'Image') return
        const line = state.doc.lineAt(node.from)
        if (line.from !== node.from || line.to !== node.to) return
        const asset = extractSketchPath(line.text)
        if (!asset) return
        const active = state.field(activeSketch)
        const session = line.from === active?.at ? active.session : undefined
        let history: SketchHistory = { undo: [], redo: [] }
        previous.between(line.from, line.from, (from, _to, decoration) => {
          const old = decoration.spec.widget as SketchWidget
          if (from === line.from && (old.asset === asset || (session && session === old.session))) {
            history = old.history
          }
        })
        const widget = new SketchWidget(assets, asset, session, history, save)
        ranges.push(Decoration.replace({ widget }).range(line.from, line.to))
        return false
      }
    })
    return Decoration.set(ranges)
  }

  const decorations = StateField.define<DecorationSet>({
    create: build,
    update: (value, tr) =>
      tr.docChanged ||
      tr.startState.field(activeSketch) !== tr.state.field(activeSketch) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? build(tr.state, value.map(tr.changes))
        : value,
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field))
    ]
  })

  const cursorLine = Decoration.line({ class: 'writing-sketch-cursor' })

  function cursorDecoration(state: EditorState): DecorationSet {
    const { main, ranges } = state.selection
    if (!main.empty || ranges.length !== 1 || state.field(activeSketch)) return Decoration.none
    const line = state.doc.lineAt(main.head)
    const widget = state.field(decorations).iter(line.from)
    return widget.value && widget.from === line.from && widget.to === line.to
      ? Decoration.set([cursorLine.range(line.from)])
      : Decoration.none
  }

  const sketchCursor = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      shiftDown = false
      constructor(view: EditorView) {
        this.decorations = cursorDecoration(view.state)
      }
      update(update: ViewUpdate) {
        if (
          update.selectionSet ||
          update.docChanged ||
          update.startState.field(decorations) !== update.state.field(decorations)
        ) {
          this.decorations = cursorDecoration(update.state)
          this.shiftDown = false
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventObservers: {
        keydown(event) {
          if (event.repeat && event.key === 'Shift') return
          this.shiftDown =
            event.key === 'Shift' &&
            !this.shiftDown &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.isComposing &&
            !!this.decorations.size
        },
        pointerdown() {
          this.shiftDown = false
        },
        blur() {
          this.shiftDown = false
        }
      },
      eventHandlers: {
        keyup(event, view) {
          const remove = this.shiftDown && event.key === 'Shift' && view.hasFocus
          this.shiftDown = false
          if (!remove) return false
          const line = view.state.doc.lineAt(view.state.selection.main.head)
          view.dispatch({
            changes: { from: line.from, to: line.to },
            selection: { anchor: line.from },
            userEvent: 'delete',
            annotations: isolateHistory.of('full')
          })
          return true
        }
      }
    }
  )

  const sketchEnter = Prec.highest(
    keymap.of([
      {
        key: 'Enter',
        run: (view) => !!view.plugin(sketchCursor)?.decorations.size && insertBlankLine(view)
      }
    ])
  )

  return [
    activeSketch,
    decorations,
    sketchCursor,
    sketchEnter,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || event.shiftKey || !(event.target instanceof Element)) return false
        const line = event.target.closest('.cm-line')
        if (!line?.querySelector('.writing-sketch') || event.target.closest('.writing-sketch')) return false
        const at = view.state.doc.lineAt(view.posAtDOM(line)).from
        placeSketchCursor(view, at)
        event.preventDefault()
        return true
      }
    })
  ]
}

/** Insert a fresh blank sketch at or below the current caret line and activate its canvas. */
export function insertSketchAtCursor(
  view: EditorView,
  settings: SketchSettings,
  assets: SketchAssets
): boolean {
  const state = view.state
  const line = state.doc.lineAt(state.selection.main.head)
  for (
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(
      state
    ).resolveInner(line.from, 1);
    node;
    node = node.parent
  ) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false
  }
  const blank = !line.text.trim()
  const at = blank ? line.from : line.to + 1
  const model: SketchData = { version: 1, width: settings.width, height: settings.height, marks: [] }
  const source = `![Sketch](${assets.stage(model)})`
  view.dispatch({
    changes: { from: blank ? line.from : line.to, to: line.to, insert: (blank ? '' : '\n') + source },
    effects: activate.of(at),
    selection: { anchor: at },
    scrollIntoView: true,
    annotations: isolateHistory.of('full')
  })
  return true
}

/** Configurable keyboard shortcut to insert a sketch (default Mod-e). */
export function sketchKeymap(settings: SketchSettings, assets: SketchAssets) {
  return keymap.of([
    {
      key: settings.shortcut,
      run(view) {
        return insertSketchAtCursor(view, settings, assets)
      }
    }
  ])
}

/** Dismiss an active sketch canvas when clicking or focusing outside it. */
export function dismissSketch(view: EditorView, target: EventTarget | null): void {
  if (
    view.state.field(activeSketch) !== null &&
    !(target instanceof Element && target.closest('.writing-sketch'))
  ) {
    view.dispatch({ effects: activate.of(null) })
  }
}
