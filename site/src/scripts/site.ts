/**
 * Single external module script for piframe.dev. Everything degrades cleanly
 * without JS; this adds theme cycling (system / Bond dark / Panda light),
 * mobile menu toggle, copy buttons, showcase tabs, docs TOC scrollspy, and
 * Pagefind ⌘K / '/' search.
 */

type ThemeChoice = 'system' | 'dark' | 'light'

const THEME_KEY = 'piframe-site-theme'
const THEME_ORDER: ThemeChoice[] = ['system', 'dark', 'light']
const THEME_LABELS: Record<ThemeChoice, string> = {
  system: 'Theme: system (switch to Bond dark)',
  dark: 'Theme: Bond dark (switch to Panda light)',
  light: 'Theme: Panda light (switch to system)'
}

function readTheme(): ThemeChoice {
  try {
    const raw = window.localStorage.getItem(THEME_KEY)
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw
  } catch {
    // storage disabled
  }
  return 'system'
}

function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement
  if (choice === 'system') {
    delete root.dataset['appearance']
  } else {
    root.dataset['appearance'] = choice
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]')) {
    btn.dataset['themeState'] = choice
    btn.setAttribute('aria-label', THEME_LABELS[choice])
    btn.title = THEME_LABELS[choice]
  }
}

let currentTheme = readTheme()
applyTheme(currentTheme)

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]')) {
  btn.addEventListener('click', () => {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(currentTheme) + 1) % THEME_ORDER.length]!
    currentTheme = next
    try {
      if (next === 'system') window.localStorage.removeItem(THEME_KEY)
      else window.localStorage.setItem(THEME_KEY, next)
    } catch {
      // ignore
    }
    applyTheme(next)
  })
}

/* ---------- mobile menu ---------- */
const menuToggle = document.querySelector<HTMLButtonElement>('[data-menu-toggle]')
const mobileMenu = document.querySelector<HTMLElement>('[data-menu]')
menuToggle?.addEventListener('click', () => {
  const open = menuToggle.getAttribute('aria-expanded') !== 'true'
  menuToggle.setAttribute('aria-expanded', String(open))
  if (mobileMenu) mobileMenu.hidden = !open
})
mobileMenu?.addEventListener('click', (event) => {
  if ((event.target as Element).closest('a')) menuToggle?.click()
})

/* ---------- copy buttons ---------- */
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  button.addEventListener('click', () => {
    void navigator.clipboard?.writeText(button.dataset['copy'] ?? '').then(() => {
      button.classList.add('copied')
      const label = button.querySelector('[data-copy-label]')
      const before = label?.textContent
      if (label) label.textContent = 'Copied'
      window.setTimeout(() => {
        button.classList.remove('copied')
        if (label) label.textContent = before ?? 'Copy'
      }, 1500)
    })
  })
}

/* ---------- showcase tabs ---------- */
for (const container of document.querySelectorAll<HTMLElement>('[data-tabs]')) {
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const panels = [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')]

  const activate = (target: HTMLButtonElement): void => {
    const panelId = target.getAttribute('aria-controls')
    for (const tab of tabs) {
      const active = tab === target
      tab.setAttribute('aria-selected', String(active))
      tab.tabIndex = active ? 0 : -1
    }
    for (const panel of panels) {
      panel.hidden = panel.id !== panelId
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => activate(tab))
    tab.addEventListener('keydown', (event) => {
      const idx = tabs.indexOf(tab)
      if (idx === -1) return
      let nextIdx = -1
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = tabs.length - 1
      if (nextIdx >= 0) {
        event.preventDefault()
        const nextTab = tabs[nextIdx]!
        activate(nextTab)
        nextTab.focus()
      }
    })
  }
}

/* ---------- docs TOC scrollspy ---------- */
const tocLinks = [...document.querySelectorAll<HTMLAnchorElement>('[data-toc] a[href^="#"]')]
if (tocLinks.length && 'IntersectionObserver' in window) {
  const byId = new Map(tocLinks.map((link) => [decodeURIComponent(link.hash.slice(1)), link]))
  const visible = new Set<string>()
  const mark = (): void => {
    const first = [...byId.keys()].find((id) => visible.has(id))
    if (!first) return
    for (const [id, link] of byId) {
      if (id === first) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target.id)
        else visible.delete(entry.target.id)
      }
      mark()
    },
    { rootMargin: '-80px 0px -60% 0px' }
  )
  for (const id of byId.keys()) {
    const heading = document.getElementById(id)
    if (heading) observer.observe(heading)
  }
}

/* ---------- docs search (Pagefind) ---------- */
interface PagefindResult {
  url: string
  excerpt: string
  meta: { title?: string }
}
interface Pagefind {
  init(): Promise<void>
  search(query: string): Promise<{ results: { data(): Promise<PagefindResult> }[] }>
}

const dialog = document.querySelector<HTMLDialogElement>('[data-search]')
if (dialog) {
  const input = dialog.querySelector<HTMLInputElement>('input')!
  const list = dialog.querySelector<HTMLElement>('[data-search-results]')!
  let pagefind: Promise<Pagefind | null> | null = null

  const load = (): Promise<Pagefind | null> => {
    pagefind ??= (async () => {
      try {
        const url = '/pagefind/pagefind.js'
        const mod = (await import(/* @vite-ignore */ url)) as Pagefind
        await mod.init()
        return mod
      } catch {
        return null
      }
    })()
    return pagefind
  }

  const open = (): void => {
    if (dialog.open) return
    dialog.showModal()
    input.select()
    void load()
  }

  for (const button of document.querySelectorAll('[data-search-open]')) {
    button.addEventListener('click', open)
  }

  window.addEventListener('keydown', (event) => {
    const typing = (event.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')
    if ((event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
      event.preventDefault()
      open()
    }
  })

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close()
  })

  let latest = 0
  input.addEventListener('input', async () => {
    const query = input.value.trim()
    const ticket = ++latest
    if (!query) {
      list.innerHTML = ''
      return
    }
    const engine = await load()
    if (ticket !== latest) return
    if (!engine) {
      list.innerHTML =
        '<p class="search-empty">Search is indexed during <code>npm run build</code>; preview with <code>npm run preview</code>.</p>'
      return
    }
    const found = await engine.search(query)
    const results = await Promise.all(found.results.slice(0, 8).map((r) => r.data()))
    if (ticket !== latest) return
    list.innerHTML = results.length
      ? results
          .map(
            (r) =>
              `<a class="search-result" href="${escapeHtml(r.url.replace(/\/$/, '') || '/')}"><strong>${escapeHtml(r.meta.title ?? r.url)}</strong><span>${r.excerpt}</span></a>`
          )
          .join('')
      : '<p class="search-empty">Nothing in the docs matches that.</p>'
  })
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

/* ---------- screenshot lightbox ---------- */
const lightbox = document.querySelector<HTMLDialogElement>('[data-lightbox]')
if (lightbox) {
  const titleEl = lightbox.querySelector<HTMLElement>('[data-lightbox-title]')
  const bodyEl = lightbox.querySelector<HTMLElement>('[data-lightbox-body]')
  const closeBtn = lightbox.querySelector<HTMLButtonElement>('[data-lightbox-close]')

  for (const trigger of document.querySelectorAll<HTMLButtonElement>('[data-lightbox-trigger]')) {
    trigger.addEventListener('click', () => {
      const frame = trigger.querySelector('.window-frame')
      if (!frame || !bodyEl) return
      if (titleEl) titleEl.textContent = trigger.dataset['lightboxTrigger'] ?? ''
      bodyEl.replaceChildren(frame.cloneNode(true))
      if (!lightbox.open) lightbox.showModal()
    })
  }

  closeBtn?.addEventListener('click', () => lightbox.close())
  lightbox.addEventListener('click', (event) => {
    if (event.target === lightbox) lightbox.close()
  })
}

/* ---------- extensions directory search & filter ---------- */
const extDirectory = document.querySelector<HTMLElement>('[data-ext-directory]')
if (extDirectory) {
  const searchInput = extDirectory.querySelector<HTMLInputElement>('[data-ext-search]')
  const filterBtns = [...extDirectory.querySelectorAll<HTMLButtonElement>('[data-ext-category]')]
  const cards = [...extDirectory.querySelectorAll<HTMLElement>('[data-ext-card]')]
  const countEl = extDirectory.querySelector<HTMLElement>('[data-ext-count]')
  const emptyEl = extDirectory.querySelector<HTMLElement>('[data-ext-empty]')
  let activeCategory = 'all'

  const applyFilter = (): void => {
    const terms = (searchInput?.value ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    let visible = 0
    for (const card of cards) {
      const cat = card.dataset['extCardCategory'] ?? ''
      const haystack = card.dataset['extSearchText'] ?? ''
      const matchesCategory = activeCategory === 'all' || cat === activeCategory
      const matchesQuery = terms.every((term) => haystack.includes(term))
      const show = matchesCategory && matchesQuery
      card.hidden = !show
      if (show) visible += 1
    }
    if (countEl) {
      countEl.textContent =
        visible === cards.length
          ? `${cards.length} extensions`
          : `${visible} of ${cards.length} extensions`
    }
    if (emptyEl) emptyEl.hidden = visible > 0
  }

  searchInput?.addEventListener('input', applyFilter)
  searchInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && searchInput.value) {
      searchInput.value = ''
      applyFilter()
    }
  })

  for (const btn of filterBtns) {
    btn.addEventListener('click', () => {
      activeCategory = btn.dataset['extCategory'] ?? 'all'
      for (const other of filterBtns) {
        other.setAttribute('aria-pressed', String(other === btn))
      }
      applyFilter()
    })
  }
}
