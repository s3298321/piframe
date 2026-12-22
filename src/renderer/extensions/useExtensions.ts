/**
 * Live registry hook for discovered Pi + piframe extensions and their UI contributions
 * (`fileHandlers`, `workspaces`, `chatBlocks`).
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createFileHandlerLookup,
  createFileHandlerResolver,
  type FileHandlerResolution
} from '@shared/file-handlers'
import type {
  PiframeChatBlockContribution,
  PiframeExtensionDescriptor,
  PiframeFileHandlerContribution,
  PiframeWorkspaceContribution
} from '@shared/types'

export { createFileHandlerLookup, createFileHandlerResolver }

export interface ExtensionRegistryState {
  extensions: PiframeExtensionDescriptor[]
  loading: boolean
  workspaces: PiframeWorkspaceContribution[]
  findFileHandler: (
    relPath: string | null,
    fileOverride?: string | null
  ) => PiframeFileHandlerContribution | null
  findFileHandlers: (relPath: string | null, fileOverride?: string | null) => FileHandlerResolution
  findWorkspace: (workspaceId: string) => PiframeWorkspaceContribution | null
  findChatBlockForTool: (toolName: string) => PiframeChatBlockContribution | null
  findChatBlockForCustomType: (customType: string) => PiframeChatBlockContribution | null
  findChatBlockForRequest: (requestType: string) => PiframeChatBlockContribution | null
  refresh: () => Promise<void>
}

export function useExtensions(
  vaultPath: string | null,
  fileHandlerOverrides?: Record<string, string>
): ExtensionRegistryState {
  const [extensions, setExtensions] = useState<PiframeExtensionDescriptor[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const list = await window.piframe.extensions.list()
      setExtensions(list)
    } catch {
      setExtensions([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    void refresh()
  }, [vaultPath, refresh])

  useEffect(() => {
    const off = window.piframe.pi.onEvent((event) => {
      if (event.type === 'extensions_changed') {
        setExtensions(event.extensions)
        setLoading(false)
      }
    })
    return off
  }, [])

  const workspaces = useMemo<PiframeWorkspaceContribution[]>(() => {
    const all: PiframeWorkspaceContribution[] = []
    for (const ext of extensions) {
      all.push(...ext.workspaces)
    }
    return all.sort((a, b) => {
      const orderDiff = (a.order ?? 100) - (b.order ?? 100)
      if (orderDiff !== 0) return orderDiff
      return a.label.localeCompare(b.label)
    })
  }, [extensions])

  const fileHandlerLookup = useMemo(
    () => createFileHandlerLookup(extensions, fileHandlerOverrides),
    [extensions, fileHandlerOverrides]
  )

  const chatBlocks = useMemo<PiframeChatBlockContribution[]>(() => {
    const all: PiframeChatBlockContribution[] = []
    for (const ext of extensions) {
      all.push(...ext.chatBlocks)
    }
    return all
  }, [extensions])

  const findWorkspace = useCallback(
    (workspaceId: string): PiframeWorkspaceContribution | null =>
      workspaces.find((ws) => ws.id === workspaceId) ?? null,
    [workspaces]
  )

  const findChatBlockForTool = useCallback(
    (toolName: string): PiframeChatBlockContribution | null =>
      chatBlocks.find((cb) => cb.toolNames?.includes(toolName)) ?? null,
    [chatBlocks]
  )

  const findChatBlockForCustomType = useCallback(
    (customType: string): PiframeChatBlockContribution | null =>
      chatBlocks.find((cb) => cb.customTypes?.includes(customType)) ?? null,
    [chatBlocks]
  )

  const findChatBlockForRequest = useCallback(
    (requestType: string): PiframeChatBlockContribution | null =>
      chatBlocks.find((cb) => cb.requestTypes?.includes(requestType)) ?? null,
    [chatBlocks]
  )

  return {
    extensions,
    loading,
    workspaces,
    findFileHandler: fileHandlerLookup.findFileHandler,
    findFileHandlers: fileHandlerLookup.findFileHandlers,
    findWorkspace,
    findChatBlockForTool,
    findChatBlockForCustomType,
    findChatBlockForRequest,
    refresh
  }
}
