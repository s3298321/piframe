/**
 * Standard Pi extension entry for `piframe-memory`.
 *
 * Gives Pi and piframe chat sessions a structured, human-editable plaintext memory
 * store (user dossier, ongoing projects, general knowledge base, and notable events)
 * via six tools, a cache-friendly `before_agent_start` system prompt section, and
 * the `/memory` slash command.
 *
 * Strictly follows Pi's installation scope:
 * - Global (`user`) scope        -> `<agentDir>/piframe-extension-data/piframe-memory/`
 * - Vault/project (`project`) scope -> `<cwd>/.pi/piframe-extension-data/piframe-memory/`
 */

import { buildMemorySystemPromptSection } from './src/prompt'
import { type ResolveMemoryLocationOptions } from './src/scope'
import { listMemories } from './src/store'
import {
  createLocationResolver,
  createMemoryCommandHandler,
  createMemoryDeleteTool,
  createMemoryEditTool,
  createMemoryListTool,
  createMemoryReadTool,
  createMemorySearchTool,
  createMemoryWriteTool,
  getMemoryCommandCompletions,
  type MemoryToolRuntimeOptions
} from './src/tools'
import {
  MEMORY_PROMPT_SECTION_NAME,
  type PiBeforeAgentStartEvent,
  type PiExtensionAPI,
  type PiExtensionContext
} from './src/types'

export * from './src/frontmatter'
export * from './src/prompt'
export * from './src/scope'
export * from './src/store'
export * from './src/tools'
export * from './src/types'

export function createPiframeMemoryExtension(
  options?: MemoryToolRuntimeOptions & ResolveMemoryLocationOptions
): (pi: PiExtensionAPI) => void {
  return function piframeMemoryExtension(pi: PiExtensionAPI): void {
    const resolveLocation = createLocationResolver(pi, options)

    if (typeof pi?.registerTool === 'function') {
      pi.registerTool(createMemoryListTool(resolveLocation))
      pi.registerTool(createMemoryReadTool(resolveLocation))
      pi.registerTool(createMemorySearchTool(resolveLocation))
      pi.registerTool(createMemoryWriteTool(resolveLocation, options))
      pi.registerTool(createMemoryEditTool(resolveLocation, options))
      pi.registerTool(createMemoryDeleteTool(resolveLocation))
    }

    if (typeof pi?.on === 'function') {
      pi.on(
        'before_agent_start',
        (event: PiBeforeAgentStartEvent, ctx: PiExtensionContext) => {
          if (!event?.systemPromptOptions) return
          const location = resolveLocation(ctx)
          const allEntries = listMemories(location.rootDir, { includeArchived: true })
          const sectionText = buildMemorySystemPromptSection(location, allEntries)
          if (!event.systemPromptOptions.sections) {
            event.systemPromptOptions.sections = {}
          }
          event.systemPromptOptions.sections[MEMORY_PROMPT_SECTION_NAME] = sectionText
        }
      )
    }

    if (typeof pi?.registerCommand === 'function') {
      pi.registerCommand('memory', {
        description: 'Inspect active piframe-memory scope, storage path, and stored entries',
        getArgumentCompletions: getMemoryCommandCompletions,
        handler: createMemoryCommandHandler(resolveLocation)
      })
    }
  }
}

export default function piframeMemoryExtension(pi: PiExtensionAPI): void {
  createPiframeMemoryExtension()(pi)
}
