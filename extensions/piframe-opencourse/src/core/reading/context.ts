/**
 * Spoiler-free flattening of lessons and projects for AI reading tools.
 *
 * CRITICAL INVARIANT: Quiz `correct` flags / `answers` / `explanation` and
 * Exercise `solution` / `tests` / `expected_output` are NEVER included.
 */
import type { Block, Lesson, ProjectModule } from '../../shared/types'

export const MAX_CONTEXT_CHARS = 24_000
const ELIDED = '\n\n[…truncated…]'

function blockText(block: Block): string | null {
  switch (block.type) {
    case 'python-cell':
      return `[Python cell]\n\n\`\`\`python\n${block.content}\n\`\`\``
    case 'latex':
      return `[LaTeX formula] ${block.content}`
    case 'markdown':
      return block.content
    case 'image':
      return block.caption || block.alt ? `[Image: ${block.caption ?? block.alt}]` : '[Image]'
    case 'video':
      return block.caption ? `[Video: ${block.caption}]` : '[Video]'
    case 'visualization':
      return `[Interactive visualization${block.title ? `: ${block.title}` : ''} — running in a sandboxed frame; you cannot inspect its DOM.]`
    case 'quiz': {
      const options = (block.options ?? []).map((o) => `- ${o.text}`)
      return [`[Quiz question] ${block.question}`, ...options].join('\n')
    }
    case 'exercise': {
      const parts = [`[Exercise: ${block.title}]`, block.prompt]
      if (block.starter_code) {
        parts.push(`Starter code:\n\`\`\`\n${block.starter_code}\n\`\`\``)
      }
      parts.push(`Verification instructions: ${block.verification_instructions}`)
      if (block.hints?.length) {
        parts.push(`Hints:\n${block.hints.map((h) => `- ${h}`).join('\n')}`)
      }
      return parts.join('\n\n')
    }
  }
}

export function lessonContextText(
  courseTitle: string,
  moduleTitle: string,
  lesson: Omit<Lesson, 'flashcards'>,
  subject?: string,
  maxChars = MAX_CONTEXT_CHARS
): string {
  const head = [
    `Course: ${courseTitle}${subject ? ` (${subject})` : ''}`,
    `Module: ${moduleTitle}`,
    `Lesson: ${lesson.title}`
  ]
  if (lesson.objectives?.length) {
    head.push('', 'Objectives:', ...lesson.objectives.map((o) => `- ${o}`))
  }

  const body = lesson.blocks
    .map(blockText)
    .filter((t): t is string => t !== null && t.trim() !== '')
    .join('\n\n')

  const full = `${head.join('\n')}\n\n--- Lesson content ---\n\n${body}`
  if (full.length <= maxChars) return full
  return full.slice(0, maxChars - ELIDED.length) + ELIDED
}

export function projectContextText(courseTitle: string, mod: ProjectModule): string {
  const p = mod.project
  const parts = [
    `Course: ${courseTitle}`,
    `Project: ${mod.title}`,
    '',
    p.definition
  ]
  if (p.objectives?.length) {
    parts.push('', 'Objectives:', ...p.objectives.map((o) => `- ${o}`))
  }
  if (p.requirements.length) {
    parts.push('', 'Requirements:', ...p.requirements.map((r) => `- [${r.id}] ${r.description}`))
  }
  if (p.deliverables.length) {
    parts.push('', 'Deliverables:')
    for (const d of p.deliverables) {
      parts.push(`- ${d.title} (${d.id}): ${d.description}`)
      if (d.paths?.length) parts.push(`  Paths: ${d.paths.join(', ')}`)
      for (const c of d.acceptance_criteria) {
        parts.push(`  - Acceptance criterion: ${c}`)
      }
    }
  }
  return parts.join('\n')
}
