import { describe, expect, it } from 'vitest'
import { decodeTextBytes, parseCsv, parseCsvObjects, serializeCsv } from '../src/shared/csv'
import {
  addMonthsIso,
  daysBetweenIso,
  endOfMonthIso,
  parseDecimalNano,
  parseFlexibleDate,
  parseSignedMinor,
  pythonJsonArray
} from '../src/shared/money'

describe('csv codec & money precision', () => {
  it('parses RFC-4180 quotes, CRLF, UTF-8 BOM, and semicolon delimiters', () => {
    const raw = '\uFEFFDate;Desc;Amount\r\n05/11/2026;"Café ""Nord""";-703,13\r\n'
    const rows = parseCsvObjects(raw, ';')
    expect(rows).toEqual([{ Date: '05/11/2026', Desc: 'Café "Nord"', Amount: '-703,13' }])
    expect(parseCsv(serializeCsv(['a', 'b'], [{ a: 'x,y', b: 'line\n2' }]))).toEqual([
      ['a', 'b'],
      ['x,y', 'line\n2']
    ])
  })

  it('decodes CP1252 accented bytes', () => {
    const bytes = new Uint8Array([0x43, 0x61, 0x66, 0xe9]) // "Café" in windows-1252
    expect(decodeTextBytes(bytes, 'windows-1252')).toBe('Café')
  })

  it('parses French narrow no-break space thousands, currency symbols, and exact minor units', () => {
    expect(parseSignedMinor('1\u202f531,64€')).toBe(153164)
    expect(parseSignedMinor('-703,13')).toBe(-70313)
    expect(parseSignedMinor('+2893,10')).toBe(289310)
    expect(parseSignedMinor('$14,078.60')).toBe(1407860)
    expect(parseSignedMinor('')).toBe(0)
  })

  it('formats Python-compatible JSON array spacing for legacy transaction_id parity', () => {
    expect(
      pythonJsonArray(['CE-current-EUR', '2026-08-28', '2026-08-28', 'AUDRAS ET DELAUNO', -695000, 'EUR'])
    ).toBe('["CE-current-EUR", "2026-08-28", "2026-08-28", "AUDRAS ET DELAUNO", -695000, "EUR"]')
  })

  it('parses French dates, dotted dates, ISO dates, and nanounits without float drift', () => {
    expect(parseFlexibleDate('30 juil. 2024')).toBe('2024-07-30')
    expect(parseFlexibleDate('4 août 2024')).toBe('2024-08-04')
    expect(parseFlexibleDate('05/11/2026')).toBe('2026-11-05')
    expect(parseFlexibleDate('05.11.26')).toBe('2026-11-05')
    expect(parseDecimalNano('1.989117') + parseDecimalNano('0.063188')).toBe(205230500n)
    expect(daysBetweenIso('2026-11-01', '2026-11-08')).toBe(7)
    expect(addMonthsIso('2026-11-01', 2)).toBe('2027-01-01')
    expect(endOfMonthIso('2027-02-01')).toBe('2027-02-28')
  })
})
