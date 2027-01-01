// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountWorkspace from '../src/renderer/workspace'
import type { AuthoringCourse, WorkspaceExtensionContext } from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('piframe-opencourse-creator UI workspace', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    window.localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('lists created courses, renders learner-free overview with Edit/Export/Delete, and switches between Manual and AI modes', async () => {
    const openChat = vi.fn()
    const askAbout = vi.fn()
    const eventHandlers = new Set<
      (e: { extensionId: string; event: string; payload?: unknown }) => void
    >()

    const authoringData: AuthoringCourse = {
      document: {
        version: 1,
        courseId: 'c-created',
        revision: 1,
        importedAt: '2026-12-23T00:00:00.000Z',
        source: 'created',
        attachments: [],
        manifest: {
          schema_version: '1.9',
          slug: 'rust-basics',
          title: 'Rust Basics',
          version: '0.3.0',
          tags: ['demo', 'probability', 'python'],
          description: 'Learn ownership and borrowing.',
          modules: [
            {
              nodeId: '11111111-1111-4111-8111-111111111111',
              slug: 'ownership',
              title: 'Ownership',
              lessons: [
                {
                  nodeId: '22222222-2222-4222-8222-222222222222',
                  slug: 'moves',
                  title: 'Move Semantics',
                  blocks: [
                    {
                      nodeId: '33333333-3333-4333-8333-333333333333',
                      slug: 'intro',
                      type: 'markdown',
                      content: 'Every value has a single owner.'
                    }
                  ]
                }
              ]
            }
          ]
        }
      },
      draft: {
        courseId: 'c-created',
        baseRevision: 1,
        draftVersion: 0,
        dirty: false,
        manifest: {
          schema_version: '1.9',
          slug: 'rust-basics',
          title: 'Rust Basics',
          version: '0.3.0',
          tags: ['demo', 'probability', 'python'],
          description: 'Learn ownership and borrowing.',
          modules: [
            {
              nodeId: '11111111-1111-4111-8111-111111111111',
              slug: 'ownership',
              title: 'Ownership',
              lessons: [
                {
                  nodeId: '22222222-2222-4222-8222-222222222222',
                  slug: 'moves',
                  title: 'Move Semantics',
                  blocks: [
                    {
                      nodeId: '33333333-3333-4333-8333-333333333333',
                      slug: 'intro',
                      type: 'markdown',
                      content: 'Every value has a single owner.'
                    }
                  ]
                }
              ]
            }
          ]
        }
      }
    }

    const rpcCall = vi.fn(async (method: string) => {
      switch (method) {
        case 'context.setActiveView':
          return { ok: true }
        case 'courses.list':
          return [
            {
              courseId: 'c-created',
              slug: 'rust-basics',
              title: 'Rust Basics',
              version: '0.3.0',
              source: 'created',
              description: 'Learn ownership and borrowing.',
              lessonCount: 1,
              projectCount: 0,
              hasNotebook: false
            }
          ]
        case 'courses.get':
          return {
            ...authoringData.document.manifest!,
            courseId: 'c-created',
            revision: 1,
            source: 'created',
            flatLessons: [
              {
                moduleId: '11111111-1111-4111-8111-111111111111',
                moduleTitle: 'Ownership',
                lessonId: '22222222-2222-4222-8222-222222222222',
                title: 'Move Semantics',
                index: 0
              }
            ],
            flatItems: [
              {
                kind: 'lesson',
                moduleId: '11111111-1111-4111-8111-111111111111',
                moduleTitle: 'Ownership',
                lessonId: '22222222-2222-4222-8222-222222222222',
                title: 'Move Semantics',
                index: 0
              }
            ],
            totalMinutes: 15,
            lessonCount: 1,
            projectCount: 0,
            flashcardCount: 0,
            hasNotebook: false,
            hasPythonContent: false
          }
        case 'editor.open':
        case 'editor.get':
          return authoringData
        case 'editor.discard':
          return { removed: false }
        default:
          return null
      }
    })

    const ctx: WorkspaceExtensionContext = {
      kind: 'workspace',
      extensionId: 'piframe-opencourse-creator',
      workspaceId: 'opencourse-creator',
      projectPath: '/tmp/project',
      theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
      textScale: 1,
      rpc: {
        call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
        onEvent: (handler) => {
          eventHandlers.add(handler)
          return () => eventHandlers.delete(handler)
        }
      },
      settings: {
        getAll: async () => ({}),
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        reset: async () => {}
      },
      chat: { askAbout, openChat },
      onSelectFile: vi.fn(),
      onOpenSettings: vi.fn()
    }

    let unmount!: () => void
    act(() => {
      unmount = mountWorkspace(container, ctx)
    })
    await flush()

    // 1. Library view shows created course + version badge + Edit button, circular + rail button, no top title or Create button, no progress bar
    expect(container.querySelector('.library-head h1')).toBeNull()
    expect(container.querySelector('input[aria-label="Search created courses"]')).not.toBeNull()
    expect(container.textContent).toContain('Rust Basics')
    expect(container.textContent).toContain('v0.3.0')
    expect(container.querySelector('.library-head .actions')).toBeNull()
    expect(container.querySelector('.library-add-button')).not.toBeNull()
    expect(container.querySelector('.progress-bar')).toBeNull()

    // 2. Click course card -> Overview view (Edit, Export ZIP, Delete — NO Start course / Review)
    act(() => {
      container.querySelector<HTMLElement>('.course-card')!.click()
    })
    await flush()

    expect(container.textContent).toContain('Edit course')
    expect(container.textContent).toContain('Export ZIP')
    expect(container.textContent).toContain('Delete course')
    expect(container.textContent).not.toContain('Start course')
    expect(container.textContent).not.toContain('Review')
    expect(container.textContent).not.toContain('Python notebook')
    const overviewTagItems = Array.from(container.querySelectorAll('.overview-tags > li .pf-badge'))
    expect(overviewTagItems.map((el) => el.textContent)).toEqual(['demo', 'probability', 'python'])

    // 3. Click Edit course -> Manual editor opens with Version field and Live Preview
    const editBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Edit course')
    )!
    act(() => {
      editBtn.click()
    })
    await flush()

    const versionInput = container.querySelector<HTMLInputElement>('input[aria-label="Course version"]')!
    expect(versionInput).toBeTruthy()
    expect(versionInput.value).toBe('0.3.0')
    expect(container.querySelector<HTMLElement>('.author-form')?.hidden).toBe(false)
    expect(container.querySelector('.crumbs a')?.textContent?.trim()).toBe('← Course overview')

    // 4. Switch to AI mode -> Form hides and piframe's Pi SideChatPanel opens automatically
    const aiRadio = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
      (b) => b.textContent?.trim() === 'AI'
    )!
    act(() => {
      aiRadio.click()
    })
    await flush()

    expect(openChat).toHaveBeenCalledTimes(1)
    expect(container.querySelector<HTMLElement>('.author-form')?.hidden).toBe(true)

    // 5. Back from editor entered via overview returns to overview, then back to library
    act(() => {
      container.querySelector<HTMLElement>('.crumbs a')!.click()
    })
    await flush()
    expect(container.textContent).toContain('Edit course')

    act(() => {
      container.querySelector<HTMLElement>('.crumbs a')!.click()
    })
    await flush()
    expect(container.querySelector('.course-card-edit-btn')).not.toBeNull()

    // 6. Entering edit mode directly from the course card Edit button returns to the library screen
    act(() => {
      container.querySelector<HTMLButtonElement>('.course-card-edit-btn')!.click()
    })
    await flush()

    expect(container.querySelector('input[aria-label="Course version"]')).not.toBeNull()
    expect(container.querySelector('.crumbs a')?.textContent?.trim()).toBe('← All courses')

    act(() => {
      container.querySelector<HTMLElement>('.crumbs a')!.click()
    })
    await flush()

    expect(container.querySelector('input[aria-label="Search created courses"]')).not.toBeNull()
    expect(container.querySelector('.course-card')).not.toBeNull()
    expect(container.textContent).not.toContain('Edit course')

    act(() => {
      unmount()
    })
  })

  it('strips default list bullets and padding from overview tags in styles.css', () => {
    const css = readFileSync(resolve(__dirname, '../src/renderer/styles.css'), 'utf8')
    const match = css.match(/\.occ-root\s+\.overview-tags\s*\{([^}]*)\}/)
    expect(match).not.toBeNull()
    const ruleBody = match![1]
    expect(ruleBody).toMatch(/list-style\s*:\s*none\b/)
    expect(ruleBody).toMatch(/padding\s*:\s*0\b/)
    expect(css).toMatch(/\.occ-root\s+\.overview-tags\s+\.pf-badge\s*\{[^}]*margin\s*:\s*0\b/)
  })
})
