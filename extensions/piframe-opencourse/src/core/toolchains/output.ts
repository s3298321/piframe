import type { OutputMatch } from '../../shared/types'

export const DEFAULT_MATCH: OutputMatch = 'trimmed'

export interface OutputExpectation {
  stdout: string
  match: OutputMatch
}

function normalizeLines(value: string): string[] {
  const lines = value.replace(/\r\n/g, '\n').split('\n').map((line) => line.trimEnd())
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function shape(value: string, match: OutputMatch): string {
  if (match === 'exact') return value
  if (match === 'trimmed') return normalizeLines(value).join('\n')
  return normalizeLines(value)
    .map((line) => line.trim())
    .join('\n')
}

export interface OutputVerdict {
  ok: boolean
  report: string
}

export function compareOutput(got: string, expectation: OutputExpectation): OutputVerdict {
  const wanted = shape(expectation.stdout, expectation.match)
  const actual = shape(got, expectation.match)
  if (wanted === actual) return { ok: true, report: '' }

  const wantedLines = wanted.split('\n')
  const actualLines = actual.split('\n')
  const firstDiff = wantedLines.findIndex((line, i) => line !== actualLines[i])
  const at = firstDiff === -1 ? Math.min(wantedLines.length, actualLines.length) : firstDiff

  return {
    ok: false,
    report: [
      `output did not match (first difference on line ${at + 1})`,
      '',
      '  expected:',
      ...wantedLines.map((line) => `    ${line}`),
      '',
      '  got:',
      ...actualLines.map((line) => `    ${line}`)
    ].join('\n')
  }
}
