// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentFileContentResult } from '@shared/types'
import { formatUserPromptWithQuote, PRIVATE_QUOTE_PREAMBLE } from '../../src/main/pi/service'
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

describe('Word Document "Ask about this" & Quote Privacy', () => {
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

  it('triggers onOffer with source "document" and accurate isPrivateFile when selecting text in WordEditor', async () => {
    const offers: Array<FloatingAskOffer | null> = []
    const docFile = makeDocumentFile(
      'private/memo.docx',
      '<h1>Architecture Memo</h1><p>Key migration milestone for Q3.</p>'
    )

    await act(async () => {
      root.render(
        <WordEditor
          file={docFile}
          isInContext={false}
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

    const lastPrivateOffer = [...offers].reverse().find((item) => item !== null)
    expect(lastPrivateOffer).toBeDefined()
    expect(lastPrivateOffer!.quote).toMatchObject({
      source: 'document',
      filePath: 'private/memo.docx',
      isPrivateFile: true
    })
    expect(lastPrivateOffer!.quote.text).toContain('Key migration milestone for Q3.')

    // Re-render as in-context document and verify isPrivateFile becomes false.
    offers.length = 0
    const publicDoc = makeDocumentFile(
      'public/spec.docx',
      '<p>Public specification clause.</p>'
    )

    await act(async () => {
      root.render(
        <WordEditor
          file={publicDoc}
          isInContext={true}
          onChange={() => {}}
          onSaveNow={() => {}}
          onOffer={(offer) => offers.push(offer)}
        />
      )
    })
    await flushReact()

    const publicP = container.querySelector('.ProseMirror p')
    expect(publicP?.firstChild).not.toBeNull()
    const publicRange = document.createRange()
    publicRange.setStart(publicP!.firstChild!, 0)
    publicRange.setEnd(publicP!.firstChild!, publicP!.firstChild!.textContent!.length)
    selection.removeAllRanges()
    selection.addRange(publicRange)

    await act(async () => {
      publicP!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushReact()

    const lastPublicOffer = [...offers].reverse().find((item) => item !== null)
    expect(lastPublicOffer).toBeDefined()
    expect(lastPublicOffer!.quote).toMatchObject({
      source: 'document',
      filePath: 'public/spec.docx',
      isPrivateFile: false
    })
    expect(lastPublicOffer!.quote.text).toContain('Public specification clause.')
  })

  it('formatUserPromptWithQuote strips filePath for private Word documents and includes it for in-context documents', () => {
    const inContextSet = new Set(['public/report.docx'])
    const isPathInContext = (relPath: string): boolean => inContextSet.has(relPath)

    // Private Word document strips filePath.
    const privateDocPrompt = formatUserPromptWithQuote(
      'Rewrite this',
      {
        text: 'Confidential draft paragraph',
        source: 'document',
        filePath: 'private/board.docx',
        isPrivateFile: true
      },
      isPathInContext
    )
    expect(privateDocPrompt).toContain(PRIVATE_QUOTE_PREAMBLE)
    expect(privateDocPrompt).toContain('> Confidential draft paragraph')
    expect(privateDocPrompt).toContain('Rewrite this')
    expect(privateDocPrompt).not.toContain('board.docx')
    expect(privateDocPrompt).not.toContain('private/board.docx')

    // Defense-in-depth: excluded file with isPrivateFile: false still strips filePath.
    const defensePrompt = formatUserPromptWithQuote(
      'Check tone',
      {
        text: 'Excluded passage',
        source: 'document',
        filePath: 'private/board.docx',
        isPrivateFile: false
      },
      isPathInContext
    )
    expect(defensePrompt).toContain(PRIVATE_QUOTE_PREAMBLE)
    expect(defensePrompt).not.toContain('board.docx')

    // In-context Word document includes file path.
    const publicDocPrompt = formatUserPromptWithQuote(
      'Summarize',
      {
        text: 'Revenue grew 24% YoY.',
        source: 'document',
        filePath: 'public/report.docx',
        isPrivateFile: false
      },
      isPathInContext
    )
    expect(publicDocPrompt).not.toContain(PRIVATE_QUOTE_PREAMBLE)
    expect(publicDocPrompt).toContain('[Selected excerpt from file: public/report.docx]')
    expect(publicDocPrompt).toContain('> Revenue grew 24% YoY.')
  })

  it('quoteLabelText redacts private document quotes and formats in-context document labels cleanly', () => {
    expect(
      quoteLabelText({
        text: 'secret',
        source: 'document',
        filePath: 'private/contract.docx',
        isPrivateFile: true
      })
    ).toBe('Selected passage from private file')

    expect(
      quoteLabelText({
        text: 'excerpt',
        source: 'document',
        filePath: 'docs/report.docx',
        isPrivateFile: false
      })
    ).toBe('report.docx')

    expect(
      quoteLabelText({
        text: 'excerpt',
        source: 'document',
        isPrivateFile: false
      })
    ).toBe('From document')
  })
})
