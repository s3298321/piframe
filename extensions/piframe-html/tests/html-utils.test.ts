import { describe, expect, it, vi } from 'vitest'
import piframeHtmlExtension from '../index'
import { detectIndentUnit } from '../src/indent'
import {
  buildCacheBustedAssetUrl,
  formatByteSize,
  getFileBasename,
  isRelevantSiblingAssetChange,
  MAX_HTML_CODE_BYTES
} from '../src/html-utils'

describe('html-utils', () => {
  it('defines MAX_HTML_CODE_BYTES as 5 MiB', () => {
    expect(MAX_HTML_CODE_BYTES).toBe(5 * 1024 * 1024)
  })

  it('extracts file basenames from POSIX and Windows paths', () => {
    expect(getFileBasename('site/index.html')).toBe('index.html')
    expect(getFileBasename('site\\pages\\about.htm')).toBe('about.htm')
    expect(getFileBasename('index.html')).toBe('index.html')
  })

  it('formats byte sizes for human display', () => {
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(1536)).toBe('1.5 KB')
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.0 MB')
  })

  it('builds cache-busted asset URLs while preserving or replacing query parameters', () => {
    expect(buildCacheBustedAssetUrl('piframe-asset://project/site/index.html', 3)).toBe(
      'piframe-asset://project/site/index.html?v=3'
    )
    expect(buildCacheBustedAssetUrl('piframe-asset://project/site/index.html?foo=1', 4)).toBe(
      'piframe-asset://project/site/index.html?foo=1&v=4'
    )
    expect(buildCacheBustedAssetUrl('piframe-asset://project/site/index.html?foo=1&v=2', 5)).toBe(
      'piframe-asset://project/site/index.html?foo=1&v=5'
    )
    expect(buildCacheBustedAssetUrl('piframe-asset://project/site/index.html?v=1#top', 6)).toBe(
      'piframe-asset://project/site/index.html?v=6#top'
    )
  })

  it('detects relevant sibling asset changes in the same directory tree', () => {
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/styles.css')).toBe(true)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/js/app.js')).toBe(true)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/assets/logo.png')).toBe(true)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/data.json')).toBe(true)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/other.html')).toBe(true)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site\\STYLES.CSS')).toBe(true)
  })

  it('ignores self-changes, prefix-trap sibling directories, unrelated folders, and .pi/.piframe paths', () => {
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/index.html')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site-other/styles.css')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', 'notes/todo.md')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', '.pi/settings.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', '.piframe/state.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/.piframe/foo.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', 'site/.pi/settings.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', undefined)).toBe(false)
    expect(isRelevantSiblingAssetChange('site/index.html', '')).toBe(false)
  })

  it('handles root-level HTML files and filters to standard web asset extensions', () => {
    expect(isRelevantSiblingAssetChange('index.html', 'style.css')).toBe(true)
    expect(isRelevantSiblingAssetChange('index.html', 'assets/app.js')).toBe(true)
    expect(isRelevantSiblingAssetChange('index.html', 'fonts/inter.woff2')).toBe(true)
    expect(isRelevantSiblingAssetChange('index.html', 'index.html')).toBe(false)
    expect(isRelevantSiblingAssetChange('index.html', '.pi/x.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('index.html', '.piframe/state.json')).toBe(false)
    expect(isRelevantSiblingAssetChange('index.html', 'notes/readme.md')).toBe(false)
    expect(isRelevantSiblingAssetChange('index.html', 'readme.md')).toBe(false)
  })

  it('detects tabs, 2-space, and 4-space indentation units', () => {
    expect(detectIndentUnit('<html>\n\t<body>\n\t\t<h1>Hi</h1>\n\t</body>\n</html>')).toBe('\t')
    expect(detectIndentUnit('<html>\n  <body>\n    <h1>Hi</h1>\n  </body>\n</html>')).toBe('  ')
    expect(detectIndentUnit('<html>\n    <body>\n        <h1>Hi</h1>\n    </body>\n</html>')).toBe(
      '    '
    )
    expect(detectIndentUnit('<html><body></body></html>')).toBe('  ')
  })

  it('registers /html Pi command and notifies with capability summary', async () => {
    const registerCommand = vi.fn()
    const notify = vi.fn()

    piframeHtmlExtension({ registerCommand })

    expect(registerCommand).toHaveBeenCalledTimes(1)
    const [name, options] = registerCommand.mock.calls[0]!
    expect(name).toBe('html')
    expect(typeof options.description).toBe('string')
    await options.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0]![0]).toContain('piframe-html')
    expect(notify.mock.calls[0]![1]).toBe('info')
  })
})
