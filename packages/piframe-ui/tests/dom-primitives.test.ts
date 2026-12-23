import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachTooltip,
  createBadge,
  createBanner,
  createButton,
  createFilePaneHeader,
  createFindBar,
  createPasswordInput,
  createReadingSizePill,
  createSegmentedControl,
  createSettingsCard,
  createSettingsHeader,
  createSettingsRow,
  createSettingsStack,
  createStateCard
} from '../src/dom/index'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('@piframe/ui vanilla DOM primitives', () => {
  it('creates buttons, password inputs, badges, banners, and state cards with .pf-* classes', () => {
    const onClick = vi.fn()
    const btn = createButton({
      label: 'Unlock',
      icon: 'unlock',
      variant: 'primary',
      onClick
    })
    document.body.appendChild(btn)
    expect(btn.classList.contains('pf-btn')).toBe(true)
    expect(btn.classList.contains('pf-btn--primary')).toBe(true)
    expect(btn.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.7')
    btn.click()
    expect(onClick).toHaveBeenCalledTimes(1)

    const pwd = createPasswordInput({ placeholder: 'Passphrase' })
    document.body.appendChild(pwd.element)
    expect(pwd.input.type).toBe('password')
    pwd.toggleButton.click()
    expect(pwd.input.type).toBe('text')

    const badge = createBadge({ label: 'Unlocked', tone: 'ok' })
    expect(badge.classList.contains('pf-badge--ok')).toBe(true)

    const banner = createBanner({ message: 'Conflict detected', tone: 'warn', variant: 'bar' })
    expect(banner.classList.contains('pf-banner--warn')).toBe(true)
    expect(banner.classList.contains('pf-banner--bar')).toBe(true)

    const state = createStateCard({
      icon: 'warning',
      title: 'Binary file',
      description: 'Cannot edit binary content.',
      centered: true
    })
    expect(state.classList.contains('pf-state-wrap')).toBe(true)
    expect(state.querySelector('.pf-state-card-title')?.textContent).toBe('Binary file')
  })

  it('creates FilePaneHeader with working options menu, SegmentedControl, FindBar, ReadingSizePill, and Settings', () => {
    const onSelect = vi.fn()
    const onMode = vi.fn()
    const onScale = vi.fn()

    const seg = createSegmentedControl({
      ariaLabel: 'Mode',
      value: 'rendered',
      items: [
        { value: 'rendered', label: 'Rendered', icon: 'image' },
        { value: 'code', label: 'Code', icon: 'code' }
      ],
      onChange: onMode
    })

    const header = createFilePaneHeader({
      title: 'diagram.svg',
      badge: 'SVG',
      center: seg.element,
      getMenuItems: () => [{ id: 'reveal', label: 'Reveal in Finder', onSelect }]
    })
    document.body.appendChild(header.element)

    const codeBtn = seg.element.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]!
    codeBtn.click()
    expect(onMode).toHaveBeenCalledWith('code')

    header.menuTrigger!.click()
    const item = document.body.querySelector<HTMLButtonElement>('.pf-menu-item')!
    expect(item.textContent).toBe('Reveal in Finder')
    item.click()
    expect(onSelect).toHaveBeenCalledTimes(1)

    const reading = createReadingSizePill({ scale: 1, onChange: onScale })
    document.body.appendChild(reading.element)
    reading.element.querySelector<HTMLButtonElement>('.pf-reading-size-smaller')!.click()
    expect(onScale).toHaveBeenCalledWith(0.9)

    const find = createFindBar({
      variant: 'floating',
      onInput: () => {},
      onNext: () => {},
      onPrev: () => {},
      onClose: () => {}
    })
    expect(find.element.classList.contains('pf-find-bar--floating')).toBe(true)

    const stack = createSettingsStack()
    stack.append(
      createSettingsHeader({ title: 'Private Files', lead: 'Encrypted files' }),
      createSettingsCard()
    )
    stack.lastElementChild!.append(createSettingsRow({ title: 'Status' }))
    expect(stack.querySelector('.pf-settings-header h3')?.textContent).toBe('Private Files')

    header.destroy()
    seg.destroy()
  })

  it('attaches and cleans up tooltips via piframe:tooltip protocol', () => {
    const btn = document.createElement('button')
    document.body.appendChild(btn)
    const tip = attachTooltip(btn, 'Zoom in', 0)

    btn.dispatchEvent(new FocusEvent('focus'))
    const bubble = document.body.querySelector('.pf-tooltip')
    expect(bubble?.textContent).toBe('Zoom in')

    tip.update('Zoom out')
    expect(bubble?.textContent).toBe('Zoom out')

    tip.destroy()
    expect(document.body.querySelector('.pf-tooltip')).toBeNull()
  })
})
