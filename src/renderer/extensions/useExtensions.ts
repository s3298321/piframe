/**
 * Live registry hook for discovered Pi + piframe extensions and their UI contributions
 * (`fileHandlers`, `workspaces`, `chatBlocks`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createFileHandlerLookup,
  createFileHandlerResolver,
  type FileHandlerResolution
} from '@shared/file-handlers'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  type PiframeChatBlockContribution,
  type PiframeExtensionDescriptor,
  type PiframeFileHandlerContribution,
  type PiframeSettingsTabContribution,
  type PiframeTitleBarItemContribution,
  type PiframeWorkspaceContribution
} from '@shared/types'

const RESERVED_SETTINGS_TAB_IDS = new Set<string>(BUILTIN_SETTINGS_TAB_IDS)

export function collectSortedExtensionSettingsTabs(
  extensions: readonly PiframeExtensionDescriptor[]
): PiframeSettingsTabContribution[] {
  const all: PiframeSettingsTabContribution[] = []
  const seenKeys = new Set<string>()
  for (const ext of extensions) {
    if (ext.enabled === false) continue
    for (const tab of ext.settingsTabs ?? []) {
      if (RESERVED_SETTINGS_TAB_IDS.has(tab.id)) continue
      if (seenKeys.has(tab.tabKey)) continue
      seenKeys.add(tab.tabKey)
      all.push(tab)
    }
  }
  return all.sort((a, b) => {
    const byLabel = a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    if (byLabel !== 0) return byLabel
    return a.tabKey.localeCompare(b.tabKey)
  })
}

export function collectSortedTitleBarItems(
  extensions: readonly PiframeExtensionDescriptor[]
): PiframeTitleBarItemContribution[] {
  const all: PiframeTitleBarItemContribution[] = []
  const seenKeys = new Set<string>()
  for (const ext of extensions) {
    if (ext.enabled === false) continue
    for (const item of ext.titleBarItems ?? []) {
      if (seenKeys.has(item.itemKey)) continue
      seenKeys.add(item.itemKey)
      all.push(item)
    }
  }
  return all.sort((a, b) => {
    const orderDiff = (a.order ?? 100) - (b.order ?? 100)
    if (orderDiff !== 0) return orderDiff
    const byLabel = a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    if (byLabel !== 0) return byLabel
    return a.itemKey.localeCompare(b.itemKey)
  })
}

export { createFileHandlerLookup, createFileHandlerResolver }

export interface ExtensionRegistryState {
  extensions: PiframeExtensionDescriptor[]
  loading: boolean
  workspaces: PiframeWorkspaceContribution[]
  settingsTabs: PiframeSettingsTabContribution[]
  titleBarItems: PiframeTitleBarItemContribution[]
  findFileHandler: (
    relPath: string | null,
    fileOverride?: string | null
  ) => PiframeFileHandlerContribution | null
  findFileHandlers: (relPath: string | null, fileOverride?: string | null) => FileHandlerResolution
  findWorkspace: (workspaceId: string) => PiframeWorkspaceContribution | null
  findSettingsTab: (tabKey: string) => PiframeSettingsTabContribution | null
  findChatBlockForTool: (toolName: string) => PiframeChatBlockContribution | null
  findChatBlockForCustomType: (customType: string) => PiframeChatBlockContribution | null
  findChatBlockForRequest: (requestType: string) => PiframeChatBlockContribution | null
  refresh: () => Promise<void>
}

export function useExtensions(
  projectPath: string | null,
  fileHandlerOverrides?: Record<string, string>,
  initialExtensions?: PiframeExtensionDescriptor[]
): ExtensionRegistryState {
  const hasInitialExtensions = initialExtensions !== undefined
  const [extensions, setExtensions] = useState<PiframeExtensionDescriptor[]>(
    () => initialExtensions ?? []
  )
  const [loading, setLoading] = useState(!hasInitialExtensions)
  const skipInitialFetchRef = useRef(hasInitialExtensions)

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
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false
      return
    }
    setLoading(true)
    void refresh()
  }, [projectPath, refresh])

  useEffect(() => {
    const off = window.piframe.pi.onEvent((event) => {
      if (event.type === 'extensions_changed') {
        setExtensions(event.extensions)
        setLoading(false)
      }
    })
    return off
  }, [])

  const activeExtensions = useMemo(
    () => extensions.filter((ext) => ext.enabled !== false),
    [extensions]
  )

  const workspaces = useMemo<PiframeWorkspaceContribution[]>(() => {
    const all: PiframeWorkspaceContribution[] = []
    for (const ext of activeExtensions) {
      all.push(...ext.workspaces)
    }
    return all.sort((a, b) => {
      const orderDiff = (a.order ?? 100) - (b.order ?? 100)
      if (orderDiff !== 0) return orderDiff
      return a.label.localeCompare(b.label)
    })
  }, [activeExtensions])

  const fileHandlerLookup = useMemo(
    () => createFileHandlerLookup(activeExtensions, fileHandlerOverrides),
    [activeExtensions, fileHandlerOverrides]
  )

  const chatBlocks = useMemo<PiframeChatBlockContribution[]>(() => {
    const all: PiframeChatBlockContribution[] = []
    for (const ext of activeExtensions) {
      all.push(...ext.chatBlocks)
    }
    return all
  }, [activeExtensions])

  const settingsTabs = useMemo<PiframeSettingsTabContribution[]>(
    () => collectSortedExtensionSettingsTabs(extensions),
    [extensions]
  )

  const titleBarItems = useMemo<PiframeTitleBarItemContribution[]>(
    () => collectSortedTitleBarItems(extensions),
    [extensions]
  )

  const findWorkspace = useCallback(
    (workspaceId: string): PiframeWorkspaceContribution | null =>
      workspaces.find((ws) => ws.id === workspaceId) ?? null,
    [workspaces]
  )

  const findSettingsTab = useCallback(
    (tabKey: string): PiframeSettingsTabContribution | null =>
      settingsTabs.find((t) => t.tabKey === tabKey) ?? null,
    [settingsTabs]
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
    settingsTabs,
    titleBarItems,
    findFileHandler: fileHandlerLookup.findFileHandler,
    findFileHandlers: fileHandlerLookup.findFileHandlers,
    findWorkspace,
    findSettingsTab,
    findChatBlockForTool,
    findChatBlockForCustomType,
    findChatBlockForRequest,
    refresh
  }
}
