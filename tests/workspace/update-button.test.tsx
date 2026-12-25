// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateInfo } from '../../src/shared/types'
import UpdateButton from '../../src/renderer/components/UpdateButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('UpdateButton', () => {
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
    delete (window as { piframe?: unknown }).piframe
  })

  function mountWith(initial: AppUpdateInfo, onOpenSettings?: () => void) {
    let listener: ((info: AppUpdateInfo) => void) | null = null
    const installUpdate = vi.fn(async () => initial)
    const openExternal = vi.fn(async () => undefined)
    ;(window as unknown as { piframe: unknown }).piframe = {
      app: {
        getUpdate: vi.fn(async () => initial),
        onUpdateChanged: vi.fn((cb: (info: AppUpdateInfo) => void) => {
          listener = cb
          return () => {
            listener = null
          }
        }),
        installUpdate,
        openExternal
      }
    }
    act(() => {
      root.render(<UpdateButton onOpenSettings={onOpenSettings} />)
    })
    return {
      installUpdate,
      openExternal,
      emit: (next: AppUpdateInfo) => {
        act(() => {
          listener?.(next)
        })
      }
    }
  }

  const baseInfo: AppUpdateInfo = {
    status: { state: 'idle' },
    automatic: false,
    currentVersion: '0.1.0',
    checkedAt: null,
    downloadUrl: 'https://github.com/s3298321/piframe/releases'
  }

  it('renders nothing for idle, checking, current, or missing preload API', async () => {
    ;(window as unknown as { piframe: unknown }).piframe = { app: {} }
    act(() => {
      root.render(<UpdateButton />)
    })
    await flushReact()
    expect(container.querySelector('.update-chip')).toBeNull()

    const { emit } = mountWith(baseInfo)
    await flushReact()
    expect(container.querySelector('.update-chip')).toBeNull()

    emit({ ...baseInfo, status: { state: 'checking' } })
    expect(container.querySelector('.update-chip')).toBeNull()

    emit({ ...baseInfo, status: { state: 'current' } })
    expect(container.querySelector('.update-chip')).toBeNull()
  })

  it('renders Update chip and menu actions for available (installable and non-installable), downloading, ready, and failed states', async () => {
    const onOpenSettings = vi.fn()
    const { emit, installUpdate, openExternal } = mountWith(
      {
        ...baseInfo,
        status: {
          state: 'available',
          version: '0.2.0',
          size: 142_000_000,
          notesUrl: 'https://github.com/s3298321/piframe/releases/tag/v0.2.0',
          installable: true
        }
      },
      onOpenSettings
    )
    await flushReact()

    const chip = container.querySelector<HTMLButtonElement>('button.update-chip')!
    expect(chip).not.toBeNull()
    expect(chip.textContent).toContain('Update')

    // Open menu and trigger install
    await act(async () => {
      chip.click()
    })
    await flushReact()

    const menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    const labels = menuItems.map((b) => b.textContent ?? '')
    expect(labels.some((l) => l.includes('Install piframe 0.2.0 and restart'))).toBe(true)
    expect(labels.some((l) => l.includes('What’s new'))).toBe(true)
    expect(labels.some((l) => l.includes('Update settings'))).toBe(true)

    const installItem = menuItems.find((b) => b.textContent?.includes('Install piframe 0.2.0'))!
    await act(async () => {
      installItem.click()
    })
    expect(installUpdate).toHaveBeenCalledTimes(1)

    // Re-open menu and trigger What's new
    await act(async () => {
      chip.click()
    })
    await flushReact()
    const notesItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((b) => b.textContent?.includes('What’s new'))!
    await act(async () => {
      notesItem.click()
    })
    expect(openExternal).toHaveBeenCalledWith(
      'https://github.com/s3298321/piframe/releases/tag/v0.2.0'
    )

    // Re-open menu and trigger Update settings
    await act(async () => {
      chip.click()
    })
    await flushReact()
    const settingsItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((b) => b.textContent?.includes('Update settings'))!
    await act(async () => {
      settingsItem.click()
    })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)

    // Non-installable available -> Download link
    emit({
      ...baseInfo,
      status: {
        state: 'available',
        version: '0.2.0',
        size: 142_000_000,
        notesUrl: 'https://github.com/s3298321/piframe/releases/tag/v0.2.0',
        installable: false,
        reason: 'Move piframe to Applications.'
      }
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button.update-chip')!.click()
    })
    await flushReact()
    const dlItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((b) => b.textContent?.includes('Download piframe 0.2.0'))!
    expect(dlItem).not.toBeUndefined()
    await act(async () => {
      dlItem.click()
    })
    expect(openExternal).toHaveBeenCalledWith(baseInfo.downloadUrl)

    // Downloading -> percentage label
    emit({
      ...baseInfo,
      status: { state: 'downloading', version: '0.2.0', received: 40, total: 100 }
    })
    expect(container.querySelector('button.update-chip')?.textContent).toContain('Updating 40%')

    // Ready -> Restart to update
    emit({ ...baseInfo, status: { state: 'ready', version: '0.2.0' } })
    expect(container.querySelector('button.update-chip')?.textContent).toContain('Restart to update')

    // Error with version -> Update failed + .failed class
    emit({
      ...baseInfo,
      status: { state: 'error', version: '0.2.0', message: 'Signature mismatch.' }
    })
    const failedChip = container.querySelector('button.update-chip')!
    expect(failedChip.className).toContain('failed')
    expect(failedChip.textContent).toContain('Update failed')
  })
})
