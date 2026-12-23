import { createHighlighterCore, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import python from 'shiki/langs/python.mjs'
import bash from 'shiki/langs/bash.mjs'
import json from 'shiki/langs/json.mjs'
import c from 'shiki/langs/c.mjs'
import cpp from 'shiki/langs/cpp.mjs'
import javascript from 'shiki/langs/javascript.mjs'
import typescript from 'shiki/langs/typescript.mjs'
import sql from 'shiki/langs/sql.mjs'
import yaml from 'shiki/langs/yaml.mjs'
import diff from 'shiki/langs/diff.mjs'
import html from 'shiki/langs/html.mjs'
import css from 'shiki/langs/css.mjs'
import markdown from 'shiki/langs/markdown.mjs'
import githubLight from 'shiki/themes/github-light.mjs'
import githubDark from 'shiki/themes/github-dark.mjs'

const LANG_ALIASES: Record<string, string> = {
  python: 'python',
  py: 'python',
  python3: 'python',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  json: 'json',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  javascript: 'javascript',
  js: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  diff: 'diff',
  html: 'html',
  css: 'css',
  markdown: 'markdown',
  md: 'markdown'
}

let highlighterPromise: Promise<HighlighterCore> | null = null

export function loadCodeHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= createHighlighterCore({
    themes: [githubLight, githubDark],
    langs: [python, bash, json, c, cpp, javascript, typescript, sql, yaml, diff, html, css, markdown],
    engine: createJavaScriptRegexEngine()
  })
  return highlighterPromise
}

export function resolveCodeLanguage(language: string): string | undefined {
  return LANG_ALIASES[language.trim().toLowerCase()]
}

export async function highlightCodeBlocks(container: HTMLElement): Promise<void> {
  const blocks = Array.from(container.querySelectorAll<HTMLElement>('pre > code'))
  const pending: Array<{ pre: HTMLElement; code: string; lang: string }> = []

  for (const codeEl of blocks) {
    const pre = codeEl.parentElement
    if (!pre || pre.dataset.shikiHighlighted === 'true' || pre.classList.contains('shiki')) continue
    const langClass = Array.from(codeEl.classList).find((cls) => cls.startsWith('language-'))
    const rawLang = langClass ? langClass.slice('language-'.length) : ''
    const resolved = resolveCodeLanguage(rawLang)
    if (!resolved) continue
    pending.push({ pre, code: codeEl.textContent ?? '', lang: resolved })
  }

  if (!pending.length) return
  const highlighter = await loadCodeHighlighter()

  for (const item of pending) {
    if (!item.pre.isConnected || item.pre.dataset.shikiHighlighted === 'true') continue
    try {
      const htmlString = highlighter.codeToHtml(item.code.replace(/\n$/, ''), {
        lang: item.lang,
        themes: { light: 'github-light', dark: 'github-dark' },
        defaultColor: false
      })
      const template = container.ownerDocument.createElement('template')
      template.innerHTML = htmlString
      const nextPre = template.content.firstElementChild as HTMLElement | null
      if (nextPre) {
        nextPre.dataset.shikiHighlighted = 'true'
        item.pre.replaceWith(nextPre)
      }
    } catch {
      item.pre.dataset.shikiHighlighted = 'true'
    }
  }
}
