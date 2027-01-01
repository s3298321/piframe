import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type JSX,
  type MouseEvent as ReactMouseEvent
} from 'react'
import type {
  FileTreeContextAction,
  PiframeFileHandlerContribution,
  ProjectInfo,
  ProjectTreeNode
} from '@shared/types'
import { IconButton } from '@piframe/ui/react'
import { Icon, isActionIcon, type ActionIcon } from '../components/ActionButton'
import Menu, { ContextMenu, type MenuItem } from '../components/Menu'
import Tooltip from '../components/Tooltip'

export interface FileTreeSidebarProps {
  project: ProjectInfo
  recentProjects: ProjectInfo[]
  tree: ProjectTreeNode[]
  showHiddenFiles?: boolean
  expandedFolders?: string[]
  onExpandedFoldersChange?: (expandedFolders: string[]) => void
  activeFilePath: string | null
  width: number
  busy?: boolean
  onWidthChange: (width: number) => void
  onSelectFile: (relPath: string) => void
  onCreateFile: (parentRelPath: string, name: string) => Promise<void>
  onCreateFolder: (parentRelPath: string, name: string) => Promise<void>
  onRename: (relPath: string, newName: string) => Promise<void>
  onDuplicate?: (relPath: string) => Promise<ProjectTreeNode | null>
  onDuplicateMany?: (relPaths: string[]) => Promise<ProjectTreeNode[]>
  onCopyEntries?: (sourceRelPaths: string[], targetFolderRelPath: string) => Promise<ProjectTreeNode[]>
  pendingRename?: { path: string; afterPath?: string; initialName?: string } | null
  onPendingRenameConsumed?: () => void
  onDelete: (node: ProjectTreeNode) => void
  onDeleteMany?: (nodes: ProjectTreeNode[]) => void
  onMove: (sourceRelPath: string, targetFolderRelPath: string) => Promise<void>
  onMoveMany?: (sourceRelPaths: string[], targetFolderRelPath: string) => Promise<void>
  onRevealInFinder: (relPath: string) => void
  onImportDropped: (targetFolderRelPath: string, files: File[]) => Promise<void>
  onPickProject: () => void
  onSelectProject: (projectPath: string) => void
  /** Returns all matching file handlers for a file path; used to show "Open with…" when >1 match. */
  getFileHandlers?: (relPath: string) => PiframeFileHandlerContribution[]
  /** Triggered when the user clicks "Open with…" in a file's context menu. */
  onOpenWith?: (node: ProjectTreeNode) => void
  /** Optional project-relative path to expand (if folder), select, and scroll into view. */
  revealPath?: string | null
  onRevealPathConsumed?: () => void
  /** Loads dynamic context-menu actions when right-clicking a single node. */
  onLoadNodeContextActions?: (node: ProjectTreeNode) => Promise<FileTreeContextAction[]>
  /** Triggered when clicking a file-layer contributed context action on a tree node. */
  onRunNodeContextAction?: (actionId: string, node: ProjectTreeNode) => void
  /** Triggered when running a file-layer context action across multiple selected nodes. */
  onRunBatchNodeContextAction?: (items: Array<{ actionId: string; node: ProjectTreeNode }>) => void
}

type DraggedEntry = { path: string; kind: 'file' | 'folder' }
type DropHint = { kind: 'folder'; path: string }

const MIN_SIDEBAR_WIDTH = 170
const MAX_SIDEBAR_WIDTH = 420

function parentOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx < 0 ? '' : relPath.slice(0, idx)
}

function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx < 0 ? relPath : relPath.slice(idx + 1)
}

function selectionEndForRename(initial: string, kind: 'file' | 'folder'): number {
  if (kind === 'folder') return initial.length
  const dotIdx = initial.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < initial.length - 1) {
    return dotIdx
  }
  return initial.length
}

function isWindowsProjectPath(projectPath: string): boolean {
  return /^[a-zA-Z]:\\/.test(projectPath) || projectPath.startsWith('\\\\')
}

export function formatNodeRelativePath(projectPath: string, relPath: string): string {
  const cleaned = relPath.replace(/^\/+|\/+$/g, '')
  if (!cleaned) return ''
  return isWindowsProjectPath(projectPath) ? cleaned.replaceAll('/', '\\') : cleaned
}

export function formatNodeAbsolutePath(projectPath: string, relPath: string): string {
  const win = isWindowsProjectPath(projectPath)
  const sep = win ? '\\' : '/'
  const trimmedRoot =
    projectPath === '/' || /^[a-zA-Z]:\\$/.test(projectPath)
      ? projectPath
      : projectPath.replace(/[\\/]+$/, '')
  const formattedRel = formatNodeRelativePath(projectPath, relPath)
  if (!formattedRel) return trimmedRoot
  return trimmedRoot.endsWith(sep)
    ? `${trimmedRoot}${formattedRel}`
    : `${trimmedRoot}${sep}${formattedRel}`
}

function copyTextToClipboardFallback(text: string): void {
  if (typeof document === 'undefined') return
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    document.execCommand('copy')
  } catch {
    // Best-effort clipboard fallback.
  } finally {
    textarea.remove()
  }
}

function copyTextToClipboard(text: string): void {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    void navigator.clipboard.writeText(text).catch(() => {
      copyTextToClipboardFallback(text)
    })
    return
  }
  copyTextToClipboardFallback(text)
}

function ancestorsAndSelf(folderPath: string): string[] {
  if (!folderPath) return []
  const parts = folderPath.split('/')
  const out: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    out.push(parts.slice(0, i + 1).join('/'))
  }
  return out
}

function hasDroppedFiles(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types?.includes('Files'))
}

function droppedFiles(event: DragEvent): File[] {
  return hasDroppedFiles(event) ? [...(event.dataTransfer.files ?? [])] : []
}

function fileIcon(node: ProjectTreeNode): ActionIcon {
  const ext = node.extension.toLowerCase()
  if (ext === 'md' || ext === 'markdown') return 'page'
  if (ext === 'pdf') return 'book'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'heic', 'avif', 'tif', 'tiff'].includes(ext)) return 'image'
  if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aiff'].includes(ext)) return 'audio'
  if (['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) return 'video'
  if (['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar'].includes(ext)) return 'archive'
  if (['csv', 'tsv', 'xls', 'xlsx', 'numbers'].includes(ext)) return 'table'
  if (
    [
      'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp', 'cc', 'hpp',
      'java', 'kt', 'swift', 'sh', 'bash', 'zsh', 'json', 'yaml', 'yml', 'toml', 'ini', 'html', 'htm',
      'css', 'scss', 'sql', 'xml', 'ipynb'
    ].includes(ext)
  ) {
    return 'fileCode'
  }
  if (['txt', 'text', 'rst', 'log', 'doc', 'docx', 'rtf', 'odt'].includes(ext)) return 'fileText'
  return 'file'
}

function displayLabel(node: ProjectTreeNode): string {
  return node.name
}

/** Removes nodes whose ancestor folder is also present in `nodes`. */
export function pruneSelectedDescendants(nodes: ProjectTreeNode[]): ProjectTreeNode[] {
  const folderPaths = new Set(nodes.filter((n) => n.kind === 'folder').map((n) => n.path))
  return nodes.filter((node) => {
    let cur = parentOf(node.path)
    while (cur) {
      if (folderPaths.has(cur)) return false
      cur = parentOf(cur)
    }
    return true
  })
}

function flattenVisibleNodes(
  nodes: ProjectTreeNode[],
  expandedSet: ReadonlySet<string>,
  draftParentFolder?: string | null,
  draftParentFile?: string | null
): ProjectTreeNode[] {
  const out: ProjectTreeNode[] = []
  for (const node of nodes) {
    out.push(node)
    if (
      node.kind === 'folder' &&
      node.children &&
      (expandedSet.has(node.path) ||
        draftParentFolder === node.path ||
        draftParentFile === node.path)
    ) {
      out.push(
        ...flattenVisibleNodes(node.children, expandedSet, draftParentFolder, draftParentFile)
      )
    }
  }
  return out
}

function indexAllNodes(nodes: ProjectTreeNode[], map: Map<string, ProjectTreeNode>): void {
  for (const node of nodes) {
    map.set(node.path, node)
    if (node.kind === 'folder' && node.children) {
      indexAllNodes(node.children, map)
    }
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Searches a project tree recursively by file/folder name only (case-insensitive). */
export function searchProjectTreeNodes(nodes: ProjectTreeNode[], query: string): ProjectTreeNode[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return []

  type ScoredMatch = {
    node: ProjectTreeNode
    tier: number
    index: number
    depth: number
  }

  const matches: ScoredMatch[] = []
  const visit = (list: ProjectTreeNode[], depth: number): void => {
    for (const node of list) {
      const nameLower = node.name.toLowerCase()
      const idx = nameLower.indexOf(normalized)
      if (idx >= 0) {
        const tier = nameLower === normalized ? 0 : idx === 0 ? 1 : 2
        matches.push({ node, tier, index: idx, depth })
      }
      if (node.kind === 'folder' && node.children) {
        visit(node.children, depth + 1)
      }
    }
  }
  visit(nodes, 0)

  matches.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    if (a.index !== b.index) return a.index - b.index
    if (a.depth !== b.depth) return a.depth - b.depth
    const byName = a.node.name.localeCompare(b.node.name, undefined, { sensitivity: 'base' })
    if (byName !== 0) return byName
    return a.node.path.localeCompare(b.node.path)
  })

  return matches.map((m) => m.node)
}

/** Recursively filters out dotfiles and dot-directories when `showHiddenFiles` is false. */
export function filterHiddenTreeNodes(
  nodes: ProjectTreeNode[],
  showHiddenFiles: boolean
): ProjectTreeNode[] {
  if (showHiddenFiles) return nodes
  const result: ProjectTreeNode[] = []
  for (const node of nodes) {
    if (node.name.startsWith('.')) continue
    if (node.kind === 'folder' && node.children) {
      result.push({
        ...node,
        children: filterHiddenTreeNodes(node.children, false)
      })
    } else {
      result.push(node)
    }
  }
  return result
}

function mergeContextActions(
  staticActions: readonly FileTreeContextAction[] | undefined,
  dynamicActions: readonly FileTreeContextAction[] | undefined
): FileTreeContextAction[] {
  const out: FileTreeContextAction[] = []
  const indexById = new Map<string, number>()
  for (const action of staticActions ?? []) {
    const existingIdx = indexById.get(action.id)
    if (existingIdx !== undefined) {
      out[existingIdx] = action
    } else {
      indexById.set(action.id, out.length)
      out.push(action)
    }
  }
  for (const action of dynamicActions ?? []) {
    const existingIdx = indexById.get(action.id)
    if (existingIdx !== undefined) {
      out[existingIdx] = action
    } else {
      indexById.set(action.id, out.length)
      out.push(action)
    }
  }
  return out
}

export default function FileTreeSidebar({
  project,
  recentProjects,
  tree,
  showHiddenFiles = false,
  expandedFolders,
  onExpandedFoldersChange,
  activeFilePath,
  width,
  busy = false,
  onWidthChange,
  onSelectFile,
  onCreateFile,
  onCreateFolder,
  onRename,
  onDuplicate,
  onDuplicateMany,
  onCopyEntries,
  pendingRename,
  onPendingRenameConsumed,
  onDelete,
  onDeleteMany,
  onMove,
  onMoveMany,
  onRevealInFinder,
  onImportDropped,
  onPickProject,
  onSelectProject,
  getFileHandlers,
  onOpenWith,
  revealPath,
  onRevealPathConsumed,
  onLoadNodeContextActions,
  onRunNodeContextAction,
  onRunBatchNodeContextAction
}: FileTreeSidebarProps): JSX.Element {
  const isControlled = expandedFolders !== undefined && onExpandedFoldersChange !== undefined
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState<string[]>(
    () => expandedFolders ?? []
  )
  const effectiveExpanded = isControlled ? expandedFolders : uncontrolledExpanded
  const expandedSet = useMemo(() => new Set(effectiveExpanded), [effectiveExpanded])
  const [selectedFolder, setSelectedFolder] = useState('')
  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null)
  const [copiedPaths, setCopiedPaths] = useState<string[]>([])
  const [draftFolder, setDraftFolder] = useState<{ parent: string } | null>(null)
  const [draftFile, setDraftFile] = useState<{ parent: string } | null>(null)
  const [renaming, setRenaming] = useState<{
    path: string
    afterPath?: string
    initialName?: string
  } | null>(null)
  const [dropHint, setDropHint] = useState<DropHint | null>(null)
  const [rootMenuPoint, setRootMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [pendingRevealPath, setPendingRevealPath] = useState<string | null>(null)
  const [dynamicContextActions, setDynamicContextActions] = useState<{
    path: string
    actions: FileTreeContextAction[]
  } | null>(null)
  const dynamicActionsReqIdRef = useRef(0)
  const closeRootMenu = useCallback((): void => setRootMenuPoint(null), [])
  const draggingRef = useRef<DraggedEntry[]>([])
  const sidebarRef = useRef<HTMLElement>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const treeNavRef = useRef<HTMLElement | null>(null)
  const visibleTree = useMemo(
    () => filterHiddenTreeNodes(tree, showHiddenFiles),
    [tree, showHiddenFiles]
  )
  const trimmedSearchQuery = searchQuery.trim()
  const showSearchResults = searchOpen && trimmedSearchQuery.length > 0
  const searchResults = useMemo(
    () => (trimmedSearchQuery ? searchProjectTreeNodes(visibleTree, trimmedSearchQuery) : []),
    [visibleTree, trimmedSearchQuery]
  )
  const allNodeMap = useMemo(() => {
    const map = new Map<string, ProjectTreeNode>()
    indexAllNodes(visibleTree, map)
    return map
  }, [visibleTree])
  const visibleFlatNodes = useMemo(
    () => flattenVisibleNodes(visibleTree, expandedSet, draftFolder?.parent, draftFile?.parent),
    [visibleTree, expandedSet, draftFolder?.parent, draftFile?.parent]
  )
  const visibleNodeMap = useMemo(() => {
    const map = new Map<string, ProjectTreeNode>()
    for (const node of visibleFlatNodes) map.set(node.path, node)
    return map
  }, [visibleFlatNodes])
  const selectedNodes = useMemo(
    () =>
      selectedPaths
        .map((p) => allNodeMap.get(p))
        .filter((n): n is ProjectTreeNode => n !== undefined),
    [selectedPaths, allNodeMap]
  )
  const selectedSet = useMemo(() => new Set(selectedNodes.map((n) => n.path)), [selectedNodes])
  const existingCopiedNodes = useMemo(
    () =>
      copiedPaths
        .map((p) => allNodeMap.get(p))
        .filter((n): n is ProjectTreeNode => n !== undefined),
    [copiedPaths, allNodeMap]
  )

  useEffect(() => {
    setSelectedPaths((prev) => {
      if (prev.length === 0) return prev
      const next = prev.filter((p) => allNodeMap.has(p))
      return next.length === prev.length ? prev : next
    })
  }, [allNodeMap])

  useEffect(() => {
    const input = searchInputRef.current
    if (!input) return
    if (searchOpen) {
      input.focus()
      const end = input.value.length
      try {
        input.setSelectionRange(end, end)
      } catch {
        // Ignore selection errors on unsupported input environments.
      }
    } else if (document.activeElement === input) {
      input.blur()
    }
  }, [searchOpen])

  useEffect(() => {
    if (!pendingRevealPath || showSearchResults) return
    if (!allNodeMap.has(pendingRevealPath)) {
      setPendingRevealPath(null)
      return
    }
    if (!visibleNodeMap.has(pendingRevealPath)) return
    const nav = treeNavRef.current
    if (!nav) return
    const rows = nav.querySelectorAll<HTMLElement>('.writing-tree-row[data-tree-path]')
    for (const row of rows) {
      if (row.dataset.treePath === pendingRevealPath) {
        row.scrollIntoView?.({
          block: 'nearest',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        })
        setPendingRevealPath(null)
        break
      }
    }
  }, [pendingRevealPath, visibleFlatNodes, visibleNodeMap, showSearchResults, allNodeMap])

  const clearSelection = useCallback((): void => {
    setSelectedPaths([])
    setSelectionAnchor(null)
  }, [])

  const commitExpanded = (next: string[]): void => {
    if (isControlled) {
      onExpandedFoldersChange(next)
    } else {
      setUncontrolledExpanded(next)
    }
  }

  const toggleFolder = (path: string): void => {
    const next = new Set(expandedSet)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    commitExpanded([...next])
  }

  const expandFolder = (path: string): void => {
    if (!path) return
    const required = ancestorsAndSelf(path)
    if (required.every((p) => expandedSet.has(p))) return
    const next = new Set(expandedSet)
    for (const p of required) next.add(p)
    commitExpanded([...next])
  }

  const startNewFile = (parent: string): void => {
    expandFolder(parent)
    setSelectedFolder(parent)
    setDraftFolder(null)
    setDraftFile({ parent })
  }

  const startNewFolder = (parent: string): void => {
    expandFolder(parent)
    setSelectedFolder(parent)
    setDraftFile(null)
    setDraftFolder({ parent })
  }

  const commitNewFile = (rawName: string): void => {
    const parent = draftFile?.parent ?? ''
    setDraftFile(null)
    const trimmed = rawName.trim()
    if (!trimmed) return
    void onCreateFile(parent, trimmed)
  }

  const commitNewFolder = (rawName: string): void => {
    const parent = draftFolder?.parent ?? ''
    setDraftFolder(null)
    const trimmed = rawName.trim()
    if (!trimmed) return
    void onCreateFolder(parent, trimmed)
  }

  const commitRename = (node: ProjectTreeNode, rawName: string): void => {
    setRenaming(null)
    const trimmed = rawName.trim()
    if (!trimmed || trimmed === node.name) return
    void onRename(node.path, trimmed)
  }

  const startDuplicate = async (node: ProjectTreeNode): Promise<void> => {
    if (!onDuplicate) return
    setDraftFolder(null)
    setDraftFile(null)
    const duplicated = await onDuplicate(node.path)
    if (!duplicated) return
    expandFolder(parentOf(duplicated.path))
    setRenaming({
      path: duplicated.path,
      afterPath: node.path,
      initialName: duplicated.name
    })
  }

  const startDuplicateMany = async (nodes: ProjectTreeNode[]): Promise<void> => {
    const targets = pruneSelectedDescendants(nodes)
    if (targets.length === 0) return
    if (targets.length === 1 && onDuplicate) {
      await startDuplicate(targets[0]!)
      return
    }
    setDraftFolder(null)
    setDraftFile(null)
    const paths = targets.map((n) => n.path)
    if (onDuplicateMany) {
      await onDuplicateMany(paths)
    } else if (onDuplicate) {
      for (const relPath of paths) {
        await onDuplicate(relPath)
      }
    }
    clearSelection()
  }

  const handleCopyNodes = (nodes: ProjectTreeNode[]): void => {
    const targets = pruneSelectedDescendants(nodes)
    if (targets.length === 0) return
    setCopiedPaths(targets.map((n) => n.path))
  }

  const canPasteInto = (targetFolder: string): boolean => {
    if (!onCopyEntries || existingCopiedNodes.length === 0) return false
    const targets = pruneSelectedDescendants(existingCopiedNodes)
    if (targets.length === 0) return false
    return targets.every((entry) => {
      if (
        entry.kind === 'folder' &&
        (targetFolder === entry.path || targetFolder.startsWith(`${entry.path}/`))
      ) {
        return false
      }
      return true
    })
  }

  const handlePasteInto = async (targetFolder: string): Promise<void> => {
    if (!onCopyEntries || !canPasteInto(targetFolder)) return
    const targets = pruneSelectedDescendants(existingCopiedNodes)
    if (targets.length === 0) return
    expandFolder(targetFolder)
    await onCopyEntries(
      targets.map((n) => n.path),
      targetFolder
    )
  }

  const handleDeleteNodes = (nodes: ProjectTreeNode[]): void => {
    const targets = pruneSelectedDescendants(nodes)
    if (targets.length === 0) return
    if (targets.length === 1) {
      onDelete(targets[0]!)
      return
    }
    if (onDeleteMany) {
      onDeleteMany(targets)
    } else {
      for (const target of targets) {
        onDelete(target)
      }
    }
  }

  const handleNodeClick = (event: ReactMouseEvent, node: ProjectTreeNode): void => {
    const isMod = event.metaKey || event.ctrlKey
    const isShift = event.shiftKey

    if (isShift) {
      event.preventDefault()
      const anchorPath =
        (selectionAnchor && visibleNodeMap.has(selectionAnchor) ? selectionAnchor : null) ??
        (selectedPaths.length > 0 && visibleNodeMap.has(selectedPaths[selectedPaths.length - 1]!)
          ? selectedPaths[selectedPaths.length - 1]!
          : null) ??
        (activeFilePath && visibleNodeMap.has(activeFilePath) ? activeFilePath : null) ??
        node.path
      const anchorIdx = visibleFlatNodes.findIndex((n) => n.path === anchorPath)
      const targetIdx = visibleFlatNodes.findIndex((n) => n.path === node.path)
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx)
        const end = Math.max(anchorIdx, targetIdx)
        const rangePaths = visibleFlatNodes.slice(start, end + 1).map((n) => n.path)
        if (isMod) {
          const merged = new Set(selectedPaths.filter((p) => visibleNodeMap.has(p)))
          for (const p of rangePaths) merged.add(p)
          setSelectedPaths([...merged])
        } else {
          setSelectedPaths(rangePaths)
        }
        if (!selectionAnchor) setSelectionAnchor(anchorPath)
      }
      return
    }

    if (isMod) {
      event.preventDefault()
      const next = new Set(selectedPaths.filter((p) => visibleNodeMap.has(p)))
      if (next.has(node.path)) {
        next.delete(node.path)
      } else {
        next.add(node.path)
      }
      setSelectedPaths([...next])
      setSelectionAnchor(node.path)
      return
    }

    // Plain click clears multi-selection and performs default open/toggle action
    setSelectedPaths([])
    setSelectionAnchor(node.path)
    if (node.kind === 'folder') {
      setSelectedFolder(node.path)
      toggleFolder(node.path)
    } else {
      setSelectedFolder(parentOf(node.path))
      onSelectFile(node.path)
    }
  }

  const handleNodeContextMenu = (node: ProjectTreeNode): void => {
    if (selectedSet.has(node.path) && selectedNodes.length > 1) {
      return
    }
    setSelectedPaths([])
    setSelectionAnchor(node.path)
    if (!onLoadNodeContextActions) return
    const reqId = ++dynamicActionsReqIdRef.current
    setDynamicContextActions((prev) => (prev && prev.path === node.path ? prev : null))
    void onLoadNodeContextActions(node)
      .then((actions) => {
        if (dynamicActionsReqIdRef.current !== reqId) return
        setDynamicContextActions({ path: node.path, actions: Array.isArray(actions) ? actions : [] })
      })
      .catch(() => {
        // Keep static contextActions if dynamic fetch fails.
      })
  }

  const handleSearchResultClick = (node: ProjectTreeNode): void => {
    const ancestorFolder = parentOf(node.path)
    if (ancestorFolder) {
      expandFolder(ancestorFolder)
    }
    if (node.kind === 'folder') {
      setSelectedPaths([node.path])
      setSelectionAnchor(node.path)
    } else {
      setSelectedPaths([])
      setSelectionAnchor(node.path)
      setSelectedFolder(ancestorFolder)
      onSelectFile(node.path)
    }
    setSearchOpen(false)
    setPendingRevealPath(node.path)
  }

  useEffect(() => {
    if (!pendingRename) return
    expandFolder(parentOf(pendingRename.path))
    setRenaming({
      path: pendingRename.path,
      ...(pendingRename.afterPath ? { afterPath: pendingRename.afterPath } : {}),
      ...(pendingRename.initialName ? { initialName: pendingRename.initialName } : {})
    })
    onPendingRenameConsumed?.()
  }, [pendingRename, onPendingRenameConsumed])

  useEffect(() => {
    if (!revealPath) return
    const target = allNodeMap.get(revealPath)
    if (target?.kind === 'folder') {
      expandFolder(revealPath)
      setSelectedFolder(revealPath)
    } else {
      const ancestor = parentOf(revealPath)
      if (ancestor) expandFolder(ancestor)
    }
    setSelectedPaths([revealPath])
    setSelectionAnchor(revealPath)
    setSearchOpen(false)
    setPendingRevealPath(revealPath)
    onRevealPathConsumed?.()
  }, [revealPath, onRevealPathConsumed])

  const startDrag = (event: DragEvent, entry: DraggedEntry): void => {
    const entries: DraggedEntry[] =
      selectedSet.has(entry.path) && selectedNodes.length > 1
        ? pruneSelectedDescendants(selectedNodes).map((n) => ({ path: n.path, kind: n.kind }))
        : [entry]
    event.dataTransfer.setData('text/x-piframe-entry', entries.map((e) => e.path).join('\n'))
    event.dataTransfer.effectAllowed = 'move'
    draggingRef.current = entries
  }

  const endDrag = (): void => {
    draggingRef.current = []
    setDropHint(null)
  }

  const canDropInto = (targetFolder: string): boolean => {
    const dragging = draggingRef.current
    if (dragging.length === 0) return false
    return dragging.every((entry) => {
      if (parentOf(entry.path) === targetFolder) return false
      if (
        entry.kind === 'folder' &&
        (targetFolder === entry.path || targetFolder.startsWith(`${entry.path}/`))
      ) {
        return false
      }
      return true
    })
  }

  const overFolder = (event: DragEvent, folder: string): void => {
    if (draggingRef.current.length === 0) {
      if (!hasDroppedFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
      setDropHint({ kind: 'folder', path: folder })
      return
    }
    if (!canDropInto(folder)) {
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDropHint({ kind: 'folder', path: folder })
  }

  const dropOnFolder = (event: DragEvent, folder: string): void => {
    if (draggingRef.current.length === 0) {
      const files = droppedFiles(event)
      if (!files.length) return
      event.preventDefault()
      event.stopPropagation()
      setDropHint(null)
      expandFolder(folder)
      void onImportDropped(folder, files)
      return
    }
    if (!canDropInto(folder)) {
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const sources = draggingRef.current.map((e) => e.path)
    endDrag()
    expandFolder(folder)
    if (sources.length === 1) {
      void onMove(sources[0]!, folder)
    } else if (onMoveMany) {
      void onMoveMany(sources, folder)
      clearSelection()
    } else {
      void (async () => {
        for (const source of sources) {
          await onMove(source, folder)
        }
      })()
      clearSelection()
    }
  }

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const startX = event.clientX
      const renderedWidth = sidebarRef.current?.getBoundingClientRect().width ?? 0
      const startWidth = renderedWidth > 0 ? renderedWidth : width
      const onMovePointer = (move: PointerEvent): void => {
        const nextWidth = Math.round(startWidth + (move.clientX - startX))
        const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, nextWidth))
        onWidthChange(clamped)
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMovePointer)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }
      window.addEventListener('pointermove', onMovePointer)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [onWidthChange, width]
  )

  const projectMenuItems: MenuItem[] = [
    ...recentProjects.map((item) => ({
      id: `project:${item.path}`,
      label: item.name,
      checked: item.path === project.path,
      checkType: 'radio' as const,
      onSelect: () => {
        if (item.path !== project.path) onSelectProject(item.path)
      }
    })),
    {
      id: 'open-folder',
      label: 'Open project…',
      icon: <Icon name="folderOpen" />,
      separatorBefore: recentProjects.length > 0,
      onSelect: onPickProject
    }
  ]

  const rootTreeNode: ProjectTreeNode = { path: '', name: '', kind: 'folder', extension: '' }

  const mapContextActionToMenuItem = (
    action: FileTreeContextAction,
    targetNode: ProjectTreeNode
  ): MenuItem => {
    const hasChildren = Array.isArray(action.children) && action.children.length > 0
    return {
      id: `layer:${action.id}`,
      label: action.label,
      ...(isActionIcon(action.icon) ? { icon: <Icon name={action.icon} /> } : {}),
      ...(action.separatorBefore ? { separatorBefore: true } : {}),
      ...(action.checked !== undefined
        ? { checked: action.checked, checkType: 'checkbox' as const }
        : {}),
      ...(action.disabled ? { disabled: true } : {}),
      ...(hasChildren
        ? {
            children: action.children!.map((child) =>
              mapContextActionToMenuItem(child, targetNode)
            )
          }
        : {
            onSelect: () => onRunNodeContextAction?.(action.id, targetNode)
          })
    }
  }

  const rootDynamicItems: MenuItem[] =
    onRunNodeContextAction &&
    dynamicContextActions?.path === '' &&
    dynamicContextActions.actions.length > 0
      ? dynamicContextActions.actions.map((action) =>
          mapContextActionToMenuItem(action, rootTreeNode)
        )
      : []

  const rootContextItems: MenuItem[] = [
    {
      id: 'new-file',
      label: 'New file',
      icon: <Icon name="filePlus" />,
      onSelect: () => startNewFile('')
    },
    {
      id: 'new-folder',
      label: 'New folder',
      icon: <Icon name="folderPlus" />,
      onSelect: () => startNewFolder('')
    },
    ...rootDynamicItems,
    ...(onCopyEntries
      ? [
          {
            id: 'paste',
            label: 'Paste',
            icon: <Icon name="clipboard" />,
            separatorBefore: true,
            disabled: !canPasteInto(''),
            onSelect: () => {
              void handlePasteInto('')
            }
          }
        ]
      : []),
    {
      id: 'reveal',
      label: 'Reveal in Finder',
      icon: <Icon name="externalLink" />,
      separatorBefore: true,
      onSelect: () => onRevealInFinder('')
    }
  ]

  const buildBatchLayerItems = (targets: ProjectTreeNode[]): MenuItem[] => {
    if (!onRunBatchNodeContextAction && !onRunNodeContextAction) return []
    const makePrivatePairs: Array<{ actionId: string; node: ProjectTreeNode }> = []
    const makePublicPairs: Array<{ actionId: string; node: ProjectTreeNode }> = []

    for (const target of targets) {
      const actions = target.contextActions ?? []
      const priv = actions.find((a) => a.id.includes('private') && !a.id.includes('public'))
      const pub = actions.find((a) => a.id.includes('public'))
      if (priv) makePrivatePairs.push({ actionId: priv.id, node: target })
      if (pub) makePublicPairs.push({ actionId: pub.id, node: target })
    }

    const runPairs = (pairs: Array<{ actionId: string; node: ProjectTreeNode }>): void => {
      if (onRunBatchNodeContextAction) {
        onRunBatchNodeContextAction(pairs)
      } else if (onRunNodeContextAction) {
        for (const pair of pairs) {
          onRunNodeContextAction(pair.actionId, pair.node)
        }
      }
    }

    const items: MenuItem[] = []
    if (makePrivatePairs.length > 0) {
      items.push({
        id: 'layer:batch-private',
        label: 'Make Private',
        icon: <Icon name="lock" />,
        onSelect: () => runPairs(makePrivatePairs)
      })
    }
    if (makePublicPairs.length > 0) {
      items.push({
        id: 'layer:batch-public',
        label: 'Make Non-Private',
        icon: <Icon name="unlock" />,
        onSelect: () => runPairs(makePublicPairs)
      })
    }
    return items
  }

  const buildContextItems = (node: ProjectTreeNode): MenuItem[] => {
    const isMulti = selectedSet.has(node.path) && selectedNodes.length > 1
    const targetNodes = isMulti ? pruneSelectedDescendants(selectedNodes) : [node]

    if (isMulti) {
      const batchLayerItems = buildBatchLayerItems(targetNodes)
      const duplicateItems: MenuItem[] =
        onDuplicate || onDuplicateMany
          ? [
              {
                id: 'duplicate',
                label: 'Duplicate',
                icon: <Icon name="copy" />,
                onSelect: () => {
                  void startDuplicateMany(targetNodes)
                }
              }
            ]
          : []
      const copyItems: MenuItem[] = onCopyEntries
        ? [
            {
              id: 'copy',
              label: 'Copy',
              icon: <Icon name="copy" />,
              onSelect: () => handleCopyNodes(targetNodes)
            }
          ]
        : []

      return [
        ...batchLayerItems,
        {
          id: 'rename',
          label: 'Rename',
          icon: <Icon name="edit" />,
          separatorBefore: batchLayerItems.length > 0,
          disabled: true,
          onSelect: () => undefined
        },
        ...duplicateItems,
        ...copyItems,
        {
          id: 'reveal',
          label: 'Reveal in Finder',
          icon: <Icon name="externalLink" />,
          separatorBefore: true,
          disabled: true,
          onSelect: () => undefined
        },
        {
          id: 'copy-path',
          label: 'Copy path',
          icon: <Icon name="copy" />,
          disabled: true,
          onSelect: () => undefined
        },
        {
          id: 'copy-relative-path',
          label: 'Copy relative path',
          icon: <Icon name="copy" />,
          disabled: true,
          onSelect: () => undefined
        },
        {
          id: 'delete',
          label: 'Delete',
          icon: <Icon name="trash" />,
          separatorBefore: true,
          danger: true,
          onSelect: () => handleDeleteNodes(targetNodes)
        }
      ]
    }

    const mergedActions = mergeContextActions(
      node.contextActions,
      dynamicContextActions?.path === node.path ? dynamicContextActions.actions : undefined
    )

    const layerItems: MenuItem[] =
      onRunNodeContextAction && mergedActions.length > 0
        ? mergedActions.map((action) => mapContextActionToMenuItem(action, node))
        : []

    const copyPathItems: MenuItem[] = [
      {
        id: 'copy-path',
        label: 'Copy path',
        icon: <Icon name="copy" />,
        separatorBefore: true,
        onSelect: () => copyTextToClipboard(formatNodeAbsolutePath(project.path, node.path))
      },
      {
        id: 'copy-relative-path',
        label: 'Copy relative path',
        icon: <Icon name="copy" />,
        onSelect: () => copyTextToClipboard(formatNodeRelativePath(project.path, node.path))
      }
    ]

    const duplicateItems: MenuItem[] = onDuplicate
      ? [
          {
            id: 'duplicate',
            label: 'Duplicate',
            icon: <Icon name="copy" />,
            onSelect: () => {
              void startDuplicate(node)
            }
          }
        ]
      : []

    const copyItems: MenuItem[] = onCopyEntries
      ? [
          {
            id: 'copy',
            label: 'Copy',
            icon: <Icon name="copy" />,
            onSelect: () => handleCopyNodes([node])
          }
        ]
      : []

    if (node.kind === 'folder') {
      const pasteItems: MenuItem[] = onCopyEntries
        ? [
            {
              id: 'paste',
              label: 'Paste',
              icon: <Icon name="clipboard" />,
              disabled: !canPasteInto(node.path),
              onSelect: () => {
                void handlePasteInto(node.path)
              }
            }
          ]
        : []

      return [
        {
          id: 'new-file',
          label: 'New file here',
          icon: <Icon name="filePlus" />,
          onSelect: () => startNewFile(node.path)
        },
        {
          id: 'new-folder',
          label: 'New folder here',
          icon: <Icon name="folderPlus" />,
          onSelect: () => startNewFolder(node.path)
        },
        ...layerItems,
        {
          id: 'rename',
          label: 'Rename',
          icon: <Icon name="edit" />,
          separatorBefore: true,
          onSelect: () => setRenaming({ path: node.path })
        },
        ...duplicateItems,
        ...copyItems,
        ...pasteItems,
        {
          id: 'reveal',
          label: 'Reveal in Finder',
          icon: <Icon name="externalLink" />,
          separatorBefore: true,
          onSelect: () => onRevealInFinder(node.path)
        },
        ...copyPathItems,
        {
          id: 'delete',
          label: 'Delete',
          icon: <Icon name="trash" />,
          separatorBefore: true,
          danger: true,
          onSelect: () => onDelete(node)
        }
      ]
    }

    const openWithItems: MenuItem[] =
      onOpenWith && (getFileHandlers?.(node.path).length ?? 0) > 1
        ? [
            {
              id: 'open-with',
              label: 'Open with…',
              icon: <Icon name="puzzle" />,
              onSelect: () => onOpenWith(node)
            }
          ]
        : []

    return [
      ...openWithItems,
      ...layerItems,
      {
        id: 'rename',
        label: 'Rename',
        icon: <Icon name="edit" />,
        separatorBefore: openWithItems.length > 0 || layerItems.length > 0,
        onSelect: () => setRenaming({ path: node.path })
      },
      ...duplicateItems,
      ...copyItems,
      {
        id: 'reveal',
        label: 'Reveal in Finder',
        icon: <Icon name="externalLink" />,
        separatorBefore: true,
        onSelect: () => onRevealInFinder(node.path)
      },
      ...copyPathItems,
      {
        id: 'delete',
        label: 'Delete',
        icon: <Icon name="trash" />,
        separatorBefore: true,
        danger: true,
        onSelect: () => onDelete(node)
      }
    ]
  }

  const renderNodes = (nodes: ProjectTreeNode[], depth: number): JSX.Element[] => {
    const elements: JSX.Element[] = []
    for (const node of nodes) {
      if (
        renaming?.afterPath &&
        renaming.path === node.path &&
        nodes.some((sibling) => sibling.path === renaming.afterPath)
      ) {
        continue
      }

      if (node.kind === 'folder') {
        const open =
          expandedSet.has(node.path) || draftFolder?.parent === node.path || draftFile?.parent === node.path
        const hint =
          dropHint?.kind === 'folder' &&
          dropHint.path === node.path &&
          (draggingRef.current.length === 0 || canDropInto(node.path))
        const isMultiSelected = selectedSet.has(node.path)

        elements.push(
          <div key={node.path} className="writing-tree-branch">
            {renaming?.path === node.path ? (
              <RenameDraft
                depth={depth}
                kind="folder"
                initial={node.name}
                onCommit={(name) => commitRename(node, name)}
                onCancel={() => setRenaming(null)}
              />
            ) : (
              <div
                className={`writing-tree-row folder${selectedFolder === node.path ? ' selected' : ''}${
                  isMultiSelected ? ' multi-selected' : ''
                }${hint ? ' drop-target' : ''}`}
                data-tree-path={node.path}
                data-selected={isMultiSelected ? 'true' : undefined}
                style={{ paddingLeft: depth * 12 }}
                draggable
                onDragStart={(event) => startDrag(event, { path: node.path, kind: 'folder' })}
                onDragEnd={endDrag}
                onDragOver={(event) => overFolder(event, node.path)}
                onDrop={(event) => dropOnFolder(event, node.path)}
              >
                <Menu
                  triggerMode="contextmenu"
                  className="writing-tree-label"
                  disabled={busy}
                  draggable
                  onDragStart={(event) => startDrag(event, { path: node.path, kind: 'folder' })}
                  onDragEnd={endDrag}
                  onClick={(event) => handleNodeClick(event, node)}
                  onContextMenu={() => handleNodeContextMenu(node)}
                  label={
                    <>
                      <Icon name={open ? 'folderOpen' : 'folder'} className="writing-tree-icon" />
                      {isActionIcon(node.badge) && (
                        <Icon name={node.badge} className="writing-tree-badge" />
                      )}
                      <span className="writing-tree-label-text" title={node.path}>
                        {node.name}
                      </span>
                    </>
                  }
                  items={buildContextItems(node)}
                />
              </div>
            )}
            {open && node.children && renderNodes(node.children, depth + 1)}
            {open && draftFolder?.parent === node.path && (
              <FolderDraft
                key={`folder:${node.path}:${depth}`}
                depth={depth + 1}
                onCommit={commitNewFolder}
                onCancel={() => setDraftFolder(null)}
              />
            )}
            {open && draftFile?.parent === node.path && (
              <FileDraft
                key={`file:${node.path}:${depth}`}
                depth={depth + 1}
                onCommit={commitNewFile}
                onCancel={() => setDraftFile(null)}
              />
            )}
          </div>
        )

        if (renaming?.afterPath === node.path) {
          const targetNode = nodes.find((sibling) => sibling.path === renaming.path)
          const renameNode: ProjectTreeNode = targetNode ?? {
            path: renaming.path,
            name: renaming.initialName ?? basenameOf(renaming.path),
            kind: 'folder',
            extension: ''
          }
          elements.push(
            <RenameDraft
              key={`rename:${renameNode.path}`}
              depth={depth}
              kind={renameNode.kind}
              initial={renameNode.name}
              onCommit={(name) => commitRename(renameNode, name)}
              onCancel={() => setRenaming(null)}
            />
          )
        }
        continue
      }

      const isCurrent = activeFilePath === node.path
      const isMultiSelected = selectedSet.has(node.path)
      const isMarkdown = node.extension.toLowerCase() === 'md' || node.extension.toLowerCase() === 'markdown'

      if (renaming?.path === node.path) {
        elements.push(
          <RenameDraft
            key={`rename:${node.path}`}
            depth={depth}
            kind="file"
            initial={node.name}
            onCommit={(name) => commitRename(node, name)}
            onCancel={() => setRenaming(null)}
          />
        )
        continue
      }

      elements.push(
        <div
          key={node.path}
          className={`writing-tree-row file${isMarkdown ? ' page' : ' file-other'}${isCurrent ? ' current' : ''}${
            isMultiSelected ? ' multi-selected' : ''
          }`}
          data-tree-path={node.path}
          data-selected={isMultiSelected ? 'true' : undefined}
          style={{ paddingLeft: depth * 12 }}
          draggable
          onDragStart={(event) => startDrag(event, { path: node.path, kind: 'file' })}
          onDragEnd={endDrag}
          onDragOver={(event) => overFolder(event, parentOf(node.path))}
          onDrop={(event) => dropOnFolder(event, parentOf(node.path))}
        >
          <Menu
            triggerMode="contextmenu"
            disabled={busy}
            resetKey={activeFilePath}
            className="writing-tree-label"
            aria-current={isCurrent ? 'page' : undefined}
            draggable
            onDragStart={(event) => startDrag(event, { path: node.path, kind: 'file' })}
            onDragEnd={endDrag}
            onClick={(event) => handleNodeClick(event, node)}
            onContextMenu={() => handleNodeContextMenu(node)}
            label={
              <>
                <Icon name={fileIcon(node)} className="writing-tree-icon" />
                {isActionIcon(node.badge) && (
                  <Icon name={node.badge} className="writing-tree-badge" />
                )}
                <span className="writing-tree-label-text" title={node.path}>
                  {displayLabel(node)}
                </span>
              </>
            }
            items={buildContextItems(node)}
          />
        </div>
      )

      if (renaming?.afterPath === node.path) {
        const targetNode = nodes.find((sibling) => sibling.path === renaming.path)
        const renameNode: ProjectTreeNode = targetNode ?? {
          path: renaming.path,
          name: renaming.initialName ?? basenameOf(renaming.path),
          kind: 'file',
          extension: ''
        }
        elements.push(
          <RenameDraft
            key={`rename:${renameNode.path}`}
            depth={depth}
            kind="file"
            initial={renameNode.name}
            onCommit={(name) => commitRename(renameNode, name)}
            onCancel={() => setRenaming(null)}
          />
        )
      }
    }
    return elements
  }

  return (
    <aside
      ref={sidebarRef}
      className="sidebar writing-sidebar"
      style={{ width }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selectedPaths.length > 0 && !renaming) {
          clearSelection()
        }
      }}
      onContextMenu={(event) => {
        if (busy) return
        const target = event.target as HTMLElement | null
        if (
          target?.closest(
            '.sidebar-header, .writing-sidebar-search-shell, .writing-search-results, .writing-tree-row, .sidebar-footer, .sidebar-grip'
          )
        ) {
          return
        }
        event.preventDefault()
        setRootMenuPoint({ x: event.clientX, y: event.clientY })
        if (onLoadNodeContextActions) {
          const reqId = ++dynamicActionsReqIdRef.current
          setDynamicContextActions((prev) => (prev && prev.path === '' ? prev : null))
          void onLoadNodeContextActions(rootTreeNode)
            .then((actions) => {
              if (dynamicActionsReqIdRef.current !== reqId) return
              setDynamicContextActions({
                path: '',
                actions: Array.isArray(actions) ? actions : []
              })
            })
            .catch(() => {
              // Keep static root menu items if dynamic fetch fails.
            })
        }
      }}
    >
      <div className="sidebar-header">
        <Menu
          className="writing-notebook-switch"
          panelClassName="writing-notebook-switch-menu"
          ariaLabel="Switch project"
          align="left"
          heading="Projects"
          showCaret={false}
          label={
            <span className="writing-notebook-switch-title" title={project.name}>
              {project.name}
            </span>
          }
          items={projectMenuItems}
        />
        <IconButton
          icon="search"
          size="md"
          className="sidebar-search-toggle"
          active={searchOpen}
          aria-pressed={searchOpen}
          aria-expanded={searchOpen}
          aria-label="Search files"
          tooltip={searchOpen ? 'Close search' : 'Search files'}
          onClick={() => setSearchOpen((open) => !open)}
        />
      </div>

      <div
        className="writing-sidebar-search-shell"
        data-open={String(searchOpen)}
        aria-hidden={!searchOpen || undefined}
        inert={!searchOpen || undefined}
      >
        <div className="writing-sidebar-search-shell-inner">
          <div className="writing-sidebar-search">
            <Icon name="search" className="writing-sidebar-search-icon" />
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              placeholder="Search files…"
              aria-label="Search files"
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setSearchOpen(false)
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="writing-sidebar-search-clear"
                title="Clear search"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery('')
                  searchInputRef.current?.focus()
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="writing-sidebar-body">
        <nav
          ref={treeNavRef}
          aria-label="Project files"
          data-hidden={showSearchResults ? 'true' : 'false'}
          aria-hidden={showSearchResults || undefined}
          inert={showSearchResults || undefined}
          className={`writing-tree${
            dropHint?.kind === 'folder' &&
            dropHint.path === '' &&
            (draggingRef.current.length === 0 || canDropInto(''))
              ? ' drop-root'
              : ''
          }`}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setSelectedFolder('')
              clearSelection()
            }
          }}
          onDragOver={(event) => overFolder(event, '')}
          onDrop={(event) => dropOnFolder(event, '')}
          onDragLeave={(event) => {
            const to = event.relatedTarget as Node | null
            if (!to || !event.currentTarget.contains(to)) setDropHint(null)
          }}
        >
          {visibleTree.length === 0 && !draftFile && !draftFolder ? (
            <div className="writing-tree-empty">
              No files yet. Create a note or drop files here.
            </div>
          ) : (
            renderNodes(visibleTree, 0)
          )}
          {draftFolder?.parent === '' && (
            <FolderDraft depth={0} onCommit={commitNewFolder} onCancel={() => setDraftFolder(null)} />
          )}
          {draftFile?.parent === '' && (
            <FileDraft depth={0} onCommit={commitNewFile} onCancel={() => setDraftFile(null)} />
          )}
        </nav>

        <div
          className="writing-search-results"
          role="region"
          aria-label="Search results"
          data-active={showSearchResults ? 'true' : 'false'}
          aria-hidden={!showSearchResults || undefined}
          inert={!showSearchResults || undefined}
        >
          {trimmedSearchQuery.length > 0 && searchResults.length === 0 ? (
            <div className="writing-search-empty">
              No files or folders matching “{trimmedSearchQuery}”.
            </div>
          ) : (
            <div className="writing-search-results-list">
              {searchResults.map((node) => (
                <Tooltip key={node.path} label={formatNodeRelativePath(project.path, node.path)}>
                  <button
                    type="button"
                    className={`writing-search-row ${node.kind}`}
                    data-search-path={node.path}
                    disabled={busy}
                    onClick={() => handleSearchResultClick(node)}
                  >
                    <Icon
                      name={node.kind === 'folder' ? 'folder' : fileIcon(node)}
                      className="writing-tree-icon"
                    />
                    {isActionIcon(node.badge) && (
                      <Icon name={node.badge} className="writing-tree-badge" />
                    )}
                    <span className="writing-search-row-name">{node.name}</span>
                  </button>
                </Tooltip>
              ))}
            </div>
          )}
        </div>
      </div>

      <div
        className="sidebar-grip"
        onPointerDown={startResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      />

      <ContextMenu
        point={rootMenuPoint}
        disabled={busy}
        items={rootContextItems}
        onClose={closeRootMenu}
      />
    </aside>
  )
}

function RenameDraft({
  depth,
  kind,
  initial,
  onCommit,
  onCancel
}: {
  depth: number
  kind: 'file' | 'folder'
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}): JSX.Element {
  const [value, setValue] = useState(initial)
  const submitted = useRef(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    el.setSelectionRange(0, selectionEndForRename(initial, kind))
  }, [initial, kind])

  const commit = (): void => {
    if (submitted.current) return
    submitted.current = true
    const name = value.trim()
    if (name && name !== initial.trim()) onCommit(name)
    else onCancel()
  }

  return (
    <div className="writing-tree-row rename" style={{ paddingLeft: depth * 12 }}>
      <input
        ref={input}
        type="text"
        aria-label={`Rename ${initial}`}
        placeholder={initial}
        maxLength={255}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            submitted.current = true
            onCancel()
          }
        }}
      />
    </div>
  )
}

function FolderDraft({
  depth,
  onCommit,
  onCancel
}: {
  depth: number
  onCommit: (name: string) => void
  onCancel: () => void
}): JSX.Element {
  const [value, setValue] = useState('')
  const submitted = useRef(false)

  const commit = (): void => {
    if (submitted.current) return
    submitted.current = true
    if (value.trim()) onCommit(value)
    else onCancel()
  }

  return (
    <div className="writing-tree-row draft" style={{ paddingLeft: depth * 12 }}>
      <Icon name="folder" className="writing-tree-icon" />
      <input
        autoFocus
        type="text"
        aria-label="New folder name"
        placeholder="Folder name"
        maxLength={200}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => {
          if (!submitted.current) onCancel()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            submitted.current = true
            onCancel()
          }
        }}
      />
    </div>
  )
}

function FileDraft({
  depth,
  onCommit,
  onCancel
}: {
  depth: number
  onCommit: (name: string) => void
  onCancel: () => void
}): JSX.Element {
  const [value, setValue] = useState('')
  const submitted = useRef(false)

  const commit = (): void => {
    if (submitted.current) return
    submitted.current = true
    if (value.trim()) onCommit(value)
    else onCancel()
  }

  return (
    <div className="writing-tree-row draft" style={{ paddingLeft: depth * 12 }}>
      <Icon name="file" className="writing-tree-icon" />
      <input
        autoFocus
        type="text"
        aria-label="New file name"
        placeholder="File name"
        maxLength={255}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => {
          if (!submitted.current) onCancel()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            submitted.current = true
            onCancel()
          }
        }}
      />
    </div>
  )
}
