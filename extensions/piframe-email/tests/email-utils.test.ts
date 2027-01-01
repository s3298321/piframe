import { describe, expect, it } from 'vitest'
import {
  decodeBase64Url,
  formatAddressList,
  formatEmailAddress,
  formatMessageTimestamp,
  formatRelativeTimestamp,
  htmlToPlainText,
  isSafeExternalUrl,
  makeSnippet,
  normalizeSubjectForThread,
  parseAddressList,
  parseEmailAddress
} from '../src/shared/email-utils'

describe('email-utils', () => {
  it('parses RFC 2822 name-addr strings, quoted names with commas, and bare addresses', () => {
    expect(parseEmailAddress('Alice Smith <alice@example.com>')).toEqual({
      name: 'Alice Smith',
      email: 'alice@example.com'
    })
    expect(parseEmailAddress('  <BOB@EXAMPLE.COM>  ')).toEqual({
      email: 'bob@example.com'
    })
    expect(parseEmailAddress('not-an-email')).toBeNull()
    expect(parseEmailAddress('')).toBeNull()

    expect(parseAddressList('"Doe, Jane" <jane@example.com>, bob@example.com')).toEqual([
      { name: 'Doe, Jane', email: 'jane@example.com' },
      { email: 'bob@example.com' }
    ])
    expect(parseAddressList(undefined)).toEqual([])
    expect(
      parseAddressList([
        { name: ' Carol ', email: 'CAROL@EXAMPLE.COM' },
        { name: '', email: 'dave@example.com' },
        { email: 'invalid' }
      ])
    ).toEqual([
      { name: 'Carol', email: 'carol@example.com' },
      { email: 'dave@example.com' }
    ])

    expect(formatEmailAddress({ email: 'bob@example.com' })).toBe('bob@example.com')
    expect(formatEmailAddress({ name: 'Doe, Jane', email: 'jane@example.com' })).toBe(
      '"Doe, Jane" <jane@example.com>'
    )
    expect(formatAddressList([{ name: 'Alice', email: 'alice@example.com' }])).toBe(
      'Alice <alice@example.com>'
    )
  })

  it('treats apostrophes as literal RFC 5322 atext characters in display names and local-parts', () => {
    expect(parseAddressList("O'Brien <obrien@example.com>, bob@example.com")).toEqual([
      { name: "O'Brien", email: 'obrien@example.com' },
      { email: 'bob@example.com' }
    ])
    expect(parseAddressList("o'brien@example.com, bob@example.com")).toEqual([
      { email: "o'brien@example.com" },
      { email: 'bob@example.com' }
    ])
    expect(parseAddressList('"O\'Brien, Pat" <pat@example.com>, alice@example.com')).toEqual([
      { name: "O'Brien, Pat", email: 'pat@example.com' },
      { email: 'alice@example.com' }
    ])
    const formatted = formatEmailAddress({ name: "O'Brien", email: 'o@example.com' })
    expect(formatted).toBe("O'Brien <o@example.com>")
    expect(parseAddressList(`${formatted}, bob@example.com`)).toEqual([
      { name: "O'Brien", email: 'o@example.com' },
      { email: 'bob@example.com' }
    ])
    expect(parseEmailAddress("'Pat' <pat@example.com>")).toEqual({
      name: "'Pat'",
      email: 'pat@example.com'
    })
  })

  it('decodes base64url payloads and strips HTML tags/scripts into clean plain text', () => {
    expect(decodeBase64Url('SGVsbG8td29ybGQ_IQ')).toBe('Hello-world?!')
    expect(decodeBase64Url('')).toBe('')
    // UTF-8 multibyte text ("café")
    expect(decodeBase64Url('Y2Fmw6k')).toBe('café')

    expect(
      htmlToPlainText(
        '<style>.x{color:red}</style><p>Hello <b>world</b></p><script>alert(1)</script><p>Line 2</p>'
      )
    ).toBe('Hello world\nLine 2')
    expect(htmlToPlainText('<p>A &amp; B&nbsp;&lt;C&gt; &#39;D&#39; &#x21;</p>')).toBe(
      "A & B <C> 'D' !"
    )
    expect(htmlToPlainText('')).toBe('')

    expect(makeSnippet('  One\n\n  two   three  ', 12)).toBe('One two thr…')
    expect(makeSnippet('Short text', 50)).toBe('Short text')
    expect(
      makeSnippet('Profitez maintenant \u034f\u00ad\u200b\u200c\ufeff   didn&#39;t miss it', 80)
    ).toBe("Profitez maintenant didn't miss it")
    expect(htmlToPlainText('<p>Hello\u034f\u00ad\u200b world</p>')).toBe('Hello world')
  })

  it('normalizes Re/Fwd subject prefixes and validates safe external URLs', () => {
    expect(normalizeSubjectForThread('Re: Fwd: [Ext] Quarterly Review')).toBe(
      '[ext] quarterly review'
    )
    expect(normalizeSubjectForThread('RE[2]: FW:  Plan  ')).toBe('plan')
    expect(normalizeSubjectForThread('')).toBe('')

    expect(isSafeExternalUrl('https://composio.dev/connect')).toBe(true)
    expect(isSafeExternalUrl('http://localhost:3000/callback')).toBe(true)
    expect(isSafeExternalUrl('mailto:alice@example.com')).toBe(true)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('data:text/html,<script>')).toBe(false)
    expect(isSafeExternalUrl(null)).toBe(false)
    expect(isSafeExternalUrl('')).toBe(false)
  })

  it('formats message and relative timestamps cleanly', () => {
    const now = new Date('2026-12-31T15:30:00Z')
    expect(formatMessageTimestamp('2026-12-31T12:15:00Z', now)).toMatch(/\d{1,2}:\d{2}/)
    expect(formatMessageTimestamp('2026-12-20T12:15:00Z', now)).toMatch(/Dec\s+20/)
    expect(formatMessageTimestamp('2025-12-20T12:15:00Z', now)).toMatch(/2025/)
    expect(formatMessageTimestamp('not-a-date', now)).toBe('')

    const nowMs = now.getTime()
    expect(formatRelativeTimestamp(null, nowMs)).toBe('')
    expect(formatRelativeTimestamp('bad', nowMs)).toBe('')
    expect(formatRelativeTimestamp(new Date(nowMs - 20_000).toISOString(), nowMs)).toBe('Just now')
    expect(formatRelativeTimestamp(new Date(nowMs - 5 * 60_000).toISOString(), nowMs)).toBe('5m ago')
    expect(formatRelativeTimestamp(new Date(nowMs - 3 * 3_600_000).toISOString(), nowMs)).toBe(
      '3h ago'
    )
    expect(formatRelativeTimestamp(new Date(nowMs - 2 * 86_400_000).toISOString(), nowMs)).toBe(
      '2d ago'
    )
    expect(formatRelativeTimestamp('2025-01-15T12:00:00Z', nowMs)).toMatch(/2025/)
  })
})
