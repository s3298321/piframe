// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiframeFileHandlerContribution,
  VaultInfo,
  VaultTreeNode
} from '../../src/shared/types'
import FileTreeSidebar, {
  filterHiddenTreeNodes
} from '../../src/renderer/sidebar/FileTreeSidebar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VAULT: VaultInfo = {
  path: '/tmp/test-vault',
  name: 'test-vault',
  lastOpenedAt: 1
}

const SAMPLE_TREE: VaultTreeNode[] = [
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
      width?: number
      onWidthChange?: (width: number) => void
      expandedFolders?: string[]
      onExpandedFoldersChange?: (expandedFolders: string[]) => void
      onCreateFile?: (parentRelPath: string, name: string) => Promise<void>
      onRename?: (relPath: string, newName: string) => Promise<void>
      getFileHandlers?: (relPath: string) => PiframeFileHandlerContribution[]
      onOpenWith?: (node: VaultTreeNode) => void
    }
  ): void {
    act(() => {
      root.render(
        <FileTreeSidebar
          vault={VAULT}
          recentVaults={[VAULT]}
          tree={SAMPLE_TREE}
          showHiddenFiles={showHiddenFiles}
          expandedFolders={callbacks?.expandedFolders}
          onExpandedFoldersChange={callbacks?.onExpandedFoldersChange}
          activeFilePath="test.txt"
          width={callbacks?.width ?? 230}
          onWidthChange={callbacks?.onWidthChange ?? vi.fn()}
          onSelectFile={vi.fn()}
          onCreateFile={callbacks?.onCreateFile ?? vi.fn(async () => undefined)}
          onCreateFolder={vi.fn(async () => undefined)}
          onRename={callbacks?.onRename ?? vi.fn(async () => undefined)}
          onDelete={vi.fn()}
          onMove={vi.fn(async () => undefined)}
          onRevealInFinder={vi.fn()}
          onImportDropped={vi.fn(async () => undefined)}
          onPickVault={vi.fn()}
          onSelectVault={vi.fn()}
          getFileHandlers={callbacks?.getFileHandlers}
          onOpenWith={callbacks?.onOpenWith}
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
    const treeWithBadges: VaultTreeNode[] = [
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
          vault={VAULT}
          recentVaults={[VAULT]}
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
          onPickVault={vi.fn()}
          onSelectVault={vi.fn()}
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
})
