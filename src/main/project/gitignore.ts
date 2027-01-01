/**
 * Zero-dependency `.gitignore` parser, matcher, and ProjectTreeNode annotator.
 *
 * Applies `.gitignore` files at the project root and nested subdirectories consistently
 * regardless of whether the project or any subfolder is a git repository.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ProjectTreeNode } from '../../shared/types'
import { getRealProjectRoot, isSymlinkEscapingProject } from './paths'

export interface GitignoreRule {
  raw: string
  negated: boolean
  directoryOnly: boolean
  anchored: boolean
  match: (relPath: string, name: string) => boolean
}

interface ScopedRules {
  /** Project-relative POSIX directory path containing this `.gitignore` ("" for project root). */
  baseRel: string
  rules: GitignoreRule[]
}

const REGEX_SPECIAL_RE = /[.+^${}()|[\]\\]/g

function escapeRegexChar(ch: string): string {
  return ch.replace(REGEX_SPECIAL_RE, '\\$&')
}

function stripUnescapedTrailingSpaces(line: string): string {
  let end = line.length
  while (end > 0 && line[end - 1] === ' ') {
    let backslashes = 0
    let idx = end - 2
    while (idx >= 0 && line[idx] === '\\') {
      backslashes += 1
      idx -= 1
    }
    if (backslashes % 2 === 1) {
      break
    }
    end -= 1
  }
  return line.slice(0, end)
}

function compileGlobToRegex(pattern: string): RegExp {
  let regexStr = '^'
  let i = 0
  const len = pattern.length

  while (i < len) {
    const ch = pattern[i]!

    // Backslash escape: next char matches literally
    if (ch === '\\') {
      if (i + 1 < len) {
        regexStr += escapeRegexChar(pattern[i + 1]!)
        i += 2
      } else {
        regexStr += '\\\\'
        i += 1
      }
      continue
    }

    // Handle `**` double-star globs
    if (ch === '*' && pattern[i + 1] === '*') {
      const prevIsSlashOrStart = i === 0 || pattern[i - 1] === '/'
      const nextIdx = i + 2
      const nextIsSlashOrEnd = nextIdx === len || pattern[nextIdx] === '/'

      if (prevIsSlashOrStart && nextIsSlashOrEnd) {
        if (nextIdx === len) {
          // Trailing `**` or standalone `**`
          regexStr += '.*'
          i = nextIdx
        } else {
          // `**/` — zero or more directory segments
          regexStr += '(?:.+/)?'
          i = nextIdx + 1
        }
        continue
      }
    }

    if (ch === '*') {
      regexStr += '[^/]*'
      i += 1
      continue
    }

    if (ch === '?') {
      regexStr += '[^/]'
      i += 1
      continue
    }

    if (ch === '[') {
      const parsed = parseCharClass(pattern, i)
      if (parsed) {
        regexStr += parsed.regex
        i = parsed.nextIndex
        continue
      }
      // Unclosed `[` matches literally
      regexStr += '\\['
      i += 1
      continue
    }

    regexStr += escapeRegexChar(ch)
    i += 1
  }

  regexStr += '$'

  try {
    return new RegExp(regexStr)
  } catch {
    // Defensive fallback (e.g., inverted character range `[z-a]`): treat pattern literally.
    return new RegExp(`^${pattern.replace(REGEX_SPECIAL_RE, '\\$&')}$`)
  }
}

function parseCharClass(
  pattern: string,
  startIdx: number
): { regex: string; nextIndex: number } | null {
  const len = pattern.length
  let i = startIdx + 1
  if (i >= len) return null

  let negated = false
  if (pattern[i] === '!' || pattern[i] === '^') {
    negated = true
    i += 1
  }

  let body = ''
  const contentStart = i
  while (i < len) {
    const ch = pattern[i]!
    if (ch === ']' && i > contentStart) {
      // Negated character classes must not match path separator `/`
      const classExpr = negated ? `[^/${body}]` : `[${body}]`
      try {
        // Validate class compiles cleanly (rejects e.g. `[z-a]`)
        new RegExp(classExpr)
        return { regex: classExpr, nextIndex: i + 1 }
      } catch {
        return null
      }
    }
    if (ch === '\\' && i + 1 < len) {
      const next = pattern[i + 1]!
      body += next === '-' ? '\\-' : escapeRegexChar(next)
      i += 2
      continue
    }
    if (ch === ']' || ch === '[') {
      body += `\\${ch}`
    } else {
      body += ch
    }
    i += 1
  }

  return null
}

/**
 * Parses the contents of a `.gitignore` file into ordered `GitignoreRule` entries.
 */
export function parseGitignore(content: string): GitignoreRule[] {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content
  const lines = normalized.split(/\r?\n/)
  const rules: GitignoreRule[] = []

  for (const rawLine of lines) {
    const trimmed = stripUnescapedTrailingSpaces(rawLine)
    if (trimmed.length === 0) continue
    if (trimmed[0] === '#') continue

    let negated = false
    let pattern = trimmed
    if (pattern[0] === '!') {
      negated = true
      pattern = pattern.slice(1)
    }
    if (pattern.length === 0) continue

    let directoryOnly = false
    if (pattern.endsWith('/')) {
      directoryOnly = true
      pattern = pattern.replace(/\/+$/, '')
    }
    if (pattern.length === 0) continue

    const anchored = pattern.includes('/')
    if (pattern.startsWith('/')) {
      pattern = pattern.slice(1)
    }
    if (pattern.length === 0) continue

    const regex = compileGlobToRegex(pattern)
    rules.push({
      raw: rawLine,
      negated,
      directoryOnly,
      anchored,
      match: anchored
        ? (relPath: string, _name: string) => regex.test(relPath)
        : (_relPath: string, name: string) => regex.test(name)
    })
  }

  return rules
}

function readLocalGitignore(
  realRoot: string,
  dirRel: string,
  siblings: readonly ProjectTreeNode[]
): GitignoreRule[] | null {
  const hasGitignoreFile = siblings.some((n) => n.kind === 'file' && n.name === '.gitignore')
  if (!hasGitignoreFile) return null

  const absPath = dirRel.length > 0 ? path.join(realRoot, dirRel, '.gitignore') : path.join(realRoot, '.gitignore')
  if (isSymlinkEscapingProject(realRoot, absPath)) {
    return null
  }
  try {
    const text = readFileSync(absPath, 'utf8')
    const parsed = parseGitignore(text)
    return parsed.length > 0 ? parsed : null
  } catch {
    return null
  }
}

function isIgnoredByScopes(
  nodeRelPath: string,
  nodeName: string,
  isDir: boolean,
  scopes: readonly ScopedRules[]
): boolean {
  let ignored = false
  for (const scope of scopes) {
    const relToScope =
      scope.baseRel.length === 0
        ? nodeRelPath
        : nodeRelPath.startsWith(`${scope.baseRel}/`)
          ? nodeRelPath.slice(scope.baseRel.length + 1)
          : nodeRelPath

    for (const rule of scope.rules) {
      if (rule.directoryOnly && !isDir) continue
      if (rule.match(relToScope, nodeName)) {
        ignored = !rule.negated
      }
    }
  }
  return ignored
}

function annotateLevel(
  realRoot: string,
  dirRel: string,
  nodes: readonly ProjectTreeNode[],
  parentScopes: readonly ScopedRules[],
  parentIgnored: boolean
): ProjectTreeNode[] {
  let activeScopes = parentScopes
  if (!parentIgnored) {
    const localRules = readLocalGitignore(realRoot, dirRel, nodes)
    if (localRules) {
      activeScopes = [...parentScopes, { baseRel: dirRel, rules: localRules }]
    }
  }

  return nodes.map((node) => {
    const isDir = node.kind === 'folder'
    const nodeIgnored =
      parentIgnored || isIgnoredByScopes(node.path, node.name, isDir, activeScopes)

    const { ignored: _prevIgnored, children: rawChildren, ...rest } = node
    const children = rawChildren
      ? annotateLevel(realRoot, node.path, rawChildren, activeScopes, nodeIgnored)
      : undefined

    return {
      ...rest,
      ...(nodeIgnored ? { ignored: true } : {}),
      ...(children ? { children } : {})
    }
  })
}

/**
 * Walks a `ProjectTreeNode[]` top-down, reading `.gitignore` files in any directory
 * that contains one, and returns a new tree with `ignored: true` set on matched
 * files, matched folders, and all descendants of matched folders.
 */
export function applyGitignoreToTree(projectPath: string, nodes: ProjectTreeNode[]): ProjectTreeNode[] {
  let realRoot: string
  try {
    realRoot = getRealProjectRoot(projectPath)
  } catch {
    realRoot = path.resolve(projectPath)
  }
  return annotateLevel(realRoot, '', nodes, [], false)
}
