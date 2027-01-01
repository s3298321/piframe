import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  ContextMenu,
  DatePicker,
  Disclosure,
  FilePaneHeader,
  FindBar,
  Icon,
  IconButton,
  Input,
  Menu,
  PasswordInput,
  PillBar,
  SearchInput,
  SegmentedControl,
  Select,
  SettingsCard,
  SettingsHeader,
  SettingsScopeSwitch,
  SettingsStack,
  Switch,
  Textarea,
  TimePicker
} from '../src/react/index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let cleanupFns: Array<() => void> = []

function mount(element: React.ReactElement): HTMLDivElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  cleanupFns.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return host
}

afterEach(() => {
  for (const fn of cleanupFns) fn()
  cleanupFns = []
  document.body.innerHTML = ''
})

describe('@piframe/ui React primitives', () => {
  it('renders Button and IconButton with canonical .pf-* classes and 1.7 stroke icons', () => {
    const onClick = vi.fn()
    const host = mount(
      <div>
        <Button variant="secondary" size="sm" icon="save" onClick={onClick}>
          Save
        </Button>
        <IconButton icon="close" aria-label="Close" onClick={onClick} />
      </div>
    )
    const btn = host.querySelector('.pf-btn--secondary.pf-btn--sm') as HTMLButtonElement
    expect(btn).not.toBeNull()
    expect(btn.textContent).toBe('Save')
    expect(btn.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.7')
    act(() => btn.click())
    expect(onClick).toHaveBeenCalledTimes(1)

    const iconBtn = host.querySelector('.pf-icon-btn') as HTMLButtonElement
    expect(iconBtn.getAttribute('aria-label')).toBe('Close')
  })

  it('supports Switch, SearchInput clear button, and PasswordInput visibility toggle', () => {
    const onChecked = vi.fn()
    const onSearch = vi.fn()
    const host = mount(
      <div>
        <Switch checked={false} aria-label="Wrap" onCheckedChange={onChecked} />
        <SearchInput value="abc" onValueChange={onSearch} />
        <PasswordInput defaultValue="secret" aria-label="Password" />
      </div>
    )

    const sw = host.querySelector('[role="switch"]') as HTMLButtonElement
    act(() => sw.click())
    expect(onChecked).toHaveBeenCalledWith(true)

    const clear = host.querySelector('.pf-search-clear') as HTMLButtonElement
    act(() => clear.click())
    expect(onSearch).toHaveBeenCalledWith('')

    const pwd = host.querySelector('input[aria-label="Password"]') as HTMLInputElement
    expect(pwd.type).toBe('password')
    const toggle = host.querySelector('.pf-password .pf-icon-btn') as HTMLButtonElement
    act(() => toggle.click())
    expect(pwd.type).toBe('text')
  })

  it('renders SegmentedControl, Disclosure, Banner, Badge, and Settings layout', () => {
    const onSeg = vi.fn()
    const onScope = vi.fn()
    const host = mount(
      <SettingsStack>
        <SettingsHeader
          title="Markdown"
          lead="Configure markdown options."
          actions={
            <SettingsScopeSwitch
              value="project"
              projectScopeValue="project"
              globalScopeValue="user"
              onChange={onScope}
            />
          }
        />
        <SettingsCard>
          <SegmentedControl
            ariaLabel="View mode"
            value="rendered"
            options={[
              { value: 'rendered', label: 'Rendered' },
              { value: 'code', label: 'Code' }
            ]}
            onChange={onSeg}
          />
          <Banner tone="warn">Heads up</Banner>
          <Badge tone="ok">Ready</Badge>
          <Disclosure title="Advanced">
            <p>Hidden details</p>
          </Disclosure>
        </SettingsCard>
      </SettingsStack>
    )

    const scopeButtons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    )
    expect(scopeButtons.map((b) => b.textContent?.trim())).toEqual(['This Project', 'Global'])
    expect(scopeButtons[0]!.getAttribute('aria-pressed')).toBe('true')
    act(() => scopeButtons[1]!.click())
    expect(onScope).toHaveBeenCalledWith('user')

    const codeRadio = Array.from(host.querySelectorAll('[role="radio"]')).find(
      (el) => el.textContent === 'Code'
    ) as HTMLButtonElement
    act(() => codeRadio.click())
    expect(onSeg).toHaveBeenCalledWith('code')

    const disclosureBtn = host.querySelector('.pf-disclosure-toggle') as HTMLButtonElement
    expect(disclosureBtn.getAttribute('aria-expanded')).toBe('false')
    act(() => disclosureBtn.click())
    expect(disclosureBtn.getAttribute('aria-expanded')).toBe('true')
  })

  it('supports SettingsScopeSwitch projectLabel and projectDisabled props', () => {
    const onScope = vi.fn()
    const host = mount(
      <SettingsScopeSwitch
        value="user"
        projectLabel="Current Project"
        projectDisabled
        onChange={onScope}
      />
    )
    const buttons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.pf-settings-scope-switch button')
    )
    expect(buttons[0]!.textContent?.trim()).toBe('Current Project')
    expect(buttons[0]!.disabled).toBe(true)
    expect(buttons[1]!.disabled).toBe(false)
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true')
  })

  it('renders ConfirmDialog via portal with Escape cancel and safe focus on Cancel', () => {
    const onResult = vi.fn()
    mount(
      <ConfirmDialog
        request={{
          title: 'Delete file?',
          detail: 'Cannot be undone.',
          confirmLabel: 'Delete',
          cancelLabel: 'Cancel',
          danger: true
        }}
        onResult={onResult}
      />
    )
    expect(document.activeElement?.textContent).toBe('Cancel')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(onResult).toHaveBeenCalledWith(false)
  })

  it('renders FilePaneHeader and FindBar', () => {
    const onFindClose = vi.fn()
    const onReveal = vi.fn()
    const host = mount(
      <div>
        <FilePaneHeader
          title="notes.md"
          badge="MD"
          status="Saved"
          menuItems={[{ id: 'reveal', label: 'Reveal in Finder', icon: <Icon name="folderOpen" />, onSelect: onReveal }]}
        />
        <FindBar
          value="hello"
          onChange={() => {}}
          onNext={() => {}}
          onPrev={() => {}}
          onClose={onFindClose}
          matchCountText="1 / 3"
        />
      </div>
    )

    const menuTrigger = host.querySelector('.workspace-menu-trigger') as HTMLButtonElement
    act(() => menuTrigger.click())
    const menuItem = document.body.querySelector('.pf-menu-item') as HTMLButtonElement
    expect(menuItem.textContent).toContain('Reveal in Finder')
    act(() => menuItem.click())
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('keeps disabled ContextMenu items unhighlighted and unselectable, and dismisses Tooltip on right-click', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const host = mount(
      <div>
        <IconButton icon="folder" aria-label="Files" tooltip="Files" />
        <ContextMenu
          point={{ x: 20, y: 20 }}
          items={[{ id: 'hide', label: 'Hide', disabled: true, onSelect }]}
          onClose={onClose}
        />
      </div>
    )

    const disabledItem = document.body.querySelector<HTMLButtonElement>('.pf-menu-item')!
    expect(disabledItem.disabled).toBe(true)
    expect(disabledItem.classList.contains('active')).toBe(false)
    act(() => disabledItem.click())
    expect(onSelect).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    const filesBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Files"]')!
    act(() => {
      filesBtn.focus()
    })
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('Files')

    act(() => {
      filesBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
  })

  it('allows opening a Menu with all disabled items to inspect selection, and ignores unrelated sibling scroll events', () => {
    const onSelect = vi.fn()
    const host = mount(
      <div className="ancestor-scroller">
        <div className="sibling-scroller" />
        <div className="anchor-wrapper">
          <Menu
            label="Model"
            ariaLabel="Choose model"
            items={[
              { id: 'a', label: 'Model A', checked: true, checkType: 'radio', disabled: true, onSelect },
              { id: 'b', label: 'Model B', checked: false, checkType: 'radio', disabled: true, onSelect }
            ]}
          />
        </div>
      </div>
    )

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Choose model"]')!
    expect(trigger.disabled).toBe(false)
    act(() => trigger.click())

    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.pf-menu-item'))
    expect(items).toHaveLength(2)
    expect(items.every((el) => el.disabled)).toBe(true)
    expect(items[0]!.classList.contains('checked')).toBe(true)
    expect(items[0]!.getAttribute('aria-checked')).toBe('true')
    expect(items[0]!.classList.contains('active')).toBe(false)
    expect(items[1]!.classList.contains('checked')).toBe(false)

    act(() => items[1]!.click())
    expect(onSelect).not.toHaveBeenCalled()
    expect(document.body.querySelector('.pf-menu-panel')).not.toBeNull()

    // Scrolling an unrelated sibling container should NOT dismiss the anchor-bound menu
    const sibling = host.querySelector('.sibling-scroller')!
    act(() => {
      sibling.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(document.body.querySelector('.pf-menu-panel')).not.toBeNull()

    // Scrolling an ancestor of the trigger SHOULD dismiss the menu
    const ancestor = host.querySelector('.ancestor-scroller')!
    act(() => {
      ancestor.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(document.body.querySelector('.pf-menu-panel')).toBeNull()
  })
})

describe('Menu & ContextMenu cascading submenus', () => {
  it('opens a child submenu on hover, invokes leaf onSelect, and closes all levels', () => {
    const onSelectLeaf = vi.fn()
    const onClose = vi.fn()
    mount(
      <ContextMenu
        point={{ x: 40, y: 40 }}
        onClose={onClose}
        items={[
          {
            id: 'associate',
            label: 'Associate to tactical goal',
            children: [
              { id: 't1', label: 'Finish Lab', checked: true, checkType: 'checkbox', onSelect: onSelectLeaf },
              { id: 't2', label: 'Renew passport', onSelect: vi.fn() }
            ]
          }
        ]}
      />
    )
    const parent = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (el) => /Associate to tactical goal/i.test(el.textContent ?? '')
    )!
    expect(parent.getAttribute('aria-haspopup')).toBe('menu')
    expect(parent.getAttribute('aria-expanded')).toBe('false')
    act(() => {
      parent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(parent.getAttribute('aria-expanded')).toBe('true')
    const leaf = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')
    ).find((el) => /Finish Lab/i.test(el.textContent ?? ''))!
    expect(leaf).toBeDefined()
    expect(leaf.getAttribute('aria-checked')).toBe('true')
    // Mousedown inside child submenu must not close menu before click fires
    act(() => {
      leaf.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(2)
    act(() => {
      leaf.click()
    })
    expect(onSelectLeaf).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('navigates into submenu with ArrowRight and exits back with ArrowLeft', () => {
    mount(
      <ContextMenu
        point={{ x: 40, y: 40 }}
        onClose={vi.fn()}
        items={[
          {
            id: 'parent',
            label: 'Associate',
            children: [{ id: 'child', label: 'Tactical A', onSelect: vi.fn() }]
          }
        ]}
      />
    )
    const menus = document.body.querySelectorAll('[role="menu"]')
    // Nothing highlighted on initial open before hover or keyboard navigation
    expect(document.body.querySelectorAll('.pf-menu-item.active')).toHaveLength(0)
    act(() => {
      menus[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.body.querySelectorAll('.pf-menu-item.active')).toHaveLength(1)
    act(() => {
      menus[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const allMenus = document.body.querySelectorAll('[role="menu"]')
    expect(allMenus).toHaveLength(2)
    expect(document.activeElement).toBe(allMenus[1])
    act(() => {
      allMenus[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(1)
  })

  it('keeps menu open for items with closeOnSelect=false, suppresses check icon with hideCheck, and clears highlight on mouseleave', () => {
    const onToggle = vi.fn()
    const host = mount(
      <Menu
        label="Options"
        ariaLabel="Options"
        items={[
          {
            id: 'wide',
            label: 'Wide text',
            hint: 'On',
            checked: true,
            checkType: 'checkbox',
            hideCheck: true,
            closeOnSelect: false,
            onSelect: onToggle
          },
          { id: 'reveal', label: 'Reveal in Finder', onSelect: vi.fn() }
        ]}
      />
    )
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Options"]')!
    act(() => trigger.click())
    const panel = document.body.querySelector<HTMLElement>('.pf-menu-panel')!
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('.pf-menu-item'))
    expect(items.every((el) => !el.classList.contains('active'))).toBe(true)
    expect(items[0]!.classList.contains('pf-menu-item--no-check')).toBe(true)

    act(() => {
      items[0]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(items[0]!.classList.contains('active')).toBe(true)

    act(() => items[0]!.click())
    expect(onToggle).toHaveBeenCalledTimes(1)
    // Menu stays open after toggling
    expect(document.body.querySelector('.pf-menu-panel')).not.toBeNull()

    act(() => {
      panel.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(items[0]!.classList.contains('active')).toBe(false)
  })

  it('flips submenu to the left when insufficient viewport width exists on the right', () => {
    const innerWidthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(300)
    try {
      mount(
        <ContextMenu
          point={{ x: 240, y: 40 }}
          onClose={vi.fn()}
          items={[
            {
              id: 'parent',
              label: 'Associate',
              children: [{ id: 'child', label: 'Tactical A', onSelect: vi.fn() }]
            }
          ]}
        />
      )
      const parent = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (el) => /Associate/i.test(el.textContent ?? '')
      )!
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue({
        left: 200,
        right: 290,
        top: 40,
        bottom: 68,
        width: 90,
        height: 28,
        x: 200,
        y: 40,
        toJSON: () => ({})
      } as DOMRect)
      act(() => {
        parent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      const submenus = document.body.querySelectorAll<HTMLElement>('[role="menu"]')
      expect(submenus).toHaveLength(2)
      const leftVal = Number.parseFloat(submenus[1]!.style.left)
      expect(leftVal).toBeLessThan(200)
    } finally {
      innerWidthSpy.mockRestore()
    }
  })

  it('closes only the child submenu on Escape, restores focus to parent item, and closes all on outside click', () => {
    const onClose = vi.fn()
    mount(
      <ContextMenu
        point={{ x: 40, y: 40 }}
        onClose={onClose}
        items={[
          {
            id: 'parent',
            label: 'Associate',
            children: [{ id: 'child', label: 'Tactical A', onSelect: vi.fn() }]
          }
        ]}
      />
    )
    const parent = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    const rootMenu = document.body.querySelector('[role="menu"]')!
    act(() => {
      rootMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    act(() => {
      rootMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const allMenus = document.body.querySelectorAll('[role="menu"]')
    expect(allMenus).toHaveLength(2)

    act(() => {
      allMenus[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(parent)

    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('preserves child highlight and nested grandchild submenu when re-hovering or clicking an already keyboard-opened parent', () => {
    mount(
      <ContextMenu
        point={{ x: 40, y: 40 }}
        onClose={vi.fn()}
        items={[
          {
            id: 'level1',
            label: 'Level 1',
            children: [
              {
                id: 'level2',
                label: 'Level 2',
                children: [{ id: 'level3', label: 'Level 3', onSelect: vi.fn() }]
              }
            ]
          }
        ]}
      />
    )
    const rootMenu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    const level1Btn = Array.from(rootMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (el) => /Level 1/i.test(el.textContent ?? '')
    )!

    // Select level 1 with ArrowDown, open level 2 with ArrowRight, then level 3 with ArrowRight
    act(() => {
      rootMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    act(() => {
      rootMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const menusAfterL2 = document.body.querySelectorAll<HTMLElement>('[role="menu"]')
    expect(menusAfterL2).toHaveLength(2)
    act(() => {
      menusAfterL2[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(3)

    const level2Btn = Array.from(menusAfterL2[1]!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (el) => /Level 2/i.test(el.textContent ?? '')
    )!
    expect(level2Btn.classList.contains('active')).toBe(true)

    // Re-hovering and clicking level 1 must not clear level 2's highlight or collapse level 3
    act(() => {
      level1Btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      level1Btn.click()
    })
    const menusAfterRehover = document.body.querySelectorAll<HTMLElement>('[role="menu"]')
    expect(menusAfterRehover).toHaveLength(3)
    const level2BtnAfter = Array.from(
      menusAfterRehover[1]!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((el) => /Level 2/i.test(el.textContent ?? ''))!
    expect(level2BtnAfter.classList.contains('active')).toBe(true)
  })

  it('positions submenu to the right of the parent menu panel with a visible 6px gap', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200)
    mount(
      <ContextMenu
        point={{ x: 40, y: 40 }}
        onClose={vi.fn()}
        items={[
          {
            id: 'parent',
            label: 'Associate to tactical goal',
            children: [{ id: 'child', label: 'Tactical A', onSelect: vi.fn() }]
          }
        ]}
      />
    )
    const rootMenu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    const parentBtn = rootMenu.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    vi.spyOn(rootMenu, 'getBoundingClientRect').mockReturnValue({
      left: 40,
      right: 260,
      top: 40,
      bottom: 200,
      width: 220,
      height: 160,
      x: 40,
      y: 40,
      toJSON: () => ({})
    } as DOMRect)
    vi.spyOn(parentBtn, 'getBoundingClientRect').mockReturnValue({
      left: 45,
      right: 255,
      top: 76,
      bottom: 104,
      width: 210,
      height: 28,
      x: 45,
      y: 76,
      toJSON: () => ({})
    } as DOMRect)

    act(() => {
      parentBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const menus = document.body.querySelectorAll<HTMLElement>('[role="menu"]')
    expect(menus).toHaveLength(2)
    expect(Number.parseFloat(menus[1]!.style.left)).toBe(266)
  })
})

describe('DatePicker', () => {
  it('opens a custom themed calendar popover, navigates months, selects a date, and clears', () => {
    const onChange = vi.fn()
    const host = mount(
      <DatePicker value="2027-01-15" ariaLabel="Target Date" onChange={onChange} />
    )

    const trigger = host.querySelector<HTMLButtonElement>('button.pf-date-trigger[aria-label="Target Date"]')!
    expect(trigger).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      trigger.click()
    })

    const popover = document.body.querySelector<HTMLElement>('.pf-popover.pf-date-popover')!
    expect(popover).toBeTruthy()
    expect(popover.textContent).toContain('January 2027')
    expect(popover.querySelector('button[aria-label="2027-01-15"]')?.classList.contains('is-selected')).toBe(
      true
    )

    // Navigate to next month and pick February 20, 2027
    act(() => {
      popover.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!.click()
    })
    expect(popover.textContent).toContain('February 2027')

    act(() => {
      popover.querySelector<HTMLButtonElement>('button[aria-label="2027-02-20"]')!.click()
    })
    expect(onChange).toHaveBeenCalledWith('2027-02-20')
    expect(document.body.querySelector('.pf-date-popover')).toBeNull()

    // Reopen and click Clear
    act(() => {
      trigger.click()
    })
    const clearBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-date-footer-btn')
    ).find((b) => b.textContent?.trim() === 'Clear')!
    act(() => {
      clearBtn.click()
    })
    expect(onChange).toHaveBeenCalledWith('')
    expect(document.body.querySelector('.pf-date-popover')).toBeNull()
  })
})

describe('TimePicker', () => {
  it('opens a themed 24-hour time popover, selects hour and minute, and supports Clear and Now', () => {
    const onChange = vi.fn()
    const host = mount(
      <TimePicker value="09:30" ariaLabel="Action time" onChange={onChange} />
    )

    const trigger = host.querySelector<HTMLButtonElement>(
      'button.pf-time-trigger[aria-label="Action time"]'
    )!
    expect(trigger).toBeTruthy()
    expect(trigger.textContent).toContain('09:30')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      trigger.click()
    })

    const popover = document.body.querySelector<HTMLElement>('.pf-popover.pf-time-popover')!
    expect(popover).toBeTruthy()
    expect(
      popover.querySelector('button[data-hour="09"]')?.classList.contains('is-selected')
    ).toBe(true)
    expect(
      popover.querySelector('button[data-minute="30"]')?.classList.contains('is-selected')
    ).toBe(true)

    // Pick hour 14 -> emits 14:30 while keeping popover open for minute selection
    act(() => {
      popover.querySelector<HTMLButtonElement>('button[data-hour="14"]')!.click()
    })
    expect(onChange).toHaveBeenCalledWith('14:30')
    expect(document.body.querySelector('.pf-time-popover')).toBeTruthy()

    // Pick minute 45 -> emits 09:45 (since controlled prop stayed 09:30 in mock)
    act(() => {
      popover.querySelector<HTMLButtonElement>('button[data-minute="45"]')!.click()
    })
    expect(onChange).toHaveBeenCalledWith('09:45')

    // Click Clear -> emits '' and closes popover
    const clearBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-time-footer-btn')
    ).find((b) => b.textContent?.trim() === 'Clear')!
    act(() => {
      clearBtn.click()
    })
    expect(onChange).toHaveBeenCalledWith('')
    expect(document.body.querySelector('.pf-time-popover')).toBeNull()

    // Reopen and click Now -> emits HH:mm and closes popover
    act(() => {
      trigger.click()
    })
    const nowBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.pf-time-footer-btn')
    ).find((b) => b.textContent?.trim() === 'Now')!
    act(() => {
      nowBtn.click()
    })
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{2}:\d{2}$/))
    expect(document.body.querySelector('.pf-time-popover')).toBeNull()
  })
})

describe('PillBar and control surface primitives', () => {
  it('renders PillBar with pf-pill-bar class and optional group label, and supports surface="control" on form inputs', () => {
    const host = mount(
      <div>
        <PillBar ariaLabel="Actions" className="custom-actions">
          <Button variant="ghost">Add</Button>
        </PillBar>
        <Input surface="control" aria-label="Control input" defaultValue="hello" />
        <Select surface="control" aria-label="Control select" defaultValue="a">
          <option value="a">A</option>
        </Select>
        <Textarea surface="control" aria-label="Control textarea" defaultValue="notes" />
      </div>
    )

    const pill = host.querySelector<HTMLElement>('.pf-pill-bar.custom-actions')!
    expect(pill).toBeTruthy()
    expect(pill.getAttribute('role')).toBe('group')
    expect(pill.getAttribute('aria-label')).toBe('Actions')
    expect(host.querySelector('.pf-input--surface-control')).toBeTruthy()
    expect(host.querySelector('.pf-select--surface-control')).toBeTruthy()
    expect(host.querySelector('.pf-textarea--surface-control')).toBeTruthy()
  })
})

describe('FilePaneHeader', () => {
  it('renders customActionsRef slot before menu trigger with tooltip, onMenuOpenChange, and close button after menu trigger', () => {
    const slotRef: { current: HTMLDivElement | null } = { current: null }
    const onMenuOpenChange = vi.fn()
    const onClose = vi.fn()
    const host = mount(
      <FilePaneHeader
        title="diagram.svg"
        badge="SVG"
        status="Saved"
        menuTooltip="File options"
        onMenuOpenChange={onMenuOpenChange}
        customActionsRef={slotRef}
        onClose={onClose}
        menuItems={[{ id: 'delete', label: 'Delete', danger: true, onSelect: vi.fn() }]}
      />
    )

    const actions = host.querySelector<HTMLElement>('.pf-pane-actions')!
    expect(actions).toBeTruthy()
    expect(slotRef.current).toBeInstanceOf(HTMLDivElement)
    expect(slotRef.current?.classList.contains('pf-pane-ext-actions')).toBe(true)

    const menuTrigger = actions.querySelector<HTMLButtonElement>('.workspace-menu-trigger')!
    const closeBtn = actions.querySelector<HTMLButtonElement>('button[aria-label="Close file"]')!
    expect(menuTrigger).toBeTruthy()
    expect(closeBtn).toBeTruthy()

    // Order check: custom actions slot -> menu trigger -> close button
    expect(
      Boolean(slotRef.current!.compareDocumentPosition(menuTrigger) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)
    expect(
      Boolean(menuTrigger.compareDocumentPosition(closeBtn) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)

    // Tooltip wraps menu trigger
    const menuTooltipWrap = menuTrigger.closest('.pf-tooltip-trigger')
    expect(menuTooltipWrap).toBeTruthy()

    // Opening and closing menu fires onMenuOpenChange
    act(() => {
      menuTrigger.click()
    })
    expect(onMenuOpenChange).toHaveBeenCalledWith(true)

    act(() => {
      menuTrigger.click()
    })
    expect(onMenuOpenChange).toHaveBeenCalledWith(false)

    // Clicking close fires onClose
    act(() => {
      closeBtn.click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('omits close button when onClose is not provided', () => {
    const host = mount(<FilePaneHeader title="notes.md" />)
    expect(host.querySelector('button[aria-label="Close file"]')).toBeNull()
  })
})
