// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import piframeImageExtension from '../index'
import { mount } from '../src/image-viewer'
import type { FileHandlerContext, FileStatResult, ThemeState } from '../src/types'

const DEFAULT_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

function setViewportSize(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height })
}

function setScrollDimensions(
  el: HTMLElement,
  dims: { clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number }
): void {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: dims.clientWidth })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: dims.clientHeight })
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: dims.scrollWidth })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: dims.scrollHeight })
}

function triggerImageLoad(img: HTMLImageElement, naturalWidth: number, naturalHeight: number): void {
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: naturalWidth })
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: naturalHeight })
  img.dispatchEvent(new Event('load'))
}

function createMockContext(options: {
  filePath?: string
  hash?: string
  size?: number
  assetUrl?: string
  statImpl?: (relPath: string) => Promise<FileStatResult>
  getAssetUrlImpl?: (relPath: string) => Promise<string>
} = {}) {
  const filePath = options.filePath ?? 'images/photo.png'
  let diskHash = options.hash ?? 'hash-v1'
  let diskSize = options.size ?? 1536
  const baseAssetUrl = options.assetUrl ?? `piframe-asset://project/${filePath}`

  const externalListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()

  const stat = vi.fn(async (relPath: string): Promise<FileStatResult> => {
    if (options.statImpl) return options.statImpl(relPath)
    const name = relPath.split('/').pop() ?? relPath
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
    return {
      path: relPath,
      name,
      extension: ext,
      size: diskSize,
      mtimeMs: 1000,
      hash: diskHash
    }
  })

  const getAssetUrl = vi.fn(async (relPath: string): Promise<string> => {
    if (options.getAssetUrlImpl) return options.getAssetUrlImpl(relPath)
    return baseAssetUrl
  })

  const header = {
    actionsEl: document.createElement('div'),
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn()
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-image',
    projectPath: '/project',
    filePath,
    externalChangeVersion: 0,
    theme: DEFAULT_THEME,
    files: {
      stat,
      getAssetUrl
    },
    header,
    onExternalChange: (handler) => {
      externalListeners.add(handler)
      return () => externalListeners.delete(handler)
    },
    onThemeChange: (handler) => {
      themeListeners.add(handler)
      return () => themeListeners.delete(handler)
    }
  }

  return {
    ctx,
    stat,
    getAssetUrl,
    header,
    setDiskFile: (nextHash: string, nextSize = diskSize) => {
      diskHash = nextHash
      diskSize = nextSize
    },
    emitExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    emitThemeChange: (theme: ThemeState) => {
      for (const listener of themeListeners) listener(theme)
    }
  }
}

describe('piframe-image extension', () => {
  let container: HTMLDivElement
  let cleanups: Array<() => void>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    cleanups = []
  })

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!()
    }
    container.remove()
  })

  it('registers the /image Pi CLI command and notifies capabilities', () => {
    const commands = new Map<string, { description?: string; handler: (args: string, ctx: { ui?: { notify?: (msg: string, type?: string) => void } }) => void }>()
    piframeImageExtension({
      registerCommand: (name, opts) => {
        commands.set(name, opts)
      }
    })

    expect(commands.has('image')).toBe(true)
    const notify = vi.fn()
    commands.get('image')!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('piframe-image'), 'info')
  })

  it('mounts, sets format badge, streams versioned asset URL, and fits large images cleanly', async () => {
    const mock = createMockContext({ filePath: 'photos/hero.jpeg', hash: 'abc123', size: 1536 })
    const cleanup = mount(container, mock.ctx)
    cleanups.push(cleanup)

    expect(mock.header.setBadge).toHaveBeenCalledWith('JPG')

    await flushMicrotasks()
    expect(mock.stat).toHaveBeenCalledWith('photos/hero.jpeg')
    expect(mock.getAssetUrl).toHaveBeenCalledWith('photos/hero.jpeg')

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    expect(img.getAttribute('src')).toBe('piframe-asset://project/photos/hero.jpeg?v=abc123')

    triggerImageLoad(img, 1600, 1200)

    // Available space = 704 x 504; 1600x1200 -> scale 504/1200 = 0.42 (42%)
    const zoomBtn = container.querySelector<HTMLButtonElement>('.image-zoom-value')!
    expect(zoomBtn.textContent).toBe('42%')
    expect(img.style.width).toBe('672px')
    expect(img.style.height).toBe('504px')

    const meta = container.querySelector<HTMLSpanElement>('.image-meta')!
    expect(meta.textContent).toBe('1600 × 1200 · 1.5 KB')

    const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Fit to viewport"]')!
    expect(fitBtn.getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps small raster images at 100% on Fit instead of upscaling', async () => {
    const mock = createMockContext({ filePath: 'icons/logo.png', hash: 'small1', size: 512 })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    triggerImageLoad(img, 48, 48)

    const zoomBtn = container.querySelector<HTMLButtonElement>('.image-zoom-value')!
    expect(zoomBtn.textContent).toBe('100%')
    expect(img.style.width).toBe('48px')
    expect(img.style.height).toBe('48px')
  })

  it('supports zoom buttons, inline percentage input, 100%/Fit, Ctrl+wheel, and double-click toggle', async () => {
    const mock = createMockContext({ filePath: 'photo.png', hash: 'h1', size: 2048 })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)
    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    triggerImageLoad(img, 1600, 1200)

    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!
    const zoomValueBtn = container.querySelector<HTMLButtonElement>('.image-zoom-value')!
    const zoomInput = container.querySelector<HTMLInputElement>('.image-zoom-input')!
    const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Fit to viewport"]')!
    const actualBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Actual size"]')!

    // Step in from 42% -> 50%
    zoomInBtn.click()
    expect(zoomValueBtn.textContent).toBe('50%')
    expect(fitBtn.getAttribute('aria-pressed')).toBe('false')

    // Step out from 50% -> 33%
    zoomOutBtn.click()
    expect(zoomValueBtn.textContent).toBe('33%')

    // Click zoom value -> type 200 + Enter
    zoomValueBtn.click()
    expect(zoomInput.style.display).not.toBe('none')
    zoomInput.value = '200'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('200%')
    expect(img.style.width).toBe('3200px')

    // Escape cancels zoom edit
    zoomValueBtn.click()
    zoomInput.value = '500'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('200%')

    // Invalid input reverts
    zoomValueBtn.click()
    zoomInput.value = '9999'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('200%')

    // Actual size (100%)
    actualBtn.click()
    expect(zoomValueBtn.textContent).toBe('100%')
    expect(actualBtn.getAttribute('aria-pressed')).toBe('true')

    // Fit button
    fitBtn.click()
    expect(zoomValueBtn.textContent).toBe('42%')
    expect(fitBtn.getAttribute('aria-pressed')).toBe('true')

    // Double-click toggles Fit -> 100% -> Fit
    scroller.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('100%')
    scroller.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('42%')

    // Plain wheel does not change zoom
    const plainWheel = new WheelEvent('wheel', { deltaY: -100, cancelable: true })
    scroller.dispatchEvent(plainWheel)
    expect(plainWheel.defaultPrevented).toBe(false)
    expect(zoomValueBtn.textContent).toBe('42%')

    // Ctrl+wheel zooms in and prevents default
    const ctrlWheel = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true })
    scroller.dispatchEvent(ctrlWheel)
    expect(ctrlWheel.defaultPrevented).toBe(true)
    expect(zoomValueBtn.textContent).not.toBe('42%')
  })

  it('handles keyboard shortcuts when active and ignores them in editable fields or parked [inert] views', async () => {
    const mock = createMockContext({ filePath: 'photo.png', hash: 'h1', size: 2048 })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)
    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    triggerImageLoad(img, 1600, 1200)

    const zoomValueBtn = container.querySelector<HTMLButtonElement>('.image-zoom-value')!

    // Cmd+1 -> 100%
    const cmd1 = new KeyboardEvent('keydown', { key: '1', metaKey: true, cancelable: true })
    window.dispatchEvent(cmd1)
    expect(cmd1.defaultPrevented).toBe(true)
    expect(zoomValueBtn.textContent).toBe('100%')

    // Cmd++ -> 125%
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', metaKey: true, cancelable: true }))
    expect(zoomValueBtn.textContent).toBe('125%')

    // Cmd+- -> 100%
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true, cancelable: true }))
    expect(zoomValueBtn.textContent).toBe('100%')

    // Cmd+0 -> Fit (42%)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, cancelable: true }))
    expect(zoomValueBtn.textContent).toBe('42%')

    // Ignored when target is an input
    const externalInput = document.createElement('input')
    document.body.appendChild(externalInput)
    const inputEvt = new KeyboardEvent('keydown', { key: '1', metaKey: true, bubbles: true, cancelable: true })
    externalInput.dispatchEvent(inputEvt)
    expect(inputEvt.defaultPrevented).toBe(false)
    expect(zoomValueBtn.textContent).toBe('42%')
    externalInput.remove()

    // Ignored when viewer is parked inside an [inert] ancestor
    container.setAttribute('inert', '')
    const parkedEvt = new KeyboardEvent('keydown', { key: '1', metaKey: true, cancelable: true })
    window.dispatchEvent(parkedEvt)
    expect(parkedEvt.defaultPrevented).toBe(false)
    expect(zoomValueBtn.textContent).toBe('42%')
    container.removeAttribute('inert')
  })

  it('switches canvas backdrop between checkerboard, light, and dark', async () => {
    const mock = createMockContext()
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const canvasFrame = container.querySelector<HTMLDivElement>('.image-canvas-frame')!
    const checkerBtn = container.querySelector<HTMLButtonElement>('button[data-backdrop="checkerboard"]')!
    const lightBtn = container.querySelector<HTMLButtonElement>('button[data-backdrop="light"]')!
    const darkBtn = container.querySelector<HTMLButtonElement>('button[data-backdrop="dark"]')!

    expect(canvasFrame.dataset.backdrop).toBe('checkerboard')
    expect(checkerBtn.getAttribute('aria-pressed')).toBe('true')

    lightBtn.click()
    expect(canvasFrame.dataset.backdrop).toBe('light')
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true')
    expect(checkerBtn.getAttribute('aria-pressed')).toBe('false')

    darkBtn.click()
    expect(canvasFrame.dataset.backdrop).toBe('dark')
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('pans scroller on pointer drag when image overflows viewport', async () => {
    const mock = createMockContext()
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setScrollDimensions(scroller, {
      clientWidth: 400,
      clientHeight: 300,
      scrollWidth: 1200,
      scrollHeight: 900
    })

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    triggerImageLoad(img, 1200, 900)
    // Switch to 100% so it overflows
    container.querySelector<HTMLButtonElement>('button[aria-label="Actual size"]')!.click()

    expect(scroller.classList.contains('pannable')).toBe(true)

    scroller.scrollLeft = 200
    scroller.scrollTop = 150

    const PointerEvt = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
    scroller.dispatchEvent(new PointerEvt('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true }))
    expect(scroller.classList.contains('panning')).toBe(true)

    scroller.dispatchEvent(new PointerEvt('pointermove', { clientX: 70, clientY: 50, bubbles: true }))
    expect(scroller.scrollLeft).toBe(230)
    expect(scroller.scrollTop).toBe(200)

    scroller.dispatchEvent(new PointerEvt('pointerup', { bubbles: true }))
    expect(scroller.classList.contains('panning')).toBe(false)
  })

  it('shows empty state card for 0-byte files without loading image', async () => {
    const mock = createMockContext({ filePath: 'empty.png', size: 0, hash: 'empty-hash' })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    expect(img.getAttribute('src')).toBeNull()

    const stateCard = container.querySelector('.pf-state-card')
    expect(stateCard).not.toBeNull()
    expect(stateCard!.textContent).toContain('This image file is empty.')

    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!
    expect(zoomInBtn.disabled).toBe(true)
  })

  it('shows error state card with Retry when image fails to decode, reports 0x0, or stat rejects', async () => {
    // 1. Decode error -> Retry succeeds
    const mock = createMockContext({ filePath: 'broken.png', hash: 'h1', size: 100 })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)
    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    img.dispatchEvent(new Event('error'))

    const alertCard = container.querySelector('[role="alert"]')
    expect(alertCard).not.toBeNull()
    expect(alertCard!.textContent).toContain('Unable to display image')
    expect(img.getAttribute('src')).toBeNull()
    expect(img.onload).toBeNull()
    expect(img.onerror).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.disabled).toBe(true)

    const retryBtn = alertCard!.querySelector<HTMLButtonElement>('button')!
    expect(retryBtn.textContent).toContain('Retry')
    retryBtn.click()
    await flushMicrotasks()

    triggerImageLoad(img, 300, 200)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector<HTMLSpanElement>('.image-meta')!.textContent).toBe('300 × 200 · 100 B')

    // 2. Zero natural dimensions treated as unreadable
    triggerImageLoad(img, 0, 0)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(container.querySelector<HTMLSpanElement>('.image-meta')!.textContent).toBe('')
  })

  it('shows error state card with Retry when stat rejects', async () => {
    let fail = true
    const mock = createMockContext({
      filePath: 'locked.png',
      statImpl: async (relPath) => {
        if (fail) throw new Error('File is locked')
        return { path: relPath, name: 'locked.png', extension: 'png', size: 500, mtimeMs: 1, hash: 'h-unlocked' }
      }
    })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const alertCard = container.querySelector('[role="alert"]')
    expect(alertCard).not.toBeNull()
    expect(alertCard!.textContent).toContain('File is locked')

    fail = false
    alertCard!.querySelector<HTMLButtonElement>('button')!.click()
    await flushMicrotasks()

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    expect(img.getAttribute('src')).toBe('piframe-asset://project/locked.png?v=h-unlocked')
  })

  it('reloads on external hash changes while preserving zoom mode and backdrop, and skips unchanged hashes', async () => {
    const mock = createMockContext({ filePath: 'art.png', hash: 'v1', size: 1024 })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)
    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!
    triggerImageLoad(img, 1000, 1000)

    // Pick dark backdrop and manual 200% zoom
    container.querySelector<HTMLButtonElement>('button[data-backdrop="dark"]')!.click()
    const zoomValueBtn = container.querySelector<HTMLButtonElement>('.image-zoom-value')!
    const zoomInput = container.querySelector<HTMLInputElement>('.image-zoom-input')!
    zoomValueBtn.click()
    zoomInput.value = '200'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(img.style.width).toBe('2000px')

    // External change with SAME hash -> no reload
    const assetCallsBefore = mock.getAssetUrl.mock.calls.length
    mock.emitExternalChange()
    await flushMicrotasks()
    expect(mock.getAssetUrl.mock.calls.length).toBe(assetCallsBefore)
    expect(img.getAttribute('src')).toBe('piframe-asset://project/art.png?v=v1')

    // External change with NEW hash & new dimensions -> preserves 200% manual zoom & dark backdrop
    mock.setDiskFile('v2', 4096)
    mock.emitExternalChange()
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/art.png?v=v2')
    triggerImageLoad(img, 400, 300)

    expect(zoomValueBtn.textContent).toBe('200%')
    expect(img.style.width).toBe('800px')
    expect(img.style.height).toBe('600px')
    expect(container.querySelector<HTMLDivElement>('.image-canvas-frame')!.dataset.backdrop).toBe('dark')
    expect(container.querySelector<HTMLSpanElement>('.image-meta')!.textContent).toBe('400 × 300 · 4.0 KB')

    // Switch back to Fit mode, then update on disk to larger dimensions -> recomputes Fit
    container.querySelector<HTMLButtonElement>('button[aria-label="Fit to viewport"]')!.click()
    expect(zoomValueBtn.textContent).toBe('100%')

    mock.setDiskFile('v3', 8192)
    mock.emitExternalChange()
    await flushMicrotasks()
    triggerImageLoad(img, 2000, 1000)
    // availW=704, availH=504 -> min(704/2000=0.352, 504/1000=0.504) = 0.352 -> 35%
    expect(zoomValueBtn.textContent).toBe('35%')
  })

  it('ignores out-of-order stat resolutions and does not drop an in-flight decode on unchanged-hash events', async () => {
    const resolvers: Array<(res: FileStatResult) => void> = []
    const mock = createMockContext({
      filePath: 'race.png',
      statImpl: () =>
        new Promise<FileStatResult>((r) => {
          resolvers.push(r)
        })
    })
    cleanups.push(mount(container, mock.ctx))
    await flushMicrotasks()

    const scroller = container.querySelector<HTMLDivElement>('.image-scroll')!
    setViewportSize(scroller, 800, 600)
    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!

    // Initial stat resolves with v1, img starts loading (not yet decoded)
    resolvers[0]!({ path: 'race.png', name: 'race.png', extension: 'png', size: 100, mtimeMs: 1, hash: 'v1' })
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/race.png?v=v1')

    // Unchanged-hash external change arrives BEFORE initial img fires load
    mock.emitExternalChange()
    await flushMicrotasks()
    resolvers[1]!({ path: 'race.png', name: 'race.png', extension: 'png', size: 100, mtimeMs: 1, hash: 'v1' })
    await flushMicrotasks()

    // Initial img finishes decoding -> must NOT have been dropped!
    triggerImageLoad(img, 200, 100)
    expect(container.querySelector<HTMLSpanElement>('.image-meta')!.textContent).toBe('200 × 100 · 100 B')

    // Now two external changes race out of order: #1 (slow, v2) and #2 (fast, v3)
    mock.emitExternalChange() // request #1 -> resolvers[2]
    mock.emitExternalChange() // request #2 -> resolvers[3]
    await flushMicrotasks()

    // Request #2 resolves first with v3
    resolvers[3]!({ path: 'race.png', name: 'race.png', extension: 'png', size: 300, mtimeMs: 3, hash: 'v3' })
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/race.png?v=v3')

    // Stale request #1 resolves later with v2 -> must be ignored!
    resolvers[2]!({ path: 'race.png', name: 'race.png', extension: 'png', size: 200, mtimeMs: 2, hash: 'v2' })
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/race.png?v=v3')
  })

  it('discards out-of-order getAssetUrl resolutions, stale onload/onerror callbacks, and post-dispose loads', async () => {
    // 1. Out-of-order getAssetUrl resolutions + stale onload/onerror
    const assetResolvers: Array<(url: string) => void> = []
    let statSeq = 0
    const mockRace = createMockContext({
      filePath: 'swap.png',
      statImpl: async (relPath) => ({
        path: relPath,
        name: 'swap.png',
        extension: 'png',
        size: 100 * (++statSeq),
        mtimeMs: statSeq,
        hash: `h${statSeq}`
      }),
      getAssetUrlImpl: () =>
        new Promise<string>((r) => {
          assetResolvers.push(r)
        })
    })
    cleanups.push(mount(container, mockRace.ctx))
    await flushMicrotasks()

    const img = container.querySelector<HTMLImageElement>('.image-preview-img')!

    // Trigger a second load before first getAssetUrl resolves
    mockRace.emitExternalChange()
    await flushMicrotasks()
    expect(assetResolvers).toHaveLength(2)

    // Second getAssetUrl resolves first -> sets v=h2
    assetResolvers[1]!('piframe-asset://project/swap.png')
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/swap.png?v=h2')
    const staleOnLoad = img.onload
    const staleOnError = img.onerror

    // First (stale) getAssetUrl resolves later -> must NOT overwrite src
    assetResolvers[0]!('piframe-asset://project/stale.png')
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/swap.png?v=h2')

    // Start a third load -> bumps renderEpoch, then invoke stale onload/onerror from load #2
    mockRace.emitExternalChange()
    await flushMicrotasks()
    assetResolvers[2]!('piframe-asset://project/swap.png')
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe('piframe-asset://project/swap.png?v=h3')

    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 999 })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 999 })
    staleOnLoad?.call(img, new Event('load'))
    expect(container.querySelector<HTMLSpanElement>('.image-meta')!.textContent).toBe('')
    staleOnError?.call(img, new Event('error'))
    expect(container.querySelector('[role="alert"]')).toBeNull()

    // 2. Post-dispose stat() resolution must NOT call getAssetUrl
    const statResolvers: Array<(res: FileStatResult) => void> = []
    const container2 = document.createElement('div')
    document.body.appendChild(container2)
    const mockDisposeStat = createMockContext({
      filePath: 'gone.png',
      statImpl: () =>
        new Promise<FileStatResult>((r) => {
          statResolvers.push(r)
        })
    })
    const cleanup2 = mount(container2, mockDisposeStat.ctx)
    await flushMicrotasks()
    cleanup2()
    statResolvers[0]!({ path: 'gone.png', name: 'gone.png', extension: 'png', size: 100, mtimeMs: 1, hash: 'h1' })
    await flushMicrotasks()
    expect(mockDisposeStat.getAssetUrl).not.toHaveBeenCalled()
    container2.remove()

    // 3. Post-dispose getAssetUrl() resolution must NOT touch detached img.src
    const assetDisposeResolvers: Array<(url: string) => void> = []
    const container3 = document.createElement('div')
    document.body.appendChild(container3)
    const mockDisposeAsset = createMockContext({
      filePath: 'gone2.png',
      getAssetUrlImpl: () =>
        new Promise<string>((r) => {
          assetDisposeResolvers.push(r)
        })
    })
    const cleanup3 = mount(container3, mockDisposeAsset.ctx)
    await flushMicrotasks()
    const detachedImg = container3.querySelector<HTMLImageElement>('.image-preview-img')!
    cleanup3()
    assetDisposeResolvers[0]!('piframe-asset://project/gone2.png')
    await flushMicrotasks()
    expect(detachedImg.getAttribute('src')).toBeNull()
    container3.remove()
  })

  it('reacts to theme changes, cleans up styles and listeners on unmount, and ships Bond/Panda CSS', async () => {
    const mock = createMockContext()
    const cleanup = mount(container, mock.ctx)
    await flushMicrotasks()

    const root = container.querySelector<HTMLDivElement>('.piframe-image-root')!
    expect(root.dataset.theme).toBe('bond')
    expect(root.dataset.appearance).toBe('dark')
    expect(document.getElementById('piframe-image-styles')).not.toBeNull()

    mock.emitThemeChange({ theme: 'panda', effectiveAppearance: 'light', reducedTransparency: false })
    expect(root.dataset.theme).toBe('panda')
    expect(root.dataset.appearance).toBe('light')

    cleanup()
    expect(container.querySelector('.piframe-image-root')).toBeNull()
    expect(document.getElementById('piframe-image-styles')).toBeNull()

    const cssSource = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8')
    expect(cssSource).toContain(".piframe-image-root[data-appearance='dark']")
    expect(cssSource).toContain(".piframe-image-root[data-appearance='light']")
    expect(cssSource).toContain("data-backdrop='checkerboard'")
  })
})
