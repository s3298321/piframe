/**
 * Live registry hook for discovered Pi + piframe extensions and their UI contributions
 * (`fileHandlers`, `workspaces`, `chatBlocks`).
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  PiframeChatBlockContribution,
  PiframeExtensionDescriptor,
  PiframeFileHandlerContribution,
  PiframeWorkspaceContribution
} from '@shared/types'

export interface ExtensionRegistryState {
  extensions: PiframeExtensionDescriptor[]
  loading: boolean
  workspaces: PiframeWorkspaceContribution[]
  findFileHandler: (relPath: string | null) => PiframeFileHandlerContribution | null
  findWorkspace: (workspaceId: string) => PiframeWorkspaceContribution | null
  findChatBlockForTool: (toolName: string) => PiframeChatBlockContribution | null
  findChatBlockForCustomType: (customType: string) => PiframeChatBlockContribution | null
  findChatBlockForRequest: (requestType: string) => PiframeChatBlockContribution | null
  refresh: () => Promise<void>
}

function fileExtensionWithDot(relPath: string): string {
  const slashIdx = relPath.lastIndexOf('/')
  const base = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) return ''
  return base.slice(dotIdx).toLowerCase()
}

export function useExtensions(vaultPath: string | null): ExtensionRegistryState {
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

  const fileHandlerMap = useMemo(() => {
    const map = new Map<string, PiframeFileHandlerContribution>()
    for (const ext of extensions) {
      for (const fh of ext.fileHandlers) {
        for (const extWithDot of fh.extensions) {
          map.set(extWithDot.toLowerCase(), fh)
        }
      }
    }
    return map
  }, [extensions])

  const chatBlocks = useMemo<PiframeChatBlockContribution[]>(() => {
    const all: PiframeChatBlockContribution[] = []
    for (const ext of extensions) {
      all.push(...ext.chatBlocks)
    }
    return all
  }, [extensions])

  const findFileHandler = useCallback(
    (relPath: string | null): PiframeFileHandlerContribution | null => {
      if (!relPath) return null
      const ext = fileExtensionWithDot(relPath)
      if (!ext) return null
      return fileHandlerMap.get(ext) ?? null
    },
    [fileHandlerMap]
  )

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
    findFileHandler,
    findWorkspace,
    findChatBlockForTool,
    findChatBlockForCustomType,
    findChatBlockForRequest,
    refresh
  }
}
