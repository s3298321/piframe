// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentFileContentResult } from '@shared/types'
import { formatUserPromptWithQuote } from '../../src/main/pi/service'
import { quoteLabelText } from '../../src/renderer/sidechat/SideChatPanel'
import type { FloatingAskOffer } from '../../src/renderer/workspace/AskOfferButton'
import { WordEditor } from '../../src/renderer/workspace/WordEditor'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function makeDocumentFile(path: string, html: string): DocumentFileContentResult {
  const name = path.split('/').pop() ?? path
  return {
    kind: 'document',
    format: 'docx',
    path,
    name,
    html,
    hash: 'doc-hash-1',
    size: html.length,
    mtimeMs: Date.now(),
    warnings: [],
    readOnly: false
  }
}

describe('Word Document "Ask about this" Quotes', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    if (typeof ResizeObserver === 'undefined') {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(): void {}
          disconnect(): void {}
        }
      )
    }

    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({ length: 0, item: () => null }) as unknown as DOMRectList
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () =>
        ({
          x: 100,
          y: 120,
          left: 100,
          top: 120,
          right: 260,
          bottom: 140,
          width: 160,
          height: 20,
          toJSON: () => ({})
        }) as DOMRect
    }
  })

  afterEach(async () => {
    window.getSelection()?.removeAllRanges()
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('triggers onOffer with source "document" and filePath when selecting text in WordEditor', async () => {
    const offers: Array<FloatingAskOffer | null> = []
    const docFile = makeDocumentFile(
      'docs/memo.docx',
      '<h1>Architecture Memo</h1><p>Key migration milestone for Q3.</p>'
    )

    await act(async () => {
      root.render(
        <WordEditor
          file={docFile}
          onChange={() => {}}
          onSaveNow={() => {}}
          onOffer={(offer) => offers.push(offer)}
        />
      )
    })
    await flushReact()

    const paragraph = container.querySelector('.ProseMirror p')
    expect(paragraph).not.toBeNull()
    const textNode = paragraph!.firstChild
    expect(textNode).not.toBeNull()

    const range = document.createRange()
    range.setStart(textNode!, 0)
    range.setEnd(textNode!, textNode!.textContent!.length)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    await act(async () => {
      paragraph!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushReact()

    const lastOffer = [...offers].reverse().find((item) => item !== null)
    expect(lastOffer).toBeDefined()
    expect(lastOffer!.quote).toMatchObject({
      source: 'document',
      filePath: 'docs/memo.docx'
    })
    expect(lastOffer!.quote.text).toContain('Key migration milestone for Q3.')
  })

  it('formatUserPromptWithQuote formats Word document quotes with file path', () => {
    const prompt = formatUserPromptWithQuote('Summarize', {
      text: 'Revenue grew 24% YoY.',
      source: 'document',
      filePath: 'public/report.docx'
    })
    expect(prompt).toContain('[Selected excerpt from file: public/report.docx]')
    expect(prompt).toContain('> Revenue grew 24% YoY.')
    expect(prompt).toContain('Summarize')
  })

  it('quoteLabelText formats document labels cleanly', () => {
    expect(
      quoteLabelText({
        text: 'excerpt',
        source: 'document',
        filePath: 'docs/report.docx'
      })
    ).toBe('report.docx')

    expect(
      quoteLabelText({
        text: 'excerpt',
        source: 'document'
      })
    ).toBe('From document')
  })
})
