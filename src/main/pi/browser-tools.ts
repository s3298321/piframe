/**
 * Lightweight browser automation tools powered by Electron's built-in Chromium (`BrowserWindow`).
 *
 * SECURITY: Strictly allows ONLY `http:` and `https:` URLs (blocks `file://`,
 * `piframe-asset://`, `javascript:`, `data:`, etc.) so the agent can never bypass
 * vault Context Isolation via the browser.
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { BrowserWindow as ElectronBrowserWindow } from 'electron'
import { type Static, Type } from 'typebox'

export interface BrowserSnapshotElement {
  tag: string
  role?: string
  text: string
  selector: string
  href?: string
  type?: string
  placeholder?: string
}

export interface BrowserSnapshotResult {
  url: string
  title: string
  text: string
  truncated: boolean
  elements: BrowserSnapshotElement[]
}

export interface BrowserNavigateResult {
  url: string
  title: string
  statusCode?: number
}

export interface BrowserScreenshotResult {
  mimeType: 'image/png'
  base64: string
  width: number
  height: number
}

export interface BrowserBackend {
  navigate(url: string): Promise<BrowserNavigateResult>
  snapshot(maxChars?: number): Promise<BrowserSnapshotResult>
  click(selector: string): Promise<{ clicked: boolean; url: string; title: string }>
  type(selector: string, text: string, submit?: boolean): Promise<{ typed: boolean; url: string }>
  screenshot(): Promise<BrowserScreenshotResult>
  dispose(): void
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])
const DEFAULT_MAX_SNAPSHOT_CHARS = 16_000
const DEFAULT_NAV_TIMEOUT_MS = 25_000

/**
 * Validate and normalize a browser navigation URL.
 * Throws if protocol is anything other than `http:` or `https:`.
 */
export function validateBrowserUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error(`Invalid URL: '${rawUrl}'`)
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Blocked URL protocol '${parsed.protocol}'. Only http:// and https:// URLs are permitted.`
    )
  }
  return parsed
}

export type BrowserWindowConstructor = new (
  options?: Electron.BrowserWindowConstructorOptions
) => ElectronBrowserWindow

/**
 * Electron offscreen BrowserWindow backend. Receives the BrowserWindow constructor
 * from Electron main so this module stays importable in plain Node/Vitest environments.
 */
export class ElectronBrowserBackend implements BrowserBackend {
  private readonly BrowserWindowCtor: BrowserWindowConstructor
  private win: ElectronBrowserWindow | null = null

  constructor(BrowserWindowCtor: BrowserWindowConstructor) {
    this.BrowserWindowCtor = BrowserWindowCtor
  }

  private ensureWindow(): ElectronBrowserWindow {
    if (this.win && !this.win.isDestroyed()) {
      return this.win
    }
    const win = new this.BrowserWindowCtor({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        partition: 'piframe-browser'
      }
    })

    // Enforce http/https even on server redirects or script-initiated navigations
    win.webContents.on('will-navigate', (event, targetUrl) => {
      try {
        validateBrowserUrl(targetUrl)
      } catch {
        event.preventDefault()
      }
    })
    win.webContents.on('will-redirect', (event, targetUrl) => {
      try {
        validateBrowserUrl(targetUrl)
      } catch {
        event.preventDefault()
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    this.win = win
    return win
  }

  async navigate(rawUrl: string): Promise<BrowserNavigateResult> {
    const validated = validateBrowserUrl(rawUrl)
    const win = this.ensureWindow()

    await Promise.race([
      win.loadURL(validated.toString()),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Navigation timed out after ${DEFAULT_NAV_TIMEOUT_MS}ms`)), DEFAULT_NAV_TIMEOUT_MS)
      )
    ])

    // Verify final URL after any redirect
    const finalUrl = win.webContents.getURL()
    validateBrowserUrl(finalUrl)

    return {
      url: finalUrl,
      title: win.webContents.getTitle()
    }
  }

  async snapshot(maxChars = DEFAULT_MAX_SNAPSHOT_CHARS): Promise<BrowserSnapshotResult> {
    const win = this.ensureWindow()
    const currentUrl = win.webContents.getURL()
    if (!currentUrl || currentUrl === 'about:blank') {
      throw new Error('No page loaded. Call browser_navigate first.')
    }
    validateBrowserUrl(currentUrl)

    const limit = Math.max(500, Math.min(64_000, Math.floor(maxChars)))
    const result = (await win.webContents.executeJavaScript(`(() => {
      const limit = ${limit};
      const rawText = (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim();
      const truncated = rawText.length > limit;
      const text = truncated ? rawText.slice(0, limit) : rawText;

      const cssPath = (el) => {
        if (el.id) return '#' + CSS.escape(el.id);
        const name = el.getAttribute('name');
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        const aria = el.getAttribute('aria-label');
        if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && parts.length < 4) {
          let sel = cur.tagName.toLowerCase();
          const parent = cur.parentElement;
          if (parent) {
            const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
            if (siblings.length > 1) sel += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
          parts.unshift(sel);
          cur = parent;
        }
        return parts.join(' > ');
      };

      const interactive = Array.from(
        document.querySelectorAll('a[href], button, input, textarea, select, [role="button"], [role="link"]')
      ).slice(0, 80).map((el) => ({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || undefined,
        text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '').trim().slice(0, 120),
        selector: cssPath(el),
        href: el.getAttribute('href') || undefined,
        type: el.getAttribute('type') || undefined,
        placeholder: el.getAttribute('placeholder') || undefined
      }));

      return {
        url: location.href,
        title: document.title || '',
        text,
        truncated,
        elements: interactive
      };
    })()`)) as BrowserSnapshotResult

    return result
  }

  async click(selector: string): Promise<{ clicked: boolean; url: string; title: string }> {
    const win = this.ensureWindow()
    const currentUrl = win.webContents.getURL()
    validateBrowserUrl(currentUrl)

    const clicked = (await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`)) as boolean

    if (!clicked) {
      throw new Error(`No element matched selector: ${selector}`)
    }

    await new Promise((r) => setTimeout(r, 350))
    return {
      clicked: true,
      url: win.webContents.getURL(),
      title: win.webContents.getTitle()
    }
  }

  async type(selector: string, text: string, submit = false): Promise<{ typed: boolean; url: string }> {
    const win = this.ensureWindow()
    const currentUrl = win.webContents.getURL()
    validateBrowserUrl(currentUrl)

    const typed = (await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      if ('value' in el) {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${JSON.stringify(text)});
        else el.value = ${JSON.stringify(text)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = ${JSON.stringify(text)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (${JSON.stringify(submit)}) {
        const form = el.closest('form');
        if (form) form.requestSubmit();
        else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
      return true;
    })()`)) as boolean

    if (!typed) {
      throw new Error(`No element matched selector: ${selector}`)
    }

    if (submit) {
      await new Promise((r) => setTimeout(r, 400))
    }

    return {
      typed: true,
      url: win.webContents.getURL()
    }
  }

  async screenshot(): Promise<BrowserScreenshotResult> {
    const win = this.ensureWindow()
    const currentUrl = win.webContents.getURL()
    validateBrowserUrl(currentUrl)

    const image = await win.webContents.capturePage()
    const size = image.getSize()
    return {
      mimeType: 'image/png',
      base64: image.toPNG().toString('base64'),
      width: size.width,
      height: size.height
    }
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy()
    }
    this.win = null
  }
}

class UnavailableBrowserBackend implements BrowserBackend {
  private fail(): never {
    throw new Error('Browser automation backend is only available inside the Electron main process.')
  }
  async navigate(url: string): Promise<BrowserNavigateResult> {
    validateBrowserUrl(url)
    this.fail()
  }
  async snapshot(): Promise<BrowserSnapshotResult> {
    this.fail()
  }
  async click(): Promise<{ clicked: boolean; url: string; title: string }> {
    this.fail()
  }
  async type(): Promise<{ typed: boolean; url: string }> {
    this.fail()
  }
  async screenshot(): Promise<BrowserScreenshotResult> {
    this.fail()
  }
  dispose(): void {}
}

const navigateSchema = Type.Object({
  url: Type.String({ description: 'HTTP or HTTPS URL to open in the built-in browser.' })
})
const snapshotSchema = Type.Object({
  maxChars: Type.Optional(
    Type.Number({ description: 'Maximum characters of page text to return (default: 16000).' })
  )
})
const clickSchema = Type.Object({
  selector: Type.String({ description: 'CSS selector of the element to click.' })
})
const typeSchema = Type.Object({
  selector: Type.String({ description: 'CSS selector of the input/textarea to type into.' }),
  text: Type.String({ description: 'Text to enter into the element.' }),
  submit: Type.Optional(Type.Boolean({ description: 'Whether to submit the enclosing form after typing.' }))
})
const emptySchema = Type.Object({})

export function createBrowserTools(
  backend: BrowserBackend = new UnavailableBrowserBackend()
): ToolDefinition<any, any>[] {
  const navigateTool: ToolDefinition<typeof navigateSchema, BrowserNavigateResult> = {
    name: 'browser_navigate',
    label: 'Browser Navigate',
    description:
      'Navigate the built-in headless browser to an http:// or https:// URL. Local file:// and non-HTTP URLs are blocked.',
    promptSnippet: 'Open an http/https webpage in the built-in browser',
    parameters: navigateSchema,
    async execute(_toolCallId, params: Static<typeof navigateSchema>) {
      // Always validate URL at the tool boundary before calling backend
      const validated = validateBrowserUrl(params.url)
      const res = await backend.navigate(validated.toString())
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        details: res
      }
    }
  }

  const snapshotTool: ToolDefinition<typeof snapshotSchema, { url: string; title: string; elementCount: number }> = {
    name: 'browser_snapshot',
    label: 'Browser Snapshot',
    description:
      'Read the current page title, URL, visible text content, and interactive elements (links, buttons, inputs with selectors).',
    promptSnippet: 'Read text and interactive elements of the current browser page',
    parameters: snapshotSchema,
    async execute(_toolCallId, params: Static<typeof snapshotSchema>) {
      const snap = await backend.snapshot(params.maxChars)
      return {
        content: [{ type: 'text', text: JSON.stringify(snap, null, 2) }],
        details: { url: snap.url, title: snap.title, elementCount: snap.elements.length }
      }
    }
  }

  const clickTool: ToolDefinition<typeof clickSchema, { clicked: boolean; url: string }> = {
    name: 'browser_click',
    label: 'Browser Click',
    description: 'Click an element matching a CSS selector on the current browser page.',
    promptSnippet: 'Click an element on the current browser page',
    parameters: clickSchema,
    async execute(_toolCallId, params: Static<typeof clickSchema>) {
      const res = await backend.click(params.selector)
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        details: { clicked: res.clicked, url: res.url }
      }
    }
  }

  const typeTool: ToolDefinition<typeof typeSchema, { typed: boolean; url: string }> = {
    name: 'browser_type',
    label: 'Browser Type',
    description: 'Type text into an input or textarea matching a CSS selector, optionally submitting.',
    promptSnippet: 'Type text into an input on the current browser page',
    parameters: typeSchema,
    async execute(_toolCallId, params: Static<typeof typeSchema>) {
      const res = await backend.type(params.selector, params.text, params.submit)
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        details: res
      }
    }
  }

  const screenshotTool: ToolDefinition<typeof emptySchema, { width: number; height: number }> = {
    name: 'browser_screenshot',
    label: 'Browser Screenshot',
    description: 'Capture a PNG screenshot of the current browser viewport.',
    promptSnippet: 'Capture a screenshot of the current browser page',
    parameters: emptySchema,
    async execute() {
      const shot = await backend.screenshot()
      return {
        content: [
          { type: 'text', text: `Captured viewport screenshot (${shot.width}x${shot.height} PNG).` },
          { type: 'image', data: shot.base64, mimeType: shot.mimeType }
        ],
        details: { width: shot.width, height: shot.height }
      }
    }
  }

  return [navigateTool, snapshotTool, clickTool, typeTool, screenshotTool]
}
