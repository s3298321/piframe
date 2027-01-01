import { OPENCOURSE_PIFRAME_REL_ROOT } from '../shared/types'

const MAX_QUOTE_CHARS = 4_000

export const VIZ_SOURCE = 'opencourse-viz'
export const APP_SOURCE = 'opencourse-app'
export const QUOTE_HIGHLIGHT = 'oc-ask-quote'
export const VIZ_BRIDGE_URL = `piframe-asset://project/${OPENCOURSE_PIFRAME_REL_ROOT}/viz-bridge.js`

export interface VizRect {
  left: number
  top: number
  width: number
  height: number
}

export interface VizSelection {
  text: string
  rect: VizRect | null
}

export type AppToViz = { source: typeof APP_SOURCE; type: 'mark' | 'unmark' }

export const VIZ_BRIDGE_SCRIPT = `(function () {
  var VIZ = ${JSON.stringify(VIZ_SOURCE)}, APP = ${JSON.stringify(APP_SOURCE)}, MARK = ${JSON.stringify(QUOTE_HIGHLIGHT)};
  if (window.parent === window) return;
  var saved = null, reported = false;
  function post(text, rect) {
    reported = Boolean(text);
    window.parent.postMessage({ source: VIZ, type: 'selection', text: text, rect: rect }, '*');
  }
  function report() {
    var sel = window.getSelection();
    var text = sel ? String(sel).trim() : '';
    if (!sel || !text || sel.rangeCount === 0) { saved = null; if (reported) post('', null); return; }
    var range = sel.getRangeAt(0), box = range.getBoundingClientRect();
    if (!box.width && !box.height) { saved = null; if (reported) post('', null); return; }
    saved = range.cloneRange();
    post(text, { left: box.left, top: box.top, width: box.width, height: box.height });
  }
  document.addEventListener('mouseup', report, true);
  document.addEventListener('keyup', function (e) { if (e.shiftKey) report(); }, true);
  document.addEventListener('selectionchange', function () {
    var sel = window.getSelection();
    if (reported && (!sel || sel.isCollapsed)) post('', null);
  });
  window.addEventListener('message', function (e) {
    var data = e.data;
    if (e.source !== window.parent || !data || data.source !== APP) return;
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    if (data.type === 'mark' && saved) CSS.highlights.set(MARK, new Highlight(saved));
    if (data.type === 'unmark') CSS.highlights.delete(MARK);
  });
})();`

const STYLE = `::highlight(${QUOTE_HIGHLIGHT}) { background: rgba(160, 160, 168, 0.32); }`
export const VIZ_BRIDGE_TAG = `<style data-opencourse-bridge>${STYLE}</style><script data-opencourse-bridge src="${VIZ_BRIDGE_URL}"></script>`

const LEGACY_VIZ_BRIDGE_SRC_RE =
  /(<script\b(?=(?:[^>]*\bdata-opencourse-bridge\b))[^>]*\bsrc\s*=\s*["'])piframe-asset:\/\/vault\//gi

export function injectVizBridge(html: string): string {
  if (html.includes('data-opencourse-bridge')) {
    return html.replace(LEGACY_VIZ_BRIDGE_SRC_RE, '$1piframe-asset://project/')
  }
  const at = html.toLowerCase().lastIndexOf('</body')
  return at === -1 ? html + VIZ_BRIDGE_TAG : html.slice(0, at) + VIZ_BRIDGE_TAG + html.slice(at)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function parseVizMessage(data: unknown): VizSelection | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message['source'] !== VIZ_SOURCE || message['type'] !== 'selection') return null
  if (typeof message['text'] !== 'string') return null
  const text = message['text'].trim().slice(0, MAX_QUOTE_CHARS)
  if (!text) return { text: '', rect: null }

  const rect = message['rect'] as Record<string, unknown> | null | undefined
  if (!rect || typeof rect !== 'object') return null
  const { left, top, width, height } = rect
  if (!finite(left) || !finite(top) || !finite(width) || !finite(height)) return null
  return { text, rect: { left, top, width, height } }
}
