import type { Extension } from '@codemirror/state'
import { cpp } from '@codemirror/lang-cpp'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'

const LANGUAGE_BY_EXT: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  pyi: 'python',
  rs: 'rust',
  go: 'go',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'plaintext',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  txt: 'plaintext',
  log: 'plaintext',
  csv: 'csv',
  tsv: 'tsv'
}

const LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  '.gitignore': 'plaintext',
  '.gitattributes': 'plaintext',
  '.editorconfig': 'ini',
  '.env': 'plaintext',
  '.env.local': 'plaintext',
  '.env.example': 'plaintext',
  '.npmrc': 'ini',
  '.nvmrc': 'plaintext',
  '.prettierrc': 'json',
  '.eslintrc': 'json',
  license: 'plaintext',
  authors: 'plaintext',
  changelog: 'plaintext'
}

const LANGUAGE_LABELS: Record<string, string> = {
  plaintext: 'Plain Text',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  jsx: 'JSX',
  tsx: 'TSX',
  json: 'JSON',
  python: 'Python',
  c: 'C',
  cpp: 'C++',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  bash: 'Shell',
  sql: 'SQL',
  graphql: 'GraphQL',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  swift: 'Swift',
  ruby: 'Ruby',
  php: 'PHP',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  csv: 'CSV',
  tsv: 'TSV',
  markdown: 'Markdown'
}

const CODEMIRROR_MODES: Record<string, () => Extension> = {
  python,
  py: python,
  c: cpp,
  cpp,
  javascript: () => javascript(),
  js: () => javascript(),
  json: () => javascript(),
  typescript: () => javascript({ typescript: true }),
  ts: () => javascript({ typescript: true }),
  jsx: () => javascript({ jsx: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  html: () => html(),
  xml: () => html(),
  css: () => css(),
  scss: () => css(),
  less: () => css(),
  markdown: () => markdown({ base: markdownLanguage })
}

export function getFileBasename(filePath: string): string {
  const idx = filePath.lastIndexOf('/')
  return idx >= 0 ? filePath.slice(idx + 1) : filePath
}

/** Extracts lowercase extension without leading dot, or "" for extensionless/dotfiles. */
export function getFileExtension(filePath: string): string {
  const base = getFileBasename(filePath)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) return ''
  return base.slice(dotIdx + 1).toLowerCase()
}

/** Detects language identifier for a file path. */
export function detectLanguage(filePath: string): string {
  const lowerBase = getFileBasename(filePath).toLowerCase()
  const byName = LANGUAGE_BY_FILENAME[lowerBase]
  if (byName !== undefined) return byName
  const ext = getFileExtension(filePath)
  return LANGUAGE_BY_EXT[ext] ?? 'plaintext'
}

export function formatLanguageLabel(language: string): string {
  return LANGUAGE_LABELS[language.toLowerCase()] ?? language.toUpperCase()
}

export function createLanguageExtension(language: string): Extension | null {
  const factory = CODEMIRROR_MODES[language.toLowerCase()]
  return factory ? factory() : null
}
