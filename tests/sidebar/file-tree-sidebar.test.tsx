// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FileTreeContextAction,
  PiframeFileHandlerContribution,
  ProjectInfo,
  ProjectTreeNode
} from '../../src/shared/types'
import FileTreeSidebar, {
  filterHiddenTreeNodes,
  formatNodeAbsolutePath,
  formatNodeRelativePath,
  searchProjectTreeNodes
} from '../../src/renderer/sidebar/FileTreeSidebar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT: ProjectInfo = {
  path: '/tmp/test-project',
  name: 'test-project',
  lastOpenedAt: 1
}

const SAMPLE_TREE: ProjectTreeNode[] = [
  {
    path: '.pi',
    name: '.pi',
    kind: 'folder',
    extension: '',
    children: [
      {
        path: '.pi/settings.json',
        name: 'settings.json',
        kind: 'file',
        extension: 'json'
      }
    ]
  },
  {
    path: 'notes',
    name: 'notes',
    kind: 'folder',
    extension: '',
    children: [
      {
        path: 'notes/.secret.md',
        name: '.secret.md',
        kind: 'file',
        extension: 'md'
      },
      {
        path: 'notes/visible.md',
        name: 'visible.md',
        kind: 'file',
        extension: 'md'
      }
    ]
  },
  {
    path: '.gitignore',
    name: '.gitignore',
    kind: 'file',
    extension: ''
  },
  {
    path: 'test.txt',
    name: 'test.txt',
    kind: 'file',
    extension: 'txt'
  }
]

describe('FileTreeSidebar', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  function renderSidebar(
    showHiddenFiles?: boolean,
    callbacks?: {
      tree?: ProjectTreeNode[]
      width?: number
      onWidthChange?: (width: number) => void
      expandedFolders?: string[]
      onExpandedFoldersChange?: (expandedFolders: string[]) => void
      onCreateFile?: (parentRelPath: string, name: string) => Promise<void>
      onRename?: (relPath: string, newName: string) => Promise<void>
      onDuplicate?: (relPath: string) => Promise<ProjectTreeNode | null>
      onDuplicateMany?: (relPaths: string[]) => Promise<ProjectTreeNode[]>
      onCopyEntries?: (sourceRelPaths: string[], targetFolderRelPath: string) => Promise<ProjectTreeNode[]>
      onDelete?: (node: ProjectTreeNode) => void
      onDeleteMany?: (nodes: ProjectTreeNode[]) => void
      onSelectFile?: (relPath: string) => void
      onRunNodeContextAction?: (actionId: string, node: ProjectTreeNode) => void
      onRunBatchNodeContextAction?: (items: Array<{ actionId: string; node: ProjectTreeNode }>) => void
      onLoadNodeContextActions?: (node: ProjectTreeNode) => Promise<FileTreeContextAction[]>
      revealPath?: string | null
      onRevealPathConsumed?: () => void
      getFileHandlers?: (relPath: string) => PiframeFileHandlerContribution[]
      onOpenWith?: (node: ProjectTreeNode) => void
    }
  ): void {
    act(() => {
      root.render(
        <FileTreeSidebar
          project={PROJECT}
          recentProjects={[PROJECT]}
          tree={callbacks?.tree ?? SAMPLE_TREE}
          showHiddenFiles={showHiddenFiles}
          expandedFolders={callbacks?.expandedFolders}
          onExpandedFoldersChange={callbacks?.onExpandedFoldersChange}
          activeFilePath="test.txt"
          width={callbacks?.width ?? 230}
          onWidthChange={callbacks?.onWidthChange ?? vi.fn()}
          onSelectFile={callbacks?.onSelectFile ?? vi.fn()}
          onCreateFile={callbacks?.onCreateFile ?? vi.fn(async () => undefined)}
          onCreateFolder={vi.fn(async () => undefined)}
          onRename={callbacks?.onRename ?? vi.fn(async () => undefined)}
          onDuplicate={callbacks?.onDuplicate}
          onDuplicateMany={callbacks?.onDuplicateMany}
          onCopyEntries={callbacks?.onCopyEntries}
          onDelete={callbacks?.onDelete ?? vi.fn()}
          onDeleteMany={callbacks?.onDeleteMany}
          onMove={vi.fn(async () => undefined)}
          onRevealInFinder={vi.fn()}
          onImportDropped={vi.fn(async () => undefined)}
          onPickProject={vi.fn()}
          onSelectProject={vi.fn()}
          getFileHandlers={callbacks?.getFileHandlers}
          onOpenWith={callbacks?.onOpenWith}
          onRunNodeContextAction={callbacks?.onRunNodeContextAction}
          onRunBatchNodeContextAction={callbacks?.onRunBatchNodeContextAction}
          onLoadNodeContextActions={callbacks?.onLoadNodeContextActions}
          revealPath={callbacks?.revealPath}
          onRevealPathConsumed={callbacks?.onRevealPathConsumed}
        />
      )
    })
  }

  it('hides dotfiles and dot-directories by default and shows them when enabled', () => {
    expect(filterHiddenTreeNodes(SAMPLE_TREE, false).map((n) => n.name)).toEqual([
      'notes',
      'test.txt'
    ])
    expect(filterHiddenTreeNodes(SAMPLE_TREE, false)[0]!.children?.map((n) => n.name)).toEqual([
      'visible.md'
    ])
    expect(filterHiddenTreeNodes(SAMPLE_TREE, true)).toBe(SAMPLE_TREE)

    // Default (omitted -> false): hides .pi, .gitignore, and notes/.secret.md
    renderSidebar(false, { expandedFolders: ['notes'] })
    let labels = Array.from(container.querySelectorAll('.writing-tree-label-text')).map(
      (el) => el.textContent
    )
    expect(labels).toEqual(['notes', 'visible.md', 'test.txt'])

    // Enabled: shows dotfiles and dot-directories at root and inside folders
    renderSidebar(true, { expandedFolders: ['.pi', 'notes'], onExpandedFoldersChange: vi.fn() })
    labels = Array.from(container.querySelectorAll('.writing-tree-label-text')).map(
      (el) => el.textContent
    )
    expect(labels).toEqual([
      '.pi',
      'settings.json',
      'notes',
      '.secret.md',
      'visible.md',
      '.gitignore',
      'test.txt'
    ])
  })

  it('defaults folders to collapsed and persists open/close state via onExpandedFoldersChange', () => {
    const onExpandedFoldersChange = vi.fn()
    renderSidebar(true, { expandedFolders: [], onExpandedFoldersChange })

    // Initially all folders are collapsed
    expect(container.textContent).not.toContain('settings.json')
    expect(container.textContent).not.toContain('visible.md')

    // Clicking .pi requests expanding it
    const piTrigger = Array.from(container.querySelectorAll('.writing-tree-row.folder'))
      .find((row) => row.textContent?.includes('.pi'))
      ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    expect(piTrigger).not.toBeNull()
    act(() => {
      piTrigger!.click()
    })
    expect(onExpandedFoldersChange).toHaveBeenLastCalledWith(['.pi'])

    // Controlled re-render with ['.pi'] shows .pi children while notes stays collapsed
    renderSidebar(true, { expandedFolders: ['.pi'], onExpandedFoldersChange })
    expect(container.textContent).toContain('settings.json')
    expect(container.textContent).not.toContain('visible.md')

    // Clicking .pi again requests collapsing it
    act(() => {
      piTrigger!.click()
    })
    expect(onExpandedFoldersChange).toHaveBeenLastCalledWith([])
  })

  it('aligns folder and file rows with the same label + icon structure at equal depth', () => {
    renderSidebar(true, { expandedFolders: ['.pi', 'notes'] })

    // No separate .writing-tree-toggle button that shifts folder icons relative to file icons
    expect(container.querySelector('.writing-tree-toggle')).toBeNull()

    const rootFolderRow = container.querySelector('.writing-tree-row.folder') as HTMLDivElement
    const rootFileRows = Array.from(
      container.querySelectorAll('.writing-tree-row.file')
    ) as HTMLDivElement[]
    const rootFileRow = rootFileRows.find((row) => row.textContent?.includes('test.txt'))!
    const nestedFileRow = rootFileRows.find((row) => row.textContent?.includes('visible.md'))!

    expect(rootFolderRow.style.paddingLeft).toBe('0px')
    expect(rootFileRow.style.paddingLeft).toBe('0px')
    expect(nestedFileRow.style.paddingLeft).toBe('12px')

    // Both folder and file rows place their .writing-tree-icon inside .writing-tree-label
    const folderTrigger = rootFolderRow.querySelector(':scope > button.writing-tree-label')
    const fileTrigger = rootFileRow.querySelector(':scope > button.writing-tree-label')
    expect(folderTrigger?.querySelector(':scope > svg.writing-tree-icon')).not.toBeNull()
    expect(fileTrigger?.querySelector(':scope > svg.writing-tree-icon')).not.toBeNull()

    // Clicking the folder row collapses and re-expands its children
    expect(container.textContent).toContain('settings.json')
    act(() => {
      ;(folderTrigger as HTMLButtonElement).click()
    })
    expect(container.textContent).not.toContain('settings.json')
    act(() => {
      ;(folderTrigger as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('settings.json')
  })

  it('creates new files without an extension verbatim without appending .md', () => {
    const onCreateFile = vi.fn(async () => undefined)
    renderSidebar(false, { onCreateFile })

    const aside = container.querySelector('aside.writing-sidebar') as HTMLElement
    act(() => {
      aside.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })

    const newFileBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes('New file')
    )
    expect(newFileBtn).toBeDefined()
    act(() => {
      newFileBtn!.click()
    })

    const input = container.querySelector<HTMLInputElement>('input[aria-label="New file name"]')
    expect(input).not.toBeNull()
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      valueSetter?.call(input, 'scratch')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(onCreateFile).toHaveBeenCalledWith('', 'scratch')
  })

  it('allows renaming a markdown file to an extensionless name without re-appending .md', () => {
    const onRename = vi.fn(async () => undefined)
    renderSidebar(false, { expandedFolders: ['notes'], onRename })

    const mdRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('visible.md')
    )
    const trigger = mdRow?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    expect(trigger).not.toBeNull()

    act(() => {
      trigger!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 30 }))
    })

    const renameBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.trim() === 'Rename'
    )
    expect(renameBtn).toBeDefined()
    act(() => {
      renameBtn!.click()
    })

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Rename visible.md"]')
    expect(input).not.toBeNull()
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      valueSetter?.call(input, 'visible')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(onRename).toHaveBeenCalledWith('notes/visible.md', 'visible')
  })

  it('places a duplicated file immediately below in rename state, selects only the name before extension, and uses "Delete" label', async () => {
    const initialTree: ProjectTreeNode[] = [
      {
        path: 'notes',
        name: 'notes',
        kind: 'folder',
        extension: '',
        children: [
          { path: 'notes/alpha.md', name: 'alpha.md', kind: 'file', extension: 'md' },
          { path: 'notes/alpha-notes.md', name: 'alpha-notes.md', kind: 'file', extension: 'md' },
          { path: 'notes/zeta.md', name: 'zeta.md', kind: 'file', extension: 'md' }
        ]
      }
    ]

    const onRename = vi.fn(async () => undefined)
    let currentTree = initialTree
    const onDuplicate = vi.fn(async (relPath: string): Promise<ProjectTreeNode | null> => {
      const copyNode: ProjectTreeNode = {
        path: 'notes/alpha - Copy.md',
        name: 'alpha - Copy.md',
        kind: 'file',
        extension: 'md'
      }
      currentTree = [
        {
          ...initialTree[0]!,
          children: [
            initialTree[0]!.children![0]!,
            initialTree[0]!.children![1]!,
            copyNode,
            initialTree[0]!.children![2]!
          ]
        }
      ]
      renderSidebar(false, {
        tree: currentTree,
        expandedFolders: ['notes'],
        onRename,
        onDuplicate
      })
      expect(relPath).toBe('notes/alpha.md')
      return copyNode
    })

    renderSidebar(false, {
      tree: currentTree,
      expandedFolders: ['notes'],
      onRename,
      onDuplicate
    })

    // Folder context menu uses "Delete" (not "Delete folder")
    const folderTrigger = container
      .querySelector('.writing-tree-row.folder')
      ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    act(() => {
      folderTrigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 15, clientY: 15 })
      )
    })
    expect(
      Array.from(document.body.querySelectorAll('[role="menuitem"]')).map((el) =>
        el.textContent?.trim()
      )
    ).toContain('Delete')

    // File context menu includes Duplicate and uses "Delete" (not "Delete file")
    const alphaRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('alpha.md')
    )
    act(() => {
      alphaRow
        ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 }))
    })
    const fileMenuItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    )
    expect(fileMenuItems.map((el) => el.textContent?.trim())).toContain('Delete')
    expect(fileMenuItems.map((el) => el.textContent?.trim())).not.toContain('Delete file')
    const duplicateBtn = fileMenuItems.find((el) => el.textContent?.trim() === 'Duplicate')
    expect(duplicateBtn).toBeDefined()

    await act(async () => {
      duplicateBtn!.click()
      await Promise.resolve()
    })

    expect(onDuplicate).toHaveBeenCalledWith('notes/alpha.md')

    // Rename row appears immediately below alpha.md (before alpha-notes.md)
    const rows = Array.from(
      container.querySelectorAll('.writing-tree-row.file, .writing-tree-row.rename')
    )
    expect(rows.map((r) => (r.classList.contains('rename') ? '<RENAME>' : r.textContent))).toEqual([
      'alpha.md',
      '<RENAME>',
      'alpha-notes.md',
      'zeta.md'
    ])

    // Input is focused with "alpha - Copy" selected and ".md" left unselected
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Rename alpha - Copy.md"]'
    )
    expect(input).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(input!.value).toBe('alpha - Copy.md')
    expect(input!.selectionStart).toBe(0)
    expect(input!.selectionEnd).toBe('alpha - Copy'.length)

    // Committing a new name calls onRename on the duplicated path
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      valueSetter?.call(input, 'beta.md')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onRename).toHaveBeenCalledWith('notes/alpha - Copy.md', 'beta.md')
  })

  it('copies absolute and relative paths from file and folder context menus like VS Code', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })

    // Path formatting helpers handle POSIX and Windows project paths
    expect(formatNodeAbsolutePath('/Users/me/project', 'notes/visible.md')).toBe(
      '/Users/me/project/notes/visible.md'
    )
    expect(formatNodeAbsolutePath('/Users/me/project/', 'notes/visible.md')).toBe(
      '/Users/me/project/notes/visible.md'
    )
    expect(formatNodeRelativePath('/Users/me/project', 'notes/visible.md')).toBe('notes/visible.md')
    expect(formatNodeAbsolutePath('C:\\Users\\me\\project', 'notes/visible.md')).toBe(
      'C:\\Users\\me\\project\\notes\\visible.md'
    )
    expect(formatNodeRelativePath('C:\\Users\\me\\project', 'notes/visible.md')).toBe(
      'notes\\visible.md'
    )

    renderSidebar(false, { expandedFolders: ['notes'] })

    // Nested file: Copy path -> full path; Copy relative path -> project-relative path
    const fileRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('visible.md')
    )
    const fileTrigger = fileRow?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    act(() => {
      fileTrigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const copyPathBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Copy path')
    expect(copyPathBtn).toBeDefined()
    act(() => {
      copyPathBtn!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('/tmp/test-project/notes/visible.md')

    act(() => {
      fileTrigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const copyRelBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Copy relative path')
    expect(copyRelBtn).toBeDefined()
    act(() => {
      copyRelBtn!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('notes/visible.md')

    // Folder: Copy path -> full folder path; Copy relative path -> folder relative path
    const folderTrigger = container
      .querySelector('.writing-tree-row.folder')
      ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    act(() => {
      folderTrigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 15, clientY: 15 })
      )
    })
    const folderCopyPathBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Copy path')
    expect(folderCopyPathBtn).toBeDefined()
    act(() => {
      folderCopyPathBtn!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('/tmp/test-project/notes')

    act(() => {
      folderTrigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 15, clientY: 15 })
      )
    })
    const folderCopyRelBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Copy relative path')
    expect(folderCopyRelBtn).toBeDefined()
    act(() => {
      folderCopyRelBtn!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('notes')
  })

  it('supports Copy and Paste (folders only) for files and folders', async () => {
    const onCopyEntries = vi.fn(async () => [])
    const tree: ProjectTreeNode[] = [
      {
        path: 'src',
        name: 'src',
        kind: 'folder',
        extension: '',
        children: [{ path: 'src/app.ts', name: 'app.ts', kind: 'file', extension: 'ts' }]
      },
      {
        path: 'dest',
        name: 'dest',
        kind: 'folder',
        extension: '',
        children: []
      }
    ]

    renderSidebar(false, { tree, expandedFolders: ['src', 'dest'], onCopyEntries })

    const rowTrigger = (name: string): HTMLButtonElement => {
      const row = Array.from(container.querySelectorAll('.writing-tree-row')).find(
        (r) => r.querySelector('.writing-tree-label-text')?.textContent === name
      )
      return row!.querySelector<HTMLButtonElement>('button.writing-tree-label')!
    }

    // Paste on folder is disabled before anything is copied
    act(() => {
      rowTrigger('dest').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    let pasteBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Paste')
    expect(pasteBtn).toBeDefined()
    expect(pasteBtn!.disabled).toBe(true)

    // File context menu has Copy but does NOT have Paste
    act(() => {
      rowTrigger('app.ts').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const fileItems = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    )
    expect(fileItems.some((el) => el.textContent?.trim() === 'Paste')).toBe(false)
    const copyBtn = fileItems.find((el) => el.textContent?.trim() === 'Copy')!
    expect(copyBtn).toBeDefined()
    act(() => {
      copyBtn.click()
    })

    // Paste into dest folder calls onCopyEntries(['src/app.ts'], 'dest')
    act(() => {
      rowTrigger('dest').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    pasteBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Paste')
    expect(pasteBtn!.disabled).toBe(false)
    await act(async () => {
      pasteBtn!.click()
      await Promise.resolve()
    })
    expect(onCopyEntries).toHaveBeenCalledWith(['src/app.ts'], 'dest')

    // Copying a folder disables pasting into itself, but allows pasting into another folder
    act(() => {
      rowTrigger('src').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const copyFolderBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Copy')!
    act(() => {
      copyFolderBtn.click()
    })

    act(() => {
      rowTrigger('src').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const selfPasteBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Paste')!
    expect(selfPasteBtn.disabled).toBe(true)

    act(() => {
      rowTrigger('dest').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })
      )
    })
    const destPasteBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.trim() === 'Paste')!
    expect(destPasteBtn.disabled).toBe(false)
    await act(async () => {
      destPasteBtn.click()
      await Promise.resolve()
    })
    expect(onCopyEntries).toHaveBeenLastCalledWith(['src'], 'dest')
  })

  it('supports Cmd/Shift multi-selection and disables Rename, Reveal in Finder, Copy path, Copy relative path while allowing Make Private, Duplicate, Copy, and Delete', async () => {
    const onSelectFile = vi.fn()
    const onDuplicateMany = vi.fn(async () => [])
    const onCopyEntries = vi.fn(async () => [])
    const onDeleteMany = vi.fn()
    const onRunBatchNodeContextAction = vi.fn()

    const tree: ProjectTreeNode[] = [
      {
        path: 'folderA',
        name: 'folderA',
        kind: 'folder',
        extension: '',
        contextActions: [
          { id: 'make-folder-private', label: 'Make Folder Private', icon: 'lock', separatorBefore: true }
        ],
        children: [
          {
            path: 'folderA/child.md',
            name: 'child.md',
            kind: 'file',
            extension: 'md',
            contextActions: [
              { id: 'make-file-private', label: 'Make Private', icon: 'lock', separatorBefore: true }
            ]
          }
        ]
      },
      {
        path: 'a.md',
        name: 'a.md',
        kind: 'file',
        extension: 'md',
        contextActions: [
          { id: 'make-file-private', label: 'Make Private', icon: 'lock', separatorBefore: true }
        ]
      },
      {
        path: 'b.md',
        name: 'b.md',
        kind: 'file',
        extension: 'md',
        contextActions: [
          { id: 'make-file-private', label: 'Make Private', icon: 'lock', separatorBefore: true }
        ]
      }
    ]

    renderSidebar(false, {
      tree,
      expandedFolders: ['folderA'],
      onSelectFile,
      onDuplicate: vi.fn(async () => null),
      onDuplicateMany,
      onCopyEntries,
      onDeleteMany,
      onRunNodeContextAction: vi.fn(),
      onRunBatchNodeContextAction
    })

    const rowTrigger = (name: string): HTMLButtonElement => {
      const row = Array.from(container.querySelectorAll('.writing-tree-row')).find(
        (r) => r.querySelector('.writing-tree-label-text')?.textContent === name
      )
      return row!.querySelector<HTMLButtonElement>('button.writing-tree-label')!
    }

    // Plain click a.md -> selects anchor and opens file
    act(() => {
      rowTrigger('a.md').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onSelectFile).toHaveBeenCalledWith('a.md')
    onSelectFile.mockClear()

    // Cmd+click b.md does NOT automatically select the currently opened file (a.md)
    act(() => {
      rowTrigger('b.md').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
    })
    expect(onSelectFile).not.toHaveBeenCalled()
    expect(
      Array.from(container.querySelectorAll('.writing-tree-row.multi-selected')).map(
        (r) => r.querySelector('.writing-tree-label-text')?.textContent
      )
    ).toEqual(['b.md'])

    // Plain click a.md again to reset anchor to the opened file, then Shift+click folderA
    act(() => {
      rowTrigger('a.md').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    onSelectFile.mockClear()

    // Shift+click folderA -> selects range [folderA, child.md, a.md] starting from the opened file without opening/toggling
    act(() => {
      rowTrigger('folderA').dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true })
      )
    })
    expect(onSelectFile).not.toHaveBeenCalled()
    expect(
      Array.from(container.querySelectorAll('.writing-tree-row.multi-selected')).map(
        (r) => r.querySelector('.writing-tree-label-text')?.textContent
      )
    ).toEqual(['folderA', 'child.md', 'a.md'])

    // Cmd+click b.md -> toggles b.md into selection
    act(() => {
      rowTrigger('b.md').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
    })
    expect(
      Array.from(container.querySelectorAll('.writing-tree-row.multi-selected')).map(
        (r) => r.querySelector('.writing-tree-label-text')?.textContent
      )
    ).toEqual(['folderA', 'child.md', 'a.md', 'b.md'])

    // Right-click one of the selected rows -> multi-select menu
    act(() => {
      rowTrigger('a.md').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 })
      )
    })
    const byLabel = (label: string): HTMLButtonElement | undefined =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (el) => el.textContent?.trim() === label
      )

    expect(byLabel('Rename')?.disabled).toBe(true)
    expect(byLabel('Reveal in Finder')?.disabled).toBe(true)
    expect(byLabel('Copy path')?.disabled).toBe(true)
    expect(byLabel('Copy relative path')?.disabled).toBe(true)
    expect(byLabel('Make Private')?.disabled).toBe(false)
    expect(byLabel('Duplicate')?.disabled).toBe(false)
    expect(byLabel('Copy')?.disabled).toBe(false)
    expect(byLabel('Delete')?.disabled).toBe(false)

    // Make Private prunes child.md because folderA is already selected
    act(() => {
      byLabel('Make Private')!.click()
    })
    expect(onRunBatchNodeContextAction).toHaveBeenCalledWith([
      { actionId: 'make-folder-private', node: expect.objectContaining({ path: 'folderA' }) },
      { actionId: 'make-file-private', node: expect.objectContaining({ path: 'a.md' }) },
      { actionId: 'make-file-private', node: expect.objectContaining({ path: 'b.md' }) }
    ])

    // Delete prunes child.md and calls onDeleteMany with top-level selected nodes
    act(() => {
      rowTrigger('a.md').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 })
      )
    })
    act(() => {
      byLabel('Delete')!.click()
    })
    expect(onDeleteMany).toHaveBeenCalledWith([
      expect.objectContaining({ path: 'folderA' }),
      expect.objectContaining({ path: 'a.md' }),
      expect.objectContaining({ path: 'b.md' })
    ])

    // Duplicate prunes child.md and calls onDuplicateMany
    act(() => {
      rowTrigger('a.md').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 })
      )
    })
    await act(async () => {
      byLabel('Duplicate')!.click()
      await Promise.resolve()
    })
    expect(onDuplicateMany).toHaveBeenCalledWith(['folderA', 'a.md', 'b.md'])
  })

  it('shows "Open with…" in file context menu only when multiple handlers match', () => {
    const onOpenWith = vi.fn()
    const handlersForPath = (relPath: string): PiframeFileHandlerContribution[] =>
      relPath === 'test.txt'
        ? [
            {
              extensionId: 'ext-a',
              id: 'a',
              label: 'Viewer A',
              extensions: ['.txt'],
              entryUrl: 'piframe-ext://ext-a/a.mjs?v=1'
            },
            {
              extensionId: 'ext-b',
              id: 'b',
              label: 'Viewer B',
              extensions: ['.txt'],
              entryUrl: 'piframe-ext://ext-b/b.mjs?v=1'
            }
          ]
        : [
            {
              extensionId: 'ext-md',
              id: 'md',
              label: 'Markdown',
              extensions: ['.md'],
              entryUrl: 'piframe-ext://ext-md/md.mjs?v=1'
            }
          ]

    renderSidebar(false, { expandedFolders: ['notes'], getFileHandlers: handlersForPath, onOpenWith })

    // Single-handler file (.md): no "Open with…"
    const mdRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('visible.md')
    )
    act(() => {
      mdRow
        ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    expect(
      Array.from(document.body.querySelectorAll('[role="menuitem"]')).some((el) =>
        el.textContent?.includes('Open with')
      )
    ).toBe(false)

    // Multi-handler file (test.txt): shows "Open with…" and invokes callback
    const txtRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('test.txt')
    )
    act(() => {
      txtRow
        ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 }))
    })
    const openWithBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('Open with'))
    expect(openWithBtn).toBeDefined()
    act(() => {
      openWithBtn!.click()
    })
    expect(onOpenWith).toHaveBeenCalledWith(expect.objectContaining({ path: 'test.txt' }))
  })

  it('renders contributed node icon badges next to filetype/folder icons and file-layer context actions', () => {
    const onRunAction = vi.fn()
    const treeWithBadges: ProjectTreeNode[] = [
      {
        path: 'personal',
        name: 'personal',
        kind: 'folder',
        extension: '',
        badge: 'lock',
        protected: true,
        contextActions: [
          {
            id: 'make-folder-public',
            label: 'Make Folder Non-Private',
            icon: 'unlock',
            separatorBefore: true
          }
        ],
        children: [
          {
            path: 'personal/diary.md',
            name: 'diary.md',
            kind: 'file',
            extension: 'md',
            badge: 'lock',
            protected: true,
            contextActions: [
              { id: 'make-file-public', label: 'Make Non-Private', icon: 'unlock', separatorBefore: true }
            ]
          }
        ]
      }
    ]

    act(() => {
      root.render(
        <FileTreeSidebar
          project={PROJECT}
          recentProjects={[PROJECT]}
          tree={treeWithBadges}
          expandedFolders={['personal']}
          activeFilePath="personal/diary.md"
          width={230}
          onWidthChange={vi.fn()}
          onSelectFile={vi.fn()}
          onCreateFile={vi.fn(async () => undefined)}
          onCreateFolder={vi.fn(async () => undefined)}
          onRename={vi.fn(async () => undefined)}
          onDelete={vi.fn()}
          onMove={vi.fn(async () => undefined)}
          onRevealInFinder={vi.fn()}
          onImportDropped={vi.fn(async () => undefined)}
          onPickProject={vi.fn()}
          onSelectProject={vi.fn()}
          onRunNodeContextAction={onRunAction}
        />
      )
    })

    // Both folder and file render the contributed icon badge next to their icon, with no sidebar header lock button
    expect(container.querySelectorAll('.writing-tree-badge')).toHaveLength(2)
    expect(container.querySelector('.sidebar-header-lock')).toBeNull()

    // Right-clicking protected file shows contributed "Make Non-Private" action
    const diaryRow = container.querySelector('.writing-tree-row.file')
    act(() => {
      diaryRow
        ?.querySelector<HTMLButtonElement>('button.writing-tree-label')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const makeNonPrivateBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('Make Non-Private'))
    expect(makeNonPrivateBtn).toBeDefined()
    act(() => {
      makeNonPrivateBtn!.click()
    })
    expect(onRunAction).toHaveBeenCalledWith(
      'make-file-public',
      expect.objectContaining({ path: 'personal/diary.md' })
    )
  })

  it('resizes smoothly relative to the drag delta without jumping when offset by a left ribbon', () => {
    const onWidthChange = vi.fn()
    renderSidebar(false, { width: 230, onWidthChange })

    const aside = container.querySelector('aside.writing-sidebar') as HTMLElement
    vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue({
      x: 44,
      y: 38,
      left: 44,
      top: 38,
      width: 230,
      height: 600,
      right: 274,
      bottom: 638,
      toJSON: () => ({})
    })

    const grip = container.querySelector('.sidebar-grip') as HTMLDivElement
    expect(grip).not.toBeNull()

    // Start dragging from the grip at x = 274 (44px left ribbon + 230px sidebar)
    const PointerEventCtor = window.PointerEvent ?? MouseEvent
    act(() => {
      grip.dispatchEvent(new PointerEventCtor('pointerdown', { bubbles: true, button: 0, clientX: 274 }))
    })
    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointermove', { bubbles: true, clientX: 275 }))
    })
    expect(onWidthChange).toHaveBeenLastCalledWith(231)

    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointermove', { bubbles: true, clientX: 254 }))
    })
    expect(onWidthChange).toHaveBeenLastCalledWith(210)

    // Clamps to MIN_SIDEBAR_WIDTH (170) and MAX_SIDEBAR_WIDTH (420)
    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointermove', { bubbles: true, clientX: 100 }))
    })
    expect(onWidthChange).toHaveBeenLastCalledWith(170)

    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointermove', { bubbles: true, clientX: 800 }))
    })
    expect(onWidthChange).toHaveBeenLastCalledWith(420)

    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointerup', { bubbles: true }))
    })
    onWidthChange.mockClear()
    act(() => {
      window.dispatchEvent(new PointerEventCtor('pointermove', { bubbles: true, clientX: 300 }))
    })
    expect(onWidthChange).not.toHaveBeenCalled()
  })

  it('searches file and folder names only, ranks matches, and respects hidden-files filtering', () => {
    const nestedTree: ProjectTreeNode[] = [
      {
        path: 'alpha',
        name: 'alpha',
        kind: 'folder',
        extension: '',
        children: [
          {
            path: 'alpha/nested',
            name: 'nested',
            kind: 'folder',
            extension: '',
            children: [
              { path: 'alpha/nested/readme.md', name: 'readme.md', kind: 'file', extension: 'md' },
              { path: 'alpha/nested/my-alpha-doc.md', name: 'my-alpha-doc.md', kind: 'file', extension: 'md' }
            ]
          },
          { path: 'alpha/alpha-guide.md', name: 'alpha-guide.md', kind: 'file', extension: 'md' }
        ]
      },
      {
        path: '.alpha-hidden',
        name: '.alpha-hidden',
        kind: 'file',
        extension: ''
      }
    ]

    // Empty or whitespace-only query returns no results
    expect(searchProjectTreeNodes(nestedTree, '')).toEqual([])
    expect(searchProjectTreeNodes(nestedTree, '   ')).toEqual([])

    // Matches only node.name (does NOT match alpha/nested/readme.md when searching "alpha")
    const visibleOnly = filterHiddenTreeNodes(nestedTree, false)
    expect(searchProjectTreeNodes(visibleOnly, 'ALPHA').map((n) => n.path)).toEqual([
      'alpha',
      'alpha/alpha-guide.md',
      'alpha/nested/my-alpha-doc.md'
    ])

    // Including hidden files surfaces dotfiles matching by name
    expect(searchProjectTreeNodes(nestedTree, 'alpha').map((n) => n.path)).toEqual([
      'alpha',
      'alpha/alpha-guide.md',
      '.alpha-hidden',
      'alpha/nested/my-alpha-doc.md'
    ])
  })

  it('toggles animated search, shows path tooltip on hover, reveals file or Cmd-selects folder on click, and preserves state until cleared', () => {
    vi.useFakeTimers()
    try {
      const deepTree: ProjectTreeNode[] = [
        {
          path: 'projects',
          name: 'projects',
          kind: 'folder',
          extension: '',
          children: [
            {
              path: 'projects/spec',
              name: 'spec',
              kind: 'folder',
              extension: '',
              children: [
                {
                  path: 'projects/spec/roadmap.md',
                  name: 'roadmap.md',
                  kind: 'file',
                  extension: 'md'
                }
              ]
            },
            {
              path: 'projects/spec-notes',
              name: 'spec-notes',
              kind: 'folder',
              extension: '',
              children: [
                {
                  path: 'projects/spec-notes/draft.md',
                  name: 'draft.md',
                  kind: 'file',
                  extension: 'md'
                }
              ]
            }
          ]
        },
        {
          path: 'roadmap-old.md',
          name: 'roadmap-old.md',
          kind: 'file',
          extension: 'md'
        }
      ]

      const onSelectFile = vi.fn()
      const scrollIntoViewMock = vi.fn()
      const origScrollIntoView = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = scrollIntoViewMock

      try {
        renderSidebar(false, { tree: deepTree, onSelectFile })

        const toggleBtn = container.querySelector<HTMLButtonElement>(
          '.sidebar-header button.sidebar-search-toggle'
        )
        const searchShell = container.querySelector<HTMLDivElement>('.writing-sidebar-search-shell')
        const searchInput = container.querySelector<HTMLInputElement>(
          '.writing-sidebar-search input[type="search"]'
        )
        const treeNav = container.querySelector<HTMLElement>('nav.writing-tree')
        const resultsRegion = container.querySelector<HTMLDivElement>('.writing-search-results')

        expect(toggleBtn).not.toBeNull()
        expect(searchShell?.dataset.open).toBe('false')
        expect(toggleBtn?.getAttribute('aria-pressed')).toBe('false')
        expect(toggleBtn?.classList.contains('is-active')).toBe(false)
        expect(treeNav?.dataset.hidden).toBe('false')
        expect(resultsRegion?.dataset.active).toBe('false')

        const setSearchValue = (val: string): void => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
          act(() => {
            setter?.call(searchInput, val)
            searchInput!.dispatchEvent(new Event('input', { bubbles: true }))
          })
        }

        // Clicking search icon activates button, opens search field, focuses input, and keeps tree visible while empty
        act(() => {
          toggleBtn!.click()
        })
        expect(toggleBtn?.getAttribute('aria-pressed')).toBe('true')
        expect(toggleBtn?.classList.contains('is-active')).toBe(true)
        expect(searchShell?.dataset.open).toBe('true')
        expect(document.activeElement).toBe(searchInput)
        expect(treeNav?.dataset.hidden).toBe('false')
        expect(resultsRegion?.dataset.active).toBe('false')

        // Typing switches from tree to search results
        setSearchValue('roadmap')
        expect(treeNav?.dataset.hidden).toBe('true')
        expect(resultsRegion?.dataset.active).toBe('true')
        const fileResults = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.writing-search-row')
        )
        expect(fileResults.map((el) => el.dataset.searchPath)).toEqual([
          'roadmap-old.md',
          'projects/spec/roadmap.md'
        ])
        expect(fileResults[1]!.querySelector('.writing-search-row-name')?.textContent).toBe(
          'roadmap.md'
        )
        expect(fileResults[1]!.querySelector('svg.writing-tree-icon')).not.toBeNull()

        // Hovering a result row opens the app Tooltip with the full project-relative path
        const PointerEventCtor = window.PointerEvent ?? MouseEvent
        act(() => {
          fileResults[1]!.dispatchEvent(new PointerEventCtor('pointerover', { bubbles: true }))
          vi.advanceTimersByTime(160)
        })
        const tooltipEl = document.body.querySelector('[role="tooltip"]')
        expect(tooltipEl?.textContent).toBe('projects/spec/roadmap.md')

        // Clicking the nested file result opens it, closes search, expands ancestors, and scrolls it into view
        act(() => {
          fileResults[1]!.click()
        })
        expect(onSelectFile).toHaveBeenCalledWith('projects/spec/roadmap.md')
        expect(searchShell?.dataset.open).toBe('false')
        expect(toggleBtn?.getAttribute('aria-pressed')).toBe('false')
        expect(treeNav?.dataset.hidden).toBe('false')
        expect(resultsRegion?.dataset.active).toBe('false')
        const revealedFileRow = container.querySelector<HTMLElement>(
          '.writing-tree-row[data-tree-path="projects/spec/roadmap.md"]'
        )
        expect(revealedFileRow).not.toBeNull()
        expect(scrollIntoViewMock).toHaveBeenCalled()

        // Reopening search restores the exact previous query and results immediately
        act(() => {
          toggleBtn!.click()
        })
        expect(searchShell?.dataset.open).toBe('true')
        expect(searchInput?.value).toBe('roadmap')
        expect(treeNav?.dataset.hidden).toBe('true')
        expect(resultsRegion?.dataset.active).toBe('true')
        expect(container.querySelectorAll('.writing-search-row')).toHaveLength(2)

        // Toggling search icon off preserves state; toggling back on shows results immediately
        act(() => {
          toggleBtn!.click()
        })
        expect(searchShell?.dataset.open).toBe('false')
        expect(treeNav?.dataset.hidden).toBe('false')
        act(() => {
          toggleBtn!.click()
        })
        expect(searchShell?.dataset.open).toBe('true')
        expect(searchInput?.value).toBe('roadmap')
        expect(resultsRegion?.dataset.active).toBe('true')

        // Clicking a nested folder result does NOT open a file, expands ancestors, selects folder like Cmd+click, and scrolls it into view
        onSelectFile.mockClear()
        scrollIntoViewMock.mockClear()
        setSearchValue('spec-notes')
        const folderResult = container.querySelector<HTMLButtonElement>(
          '.writing-search-row[data-search-path="projects/spec-notes"]'
        )
        expect(folderResult).not.toBeNull()
        act(() => {
          folderResult!.click()
        })
        expect(onSelectFile).not.toHaveBeenCalled()
        expect(searchShell?.dataset.open).toBe('false')
        expect(treeNav?.dataset.hidden).toBe('false')
        const revealedFolderRow = container.querySelector<HTMLElement>(
          '.writing-tree-row[data-tree-path="projects/spec-notes"]'
        )
        expect(revealedFolderRow).not.toBeNull()
        expect(revealedFolderRow?.classList.contains('multi-selected')).toBe(true)
        expect(revealedFolderRow?.dataset.selected).toBe('true')
        // Target folder itself stays collapsed (only its ancestors were expanded)
        expect(
          container.querySelector('.writing-tree-row[data-tree-path="projects/spec-notes/draft.md"]')
        ).toBeNull()
        expect(scrollIntoViewMock).toHaveBeenCalled()

        // Reopening search restores "spec-notes" results, and clicking clear button clears results and returns to tree while keeping search open
        act(() => {
          toggleBtn!.click()
        })
        expect(searchInput?.value).toBe('spec-notes')
        expect(resultsRegion?.dataset.active).toBe('true')

        const clearBtn = container.querySelector<HTMLButtonElement>('.writing-sidebar-search-clear')
        expect(clearBtn).not.toBeNull()
        act(() => {
          clearBtn!.click()
        })
        expect(searchShell?.dataset.open).toBe('true')
        expect(searchInput?.value).toBe('')
        expect(treeNav?.dataset.hidden).toBe('false')
        expect(resultsRegion?.dataset.active).toBe('false')
        expect(container.querySelectorAll('.writing-search-row')).toHaveLength(0)
      } finally {
        Element.prototype.scrollIntoView = origScrollIntoView
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('fetches dynamic node context actions on right-click and renders cascading submenus', async () => {
    const onLoadNodeContextActions = vi.fn(async (): Promise<FileTreeContextAction[]> => [
      {
        id: 'ext:org:assoc',
        label: 'Associate to tactical goal',
        icon: 'connect',
        children: [{ id: 'ext:org:t1', label: 'Ship Lab', checked: false }]
      }
    ])
    const onRunNodeContextAction = vi.fn()

    renderSidebar(false, {
      expandedFolders: ['notes'],
      onLoadNodeContextActions,
      onRunNodeContextAction
    })

    const fileRow = Array.from(container.querySelectorAll('.writing-tree-row.file')).find((row) =>
      row.textContent?.includes('visible.md')
    )
    const trigger = fileRow?.querySelector<HTMLButtonElement>('button.writing-tree-label')
    expect(trigger).not.toBeNull()

    await act(async () => {
      trigger!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 25, clientY: 25 })
      )
      await Promise.resolve()
    })

    expect(onLoadNodeContextActions).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/visible.md' })
    )

    const parentItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('Associate to tactical goal'))
    expect(parentItem).toBeDefined()

    act(() => {
      parentItem!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      parentItem!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    })

    const childItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitemradio"], [role="menuitem"]')
    ).find((el) => el.textContent?.includes('Ship Lab'))
    expect(childItem).toBeDefined()
    expect(childItem!.getAttribute('aria-checked')).toBe('false')

    act(() => {
      childItem!.click()
    })

    expect(onRunNodeContextAction).toHaveBeenCalledWith(
      'ext:org:t1',
      expect.objectContaining({ path: 'notes/visible.md' })
    )
  })

  it('loads and runs dynamic project-root context actions when right-clicking empty sidebar space', async () => {
    const onLoadNodeContextActions = vi.fn(async (node: ProjectTreeNode): Promise<FileTreeContextAction[]> =>
      node.path === ''
        ? [
            { id: 'ext:office:new-excel', label: 'New Excel document', icon: 'table' },
            { id: 'ext:office:new-word', label: 'New Word document', icon: 'fileText' }
          ]
        : []
    )
    const onRunNodeContextAction = vi.fn()

    renderSidebar(false, {
      onLoadNodeContextActions,
      onRunNodeContextAction
    })

    const aside = container.querySelector<HTMLElement>('aside.writing-sidebar')!
    expect(aside).not.toBeNull()

    await act(async () => {
      aside.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 200 })
      )
      await Promise.resolve()
    })

    expect(onLoadNodeContextActions).toHaveBeenCalledWith(
      expect.objectContaining({ path: '', kind: 'folder' })
    )

    const excelItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => el.textContent?.includes('New Excel document'))
    expect(excelItem).toBeDefined()

    act(() => {
      excelItem!.click()
    })

    expect(onRunNodeContextAction).toHaveBeenCalledWith(
      'ext:office:new-excel',
      expect.objectContaining({ path: '', kind: 'folder' })
    )
  })

  it('does not apply file-other dimming class to non-Markdown files', () => {
    renderSidebar(true, { expandedFolders: ['.pi'] })

    const gitignoreRow = container.querySelector<HTMLElement>('.writing-tree-row[data-tree-path=".gitignore"]')
    const txtRow = container.querySelector<HTMLElement>('.writing-tree-row[data-tree-path="test.txt"]')
    const jsonRow = container.querySelector<HTMLElement>('.writing-tree-row[data-tree-path=".pi/settings.json"]')
    const folderRow = container.querySelector<HTMLElement>('.writing-tree-row[data-tree-path=".pi"]')

    expect(gitignoreRow).not.toBeNull()
    expect(txtRow).not.toBeNull()
    expect(jsonRow).not.toBeNull()
    expect(folderRow).not.toBeNull()

    for (const row of [gitignoreRow!, txtRow!, jsonRow!, folderRow!]) {
      expect(row.classList.contains('file-other')).toBe(false)
      expect(row.classList.contains('ignored')).toBe(false)
    }
  })

  it('applies the ignored class to gitignored folders, files, and sidebar search results', () => {
    const ignoredTree: ProjectTreeNode[] = [
      {
        path: 'dist',
        name: 'dist',
        kind: 'folder',
        extension: '',
        ignored: true,
        children: [
          {
            path: 'dist/bundle.js',
            name: 'bundle.js',
            kind: 'file',
            extension: 'js',
            ignored: true
          }
        ]
      },
      {
        path: 'debug.log',
        name: 'debug.log',
        kind: 'file',
        extension: 'log',
        ignored: true
      },
      {
        path: 'notes.md',
        name: 'notes.md',
        kind: 'file',
        extension: 'md'
      }
    ]

    renderSidebar(true, { tree: ignoredTree, expandedFolders: ['dist'] })

    expect(
      container.querySelector('.writing-tree-row[data-tree-path="dist"]')?.classList.contains('ignored')
    ).toBe(true)
    expect(
      container
        .querySelector('.writing-tree-row[data-tree-path="dist/bundle.js"]')
        ?.classList.contains('ignored')
    ).toBe(true)
    expect(
      container
        .querySelector('.writing-tree-row[data-tree-path="debug.log"]')
        ?.classList.contains('ignored')
    ).toBe(true)
    expect(
      container
        .querySelector('.writing-tree-row[data-tree-path="notes.md"]')
        ?.classList.contains('ignored')
    ).toBe(false)

    // Open search and verify search results preserve ignored class
    const searchToggle = container.querySelector<HTMLButtonElement>('button.sidebar-search-toggle')!
    act(() => {
      searchToggle.click()
    })
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      nativeSetter?.call(input, 'd')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(
      container.querySelector('.writing-search-row[data-search-path="dist"]')?.classList.contains('ignored')
    ).toBe(true)
    expect(
      container
        .querySelector('.writing-search-row[data-search-path="debug.log"]')
        ?.classList.contains('ignored')
    ).toBe(true)
    expect(
      container
        .querySelector('.writing-search-row[data-search-path="notes.md"]')
        ?.classList.contains('ignored')
    ).toBe(false)
  })
})
