import { useCallback, useEffect, useRef, useState, type DragEvent, type JSX } from 'react'
import type { VaultInfo, VaultTreeNode } from '@shared/types'
import { Icon, type ActionIcon } from '../components/ActionButton'
import Menu, { ContextMenu, type MenuItem } from '../components/Menu'

export interface FileTreeSidebarProps {
  vault: VaultInfo
  recentVaults: VaultInfo[]
  tree: VaultTreeNode[]
  activeFilePath: string | null
  width: number
  busy?: boolean
  onWidthChange: (width: number) => void
  onSelectFile: (relPath: string) => void
  onCreateFile: (parentRelPath: string, name: string) => Promise<void>
  onCreateFolder: (parentRelPath: string, name: string) => Promise<void>
  onRename: (relPath: string, newName: string) => Promise<void>
  onDelete: (node: VaultTreeNode) => void
  onMove: (sourceRelPath: string, targetFolderRelPath: string) => Promise<void>
  onRevealInFinder: (relPath: string) => void
  onImportDropped: (targetFolderRelPath: string, files: File[]) => Promise<void>
  onAddToContext: (relPath: string) => Promise<void>
  onRemoveFromContext: (relPath: string) => Promise<void>
  onPickVault: () => void
  onSelectVault: (vaultPath: string) => void
  onOpenSettings: () => void
}

type DraggedEntry = { path: string; kind: 'file' | 'folder' }
type DropHint = { kind: 'folder'; path: string }

const MIN_SIDEBAR_WIDTH = 170
const MAX_SIDEBAR_WIDTH = 420

function parentOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx < 0 ? '' : relPath.slice(0, idx)
}

function hasDroppedFiles(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types?.includes('Files'))
}

function droppedFiles(event: DragEvent): File[] {
  return hasDroppedFiles(event) ? [...(event.dataTransfer.files ?? [])] : []
}

function fileIcon(node: VaultTreeNode): ActionIcon {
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

function displayLabel(node: VaultTreeNode): string {
  if (node.kind === 'file' && node.extension.toLowerCase() === 'md') {
    return node.name.slice(0, -3)
  }
  return node.name
}

export default function FileTreeSidebar({
  vault,
  recentVaults,
  tree,
  activeFilePath,
  width,
  busy = false,
  onWidthChange,
  onSelectFile,
  onCreateFile,
  onCreateFolder,
  onRename,
  onDelete,
  onMove,
  onRevealInFinder,
  onImportDropped,
  onAddToContext,
  onRemoveFromContext,
  onPickVault,
  onSelectVault,
  onOpenSettings
}: FileTreeSidebarProps): JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [selectedFolder, setSelectedFolder] = useState('')
  const [draftFolder, setDraftFolder] = useState<{ parent: string } | null>(null)
  const [draftFile, setDraftFile] = useState<{ parent: string } | null>(null)
  const [renaming, setRenaming] = useState<{ path: string } | null>(null)
  const [dropHint, setDropHint] = useState<DropHint | null>(null)
  const [rootMenuPoint, setRootMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const closeRootMenu = useCallback((): void => setRootMenuPoint(null), [])
  const draggingRef = useRef<DraggedEntry | null>(null)

  const toggleFolder = (path: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const expandFolder = (path: string): void => {
    if (!path) return
    setCollapsed((current) => {
      if (!current.has(path)) return current
      const next = new Set(current)
      next.delete(path)
      return next
    })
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
    const finalName = trimmed.includes('.') ? trimmed : `${trimmed}.md`
    void onCreateFile(parent, finalName)
  }

  const commitNewFolder = (rawName: string): void => {
    const parent = draftFolder?.parent ?? ''
    setDraftFolder(null)
    const trimmed = rawName.trim()
    if (!trimmed) return
    void onCreateFolder(parent, trimmed)
  }

  const commitRename = (node: VaultTreeNode, rawName: string): void => {
    setRenaming(null)
    const trimmed = rawName.trim()
    if (!trimmed) return
    const nextName =
      node.kind === 'file' && node.extension.toLowerCase() === 'md' && !trimmed.includes('.')
        ? `${trimmed}.md`
        : trimmed
    if (nextName === node.name) return
    void onRename(node.path, nextName)
  }

  const startDrag = (event: DragEvent, entry: DraggedEntry): void => {
    event.dataTransfer.setData('text/x-piframe-entry', entry.path)
    event.dataTransfer.effectAllowed = 'move'
    draggingRef.current = entry
  }

  const endDrag = (): void => {
    draggingRef.current = null
    setDropHint(null)
  }

  const canDropInto = (targetFolder: string): boolean => {
    const dragging = draggingRef.current
    if (!dragging) return false
    if (parentOf(dragging.path) === targetFolder) return false
    if (dragging.kind === 'folder' && (targetFolder === dragging.path || targetFolder.startsWith(`${dragging.path}/`))) {
      return false
    }
    return true
  }

  const overFolder = (event: DragEvent, folder: string): void => {
    if (!draggingRef.current) {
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
    if (!draggingRef.current) {
      const files = droppedFiles(event)
      if (!files.length) return
      event.preventDefault()
      event.stopPropagation()
      setDropHint(null)
      void onImportDropped(folder, files)
      return
    }
    if (!canDropInto(folder)) {
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const source = draggingRef.current.path
    endDrag()
    void onMove(source, folder)
  }

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      const onMovePointer = (move: PointerEvent): void => {
        const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, move.clientX))
        onWidthChange(clamped)
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMovePointer)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMovePointer)
      window.addEventListener('pointerup', onUp)
    },
    [onWidthChange]
  )

  const vaultMenuItems: MenuItem[] = [
    ...recentVaults.map((item) => ({
      id: `vault:${item.path}`,
      label: item.name,
      checked: item.path === vault.path,
      checkType: 'radio' as const,
      onSelect: () => {
        if (item.path !== vault.path) onSelectVault(item.path)
      }
    })),
    {
      id: 'open-folder',
      label: 'Open vault folder…',
      icon: <Icon name="folderOpen" />,
      separatorBefore: recentVaults.length > 0,
      onSelect: onPickVault
    }
  ]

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
    {
      id: 'reveal',
      label: 'Reveal in Finder',
      icon: <Icon name="externalLink" />,
      separatorBefore: true,
      onSelect: () => onRevealInFinder('')
    }
  ]

  const buildContextItems = (node: VaultTreeNode): MenuItem[] => {
    const contextItem: MenuItem = node.inContext
      ? {
          id: 'remove-context',
          label: 'Remove from context',
          icon: <Icon name="disconnect" />,
          hint: node.directInContext ? undefined : 'Inherited',
          onSelect: () => void onRemoveFromContext(node.path)
        }
      : {
          id: 'add-context',
          label: 'Add to context',
          icon: <Icon name="sparkles" />,
          className: 'context-action',
          onSelect: () => void onAddToContext(node.path)
        }

    if (node.kind === 'folder') {
      return [
        contextItem,
        {
          id: 'new-file',
          label: 'New file here',
          icon: <Icon name="filePlus" />,
          separatorBefore: true,
          onSelect: () => startNewFile(node.path)
        },
        {
          id: 'new-folder',
          label: 'New folder here',
          icon: <Icon name="folderPlus" />,
          onSelect: () => startNewFolder(node.path)
        },
        {
          id: 'rename',
          label: 'Rename',
          icon: <Icon name="edit" />,
          separatorBefore: true,
          onSelect: () => setRenaming({ path: node.path })
        },
        {
          id: 'reveal',
          label: 'Reveal in Finder',
          icon: <Icon name="externalLink" />,
          onSelect: () => onRevealInFinder(node.path)
        },
        {
          id: 'delete',
          label: 'Delete folder',
          icon: <Icon name="trash" />,
          danger: true,
          onSelect: () => onDelete(node)
        }
      ]
    }

    return [
      contextItem,
      {
        id: 'rename',
        label: 'Rename',
        icon: <Icon name="edit" />,
        separatorBefore: true,
        onSelect: () => setRenaming({ path: node.path })
      },
      {
        id: 'reveal',
        label: 'Reveal in Finder',
        icon: <Icon name="externalLink" />,
        onSelect: () => onRevealInFinder(node.path)
      },
      {
        id: 'delete',
        label: 'Delete file',
        icon: <Icon name="trash" />,
        danger: true,
        onSelect: () => onDelete(node)
      }
    ]
  }

  const renderNodes = (nodes: VaultTreeNode[], depth: number): JSX.Element[] =>
    nodes.map((node) => {
      if (node.kind === 'folder') {
        const open =
          !collapsed.has(node.path) || draftFolder?.parent === node.path || draftFile?.parent === node.path
        const hint =
          dropHint?.kind === 'folder' &&
          dropHint.path === node.path &&
          (!draggingRef.current || canDropInto(node.path))

        return (
          <div key={node.path} className="writing-tree-branch">
            {renaming?.path === node.path ? (
              <RenameDraft
                depth={depth}
                initial={node.name}
                onCommit={(name) => commitRename(node, name)}
                onCancel={() => setRenaming(null)}
              />
            ) : (
              <div
                className={`writing-tree-row folder${selectedFolder === node.path ? ' selected' : ''}${
                  node.inContext ? ' in-context' : ''
                }${hint ? ' drop-target' : ''}`}
                style={{ paddingLeft: depth * 12 }}
                draggable
                onDragStart={(event) => startDrag(event, { path: node.path, kind: 'folder' })}
                onDragEnd={endDrag}
                onDragOver={(event) => overFolder(event, node.path)}
                onDrop={(event) => dropOnFolder(event, node.path)}
              >
                <button
                  type="button"
                  className="writing-tree-toggle"
                  aria-label={`${open ? 'Collapse' : 'Expand'} ${node.name}`}
                  onClick={() => toggleFolder(node.path)}
                >
                  <Icon name={open ? 'folderOpen' : 'folder'} />
                </button>
                <Menu
                  triggerMode="contextmenu"
                  className="writing-tree-label"
                  disabled={busy}
                  draggable
                  onDragStart={(event) => startDrag(event, { path: node.path, kind: 'folder' })}
                  onDragEnd={endDrag}
                  onClick={() => {
                    setSelectedFolder(node.path)
                    toggleFolder(node.path)
                  }}
                  label={
                    <>
                      <span className="writing-tree-label-text">{node.name}</span>
                      {node.inContext && (
                        <span
                          className={`context-dot${node.directInContext ? '' : ' inherited'}`}
                          title={node.directInContext ? 'Folder added to AI context' : 'In AI context via parent folder'}
                          aria-label="In AI context"
                        />
                      )}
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
      }

      const isCurrent = activeFilePath === node.path
      const isMarkdown = node.extension.toLowerCase() === 'md' || node.extension.toLowerCase() === 'markdown'

      if (renaming?.path === node.path) {
        return (
          <RenameDraft
            key={node.path}
            depth={depth}
            initial={isMarkdown ? displayLabel(node) : node.name}
            onCommit={(name) => commitRename(node, name)}
            onCancel={() => setRenaming(null)}
          />
        )
      }

      return (
        <div
          key={node.path}
          className={`writing-tree-row file${isMarkdown ? ' page' : ' file-other'}${isCurrent ? ' current' : ''}${
            node.inContext ? ' in-context' : ''
          }`}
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
            onClick={() => {
              setSelectedFolder(parentOf(node.path))
              onSelectFile(node.path)
            }}
            label={
              <>
                <Icon name={fileIcon(node)} className="writing-tree-icon" />
                <span className="writing-tree-label-text" title={node.path}>
                  {displayLabel(node)}
                </span>
                {node.inContext && (
                  <span
                    className={`context-dot${node.directInContext ? '' : ' inherited'}`}
                    title={node.directInContext ? 'In AI context' : 'In AI context via parent folder'}
                    aria-label="In AI context"
                  />
                )}
              </>
            }
            items={buildContextItems(node)}
          />
        </div>
      )
    })

  return (
    <aside
      className="sidebar writing-sidebar"
      style={{ width }}
      onContextMenu={(event) => {
        if (busy) return
        const target = event.target as HTMLElement | null
        if (target?.closest('.sidebar-header, .writing-tree-row, .sidebar-footer, .sidebar-grip')) return
        event.preventDefault()
        setRootMenuPoint({ x: event.clientX, y: event.clientY })
      }}
    >
      <div className="sidebar-header">
        <Menu
          className="writing-notebook-switch"
          panelClassName="writing-notebook-switch-menu"
          ariaLabel="Switch vault"
          align="left"
          heading="Vaults"
          showCaret={false}
          label={<span className="writing-notebook-switch-title">{vault.name}</span>}
          items={vaultMenuItems}
        />
      </div>

      <nav
        aria-label="Vault files"
        className={`writing-tree${
          dropHint?.kind === 'folder' && dropHint.path === '' && (!draggingRef.current || canDropInto(''))
            ? ' drop-root'
            : ''
        }`}
        onClick={(event) => {
          if (event.target === event.currentTarget) setSelectedFolder('')
        }}
        onDragOver={(event) => overFolder(event, '')}
        onDrop={(event) => dropOnFolder(event, '')}
        onDragLeave={(event) => {
          const to = event.relatedTarget as Node | null
          if (!to || !event.currentTarget.contains(to)) setDropHint(null)
        }}
      >
        {tree.length === 0 && !draftFile && !draftFolder ? (
          <div className="writing-tree-empty">
            No files yet. Create a note or drop files here.
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
        {draftFolder?.parent === '' && (
          <FolderDraft depth={0} onCommit={commitNewFolder} onCancel={() => setDraftFolder(null)} />
        )}
        {draftFile?.parent === '' && (
          <FileDraft depth={0} onCommit={commitNewFile} onCancel={() => setDraftFile(null)} />
        )}
      </nav>

      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-settings-btn"
          title="Settings (⌘,)"
          onClick={onOpenSettings}
        >
          <Icon name="settings" className="sidebar-settings-icon" />
          <span>Settings</span>
        </button>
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
  initial,
  onCommit,
  onCancel
}: {
  depth: number
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}): JSX.Element {
  const [value, setValue] = useState(initial)
  const submitted = useRef(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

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
        placeholder="notes.md"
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
