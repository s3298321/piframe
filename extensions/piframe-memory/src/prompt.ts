/**
 * System prompt section builder for `piframe-memory`.
 *
 * Produces deterministic, cache-friendly content for Pi's `before_agent_start`
 * `systemPromptOptions.sections.piframe_memory` section: concise behavioral protocol
 * plus a compact live index of active memory entries.
 */

import {
  MAX_INDEX_ENTRIES,
  MEMORY_CATEGORIES,
  type MemoryCategory,
  type MemoryIndexEntry,
  type ResolvedMemoryLocation
} from './types'

function formatShortDate(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  return match?.[1] ?? iso
}

function formatIndexLine(entry: MemoryIndexEntry): string {
  const datePart = formatShortDate(entry.metadata.updated)
  const tagsPart =
    entry.metadata.tags.length > 0 ? ` [${entry.metadata.tags.join(', ')}]` : ''
  return `- ${entry.id} — ${entry.metadata.title} (updated ${datePart})${tagsPart}: ${entry.metadata.summary}`
}

export function buildMemorySystemPromptSection(
  location: ResolvedMemoryLocation,
  allEntries: MemoryIndexEntry[]
): string {
  const scopeLabel = location.scope === 'project' ? 'project/vault' : 'global'
  const scopeGuidance =
    location.scope === 'project'
      ? 'This memory store is scoped to the current project/vault only. Record context, projects, discoveries, and user preferences relevant to this workspace.'
      : 'This memory store is globally scoped across sessions and workspaces. Keep entries clearly named and contextualized so they remain useful across different projects.'

  const activeEntries = allEntries.filter((e) => e.metadata.status === 'active')
  const inactiveCount = allEntries.length - activeEntries.length

  const lines: string[] = [
    `Persistent plaintext memory is enabled (scope: ${scopeLabel}). ${scopeGuidance}`,
    '',
    'Memory protocol:',
    '- Check the index below before assuming context. Use `memory_read` to inspect relevant entries or `memory_search` to look up details and archived notes.',
    '- Proactively and quietly save durable, high-signal information learned while working with the user across four categories: `user` (dossier: background, preferences, working style, tools, communication habits), `projects` (ongoing/past project goals, architecture, status, key decisions, open threads), `knowledge` (discovered facts, conventions, troubleshooting findings, domain learnings), and `events` (notable milestones, decisions with rationale, incidents).',
    '- Prefer updating an existing entry (`memory_edit` for targeted changes or `memory_write` with `mode: "append"`/`"replace"`) over creating duplicate entries. Keep each entry focused, factual, and paired with a crisp one-line `summary`.',
    '- Archive (`status: "archived"` via `memory_edit`) or delete (`memory_delete`) entries when information becomes obsolete or superseded.',
    '- Never store secrets, passwords, API keys, tokens, or ephemeral one-off scratch noise.',
    '- Always access memory through `memory_*` tools rather than raw file/shell tools so frontmatter and timestamps stay consistent.'
  ]

  if (activeEntries.length === 0) {
    const inactiveNote =
      inactiveCount > 0
        ? ` (${inactiveCount} archived/superseded ${inactiveCount === 1 ? 'entry' : 'entries'} available via memory_list/memory_search with includeArchived: true)`
        : ''
    lines.push(
      '',
      `Memory index (scope: ${scopeLabel}, 0 active entries${inactiveNote}).`
    )
    return lines.join('\n')
  }

  const visibleEntries = activeEntries.slice(0, MAX_INDEX_ENTRIES)
  const omittedCount = activeEntries.length - visibleEntries.length

  const countParts = [
    `${activeEntries.length} active ${activeEntries.length === 1 ? 'entry' : 'entries'}`
  ]
  if (inactiveCount > 0) {
    countParts.push(`${inactiveCount} archived/superseded`)
  }
  lines.push('', `Memory index (scope: ${scopeLabel}, ${countParts.join(', ')}):`)

  const grouped = new Map<MemoryCategory, MemoryIndexEntry[]>()
  for (const cat of MEMORY_CATEGORIES) {
    grouped.set(cat, [])
  }
  for (const entry of visibleEntries) {
    grouped.get(entry.metadata.category)?.push(entry)
  }

  for (const cat of MEMORY_CATEGORIES) {
    const group = grouped.get(cat) ?? []
    if (group.length === 0) continue
    lines.push('', `[${cat}]`)
    for (const entry of group) {
      lines.push(formatIndexLine(entry))
    }
  }

  if (omittedCount > 0) {
    lines.push(
      '',
      `... and ${omittedCount} more active ${omittedCount === 1 ? 'entry' : 'entries'} not shown above. Use memory_list or memory_search to inspect them.`
    )
  }
  if (inactiveCount > 0) {
    lines.push(
      `Archived/superseded entries (${inactiveCount}) are omitted from this index; pass includeArchived: true to memory_list or memory_search to query them.`
    )
  }

  return lines.join('\n')
}
