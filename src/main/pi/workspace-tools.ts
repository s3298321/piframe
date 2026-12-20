/**
 * Workspace-awareness custom tools registered via pi's native ToolDefinition API.
 * Every tool strictly enforces ContextScope so private/excluded file names and paths NEVER leak.
 */

import { basename } from 'node:path'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { type Static, Type } from 'typebox'
import type { VaultAccessPort } from './types'

const emptyParams = Type.Object({})

const navHistoryParams = Type.Object({
  limit: Type.Optional(
    Type.Number({
      description: 'Maximum number of recent in-context navigation entries to return (default: 20, max: 100).'
    })
  )
})

type NavHistoryInput = Static<typeof navHistoryParams>

export function createWorkspaceTools(vault: VaultAccessPort): ToolDefinition<any, any>[] {
  const getActiveFileTool: ToolDefinition<typeof emptyParams, { inContext: boolean; path?: string }> = {
    name: 'get_active_file',
    label: 'Get Active File',
    description:
      'Returns the file currently open in the user workspace, ONLY if that file is explicitly included in AI context. Returns { inContext: false } if no file is open or if the open file is private/excluded.',
    promptSnippet: 'Inspect which in-context file the user currently has open',
    parameters: emptyParams,
    async execute() {
      const active = vault.getActiveFile()
      if (!active || !active.inContext || !vault.isPathInContext(active.path)) {
        const payload = {
          inContext: false,
          message: 'No in-context file is currently open.'
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          details: { inContext: false }
        }
      }

      const payload = {
        inContext: true,
        path: active.path,
        fileName: basename(active.path)
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        details: { inContext: true, path: active.path }
      }
    }
  }

  const getNavigationHistoryTool: ToolDefinition<typeof navHistoryParams, { count: number }> = {
    name: 'get_navigation_history',
    label: 'Get Navigation History',
    description:
      'Returns recently opened files in the workspace, strictly filtered to files that are in AI context. Private/excluded files are completely omitted.',
    promptSnippet: 'Inspect recently opened in-context files',
    parameters: navHistoryParams,
    async execute(_toolCallId, params: NavHistoryInput) {
      const rawLimit = params.limit ?? 20
      const clampedLimit = Math.max(1, Math.min(100, Math.floor(rawLimit)))
      // Request extra rows before filtering so omitted private files do not starve the requested limit
      const rawEntries = vault.getNavigationHistory(Math.min(200, clampedLimit * 3))
      const allowed = rawEntries
        .filter((entry) => entry.inContext && vault.isPathInContext(entry.path))
        .slice(0, clampedLimit)
        .map((entry) => ({
          path: entry.path,
          openedAt: entry.openedAt
        }))

      const payload = {
        entries: allowed,
        count: allowed.length
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        details: { count: allowed.length }
      }
    }
  }

  const listContextScopeTool: ToolDefinition<typeof emptyParams, { totalFiles: number }> = {
    name: 'list_context_scope',
    label: 'List Context Scope',
    description:
      'Lists all vault files and folders currently added to AI context so you know the exact visible workspace scope.',
    promptSnippet: 'List all files and folders currently included in AI context',
    parameters: emptyParams,
    async execute() {
      const scope = vault.getContextScope()
      const files = scope.resolvedFiles.filter((filePath) => vault.isPathInContext(filePath))
      const payload = {
        entries: scope.entries.map((entry) => ({
          path: entry.path,
          kind: entry.kind,
          addedAt: entry.addedAt
        })),
        files,
        totalFiles: files.length
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        details: { totalFiles: files.length }
      }
    }
  }

  return [getActiveFileTool, getNavigationHistoryTool, listContextScopeTool]
}
