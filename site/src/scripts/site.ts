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

  const createLightboxImg = (
    src: string,
    alt: string,
    className: string | null,
    width?: string,
    height?: string
  ): HTMLImageElement => {
    const img = document.createElement('img')
    img.src = src
    img.alt = alt
    img.decoding = 'async'
    if (className) img.className = className
    if (width) img.setAttribute('width', width)
    if (height) img.setAttribute('height', height)
    return img
  }

  for (const trigger of document.querySelectorAll<HTMLButtonElement>('[data-lightbox-trigger]')) {
    trigger.addEventListener('click', () => {
      if (!bodyEl) return
      if (titleEl) titleEl.textContent = trigger.dataset['lightboxTrigger'] ?? ''

      const fullDark = trigger.dataset['lightboxDark']
      const fullLight = trigger.dataset['lightboxLight']
      const alt = trigger.dataset['lightboxAlt'] ?? ''
      const width = trigger.dataset['lightboxWidth']
      const height = trigger.dataset['lightboxHeight']

      if (fullDark) {
        const figure = document.createElement('figure')
        figure.className = 'window-frame'
        if (!fullLight || fullDark === fullLight) {
          figure.append(createLightboxImg(fullDark, alt, null, width, height))
        } else {
          const darkWrap = document.createElement('span')
          darkWrap.className = 'theme-pic-dark'
          darkWrap.append(createLightboxImg(fullDark, alt, null, width, height))
          const lightWrap = document.createElement('span')
          lightWrap.className = 'theme-pic-light'
          lightWrap.append(createLightboxImg(fullLight, alt, null, width, height))
          figure.append(darkWrap, lightWrap)
        }
        bodyEl.replaceChildren(figure)
      } else {
        const frame = trigger.querySelector('.window-frame')
        if (!frame) return
        bodyEl.replaceChildren(frame.cloneNode(true))
      }

      if (!lightbox.open) lightbox.showModal()
    })
  }

  closeBtn?.addEventListener('click', () => lightbox.close())
  lightbox.addEventListener('click', (event) => {
    if (event.target === lightbox) lightbox.close()
  })
}

/* ---------- hero interactive workspace & chat simulation ---------- */
const heroDemo = document.querySelector<HTMLElement>('[data-hero-demo]')
if (heroDemo) {
  const thread = heroDemo.querySelector<HTMLElement>('[data-hero-thread]')
  const form = heroDemo.querySelector<HTMLFormElement>('[data-hero-form]')
  const input = heroDemo.querySelector<HTMLInputElement>('[data-hero-input]')
  const sendBtn = heroDemo.querySelector<HTMLButtonElement>('[data-hero-send]')
  const resetBtn = heroDemo.querySelector<HTMLButtonElement>('[data-hero-reset]')
  const rteCell = heroDemo.querySelector<HTMLElement>('[data-hero-rte-cell]')
  const footnote = heroDemo.querySelector<HTMLElement>('[data-hero-footnote]')
  const saveStatus = heroDemo.querySelector<HTMLElement>('[data-hero-save-status]')
  const quoteRow = heroDemo.querySelector<HTMLElement>('[data-hero-quote-row]')
  const composerQuote = heroDemo.querySelector<HTMLElement>('[data-hero-composer-quote]')
  const composerQuoteText = heroDemo.querySelector<HTMLElement>('[data-hero-quote-text]')
  const quoteClearBtn = heroDemo.querySelector<HTMLButtonElement>('[data-hero-quote-clear]')
  const chipBtns = [...heroDemo.querySelectorAll<HTMLButtonElement>('[data-hero-action]')]

  if (thread && form && input && sendBtn) {
    const initialThreadHtml = thread.innerHTML
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    let busy = false
    let noteFixed = false
    let attachedQuote: string | null = null
    let timers: number[] = []
    let autoPlayCancelled = false

    const clearTimers = (): void => {
      for (const id of timers) window.clearTimeout(id)
      timers = []
    }

    const schedule = (fn: () => void, ms: number): void => {
      const id = window.setTimeout(fn, reducedMotion ? 0 : ms)
      timers.push(id)
    }

    const scrollThread = (): void => {
      thread.scrollTop = thread.scrollHeight
      window.requestAnimationFrame(() => {
        thread.scrollTop = thread.scrollHeight
      })
    }

    const setBusy = (next: boolean): void => {
      busy = next
      sendBtn.disabled = next
      for (const btn of chipBtns) btn.disabled = next
    }

    const setQuote = (text: string | null): void => {
      attachedQuote = text
      if (composerQuote && composerQuoteText) {
        composerQuote.hidden = !text
        composerQuoteText.textContent = text ?? ''
      }
      quoteRow?.classList.toggle('is-quoted', Boolean(text))
    }

    const appendUserTurn = (text: string, quote: string | null = null): void => {
      const turn = document.createElement('div')
      turn.className = 'hero-turn hero-turn-user is-entering'
      const bubble = document.createElement('div')
      bubble.className = 'hero-bubble'
      if (quote) {
        const card = document.createElement('div')
        card.className = 'hero-quote-card'
        card.innerHTML = `<div class="hero-quote-head"><span class="hero-quote-label">LITERATURE-REVIEW.MD</span></div><blockquote>${escapeHtml(quote)}</blockquote>`
        bubble.append(card)
      }
      const msg = document.createElement('span')
      msg.textContent = text
      bubble.append(msg)
      turn.append(bubble)
      thread.append(turn)
      scrollThread()
    }

    const appendTyping = (): HTMLElement => {
      const turn = document.createElement('div')
      turn.className = 'hero-turn hero-turn-assistant'
      turn.innerHTML = '<div class="hero-typing" aria-label="Pi is thinking"><i></i><i></i><i></i></div>'
      thread.append(turn)
      scrollThread()
      return turn
    }

    interface SimResponse {
      toolName?: string
      toolOutput?: string
      replyHtml: string
      onComplete?: () => void
    }

    const appendAssistantTurn = (res: SimResponse): void => {
      const turn = document.createElement('div')
      turn.className = 'hero-turn hero-turn-assistant is-entering'

      if (res.toolName && res.toolOutput) {
        const details = document.createElement('details')
        details.className = 'hero-tool-summary'
        details.innerHTML =
          `<summary class="hero-tool-toggle">` +
          `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>` +
          `<span>1 tool call</span>` +
          `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="hero-tool-chevron" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>` +
          `</summary>` +
          `<div class="hero-tool-card">` +
          `<div class="hero-tool-head"><span>${escapeHtml(res.toolName)}</span><span class="hero-tool-ok">done</span></div>` +
          `<pre class="hero-tool-body">${escapeHtml(res.toolOutput)}</pre>` +
          `</div>`
        turn.append(details)
      }

      const body = document.createElement('div')
      body.className = 'hero-assistant-text'
      body.innerHTML = res.replyHtml
      turn.append(body)
      thread.append(turn)
      res.onComplete?.()
      scrollThread()
    }

    const applyNoteFix = (): void => {
      noteFixed = true
      if (rteCell) {
        rteCell.textContent = '83.5%'
        rteCell.classList.add('is-updated')
      }
      if (footnote) footnote.hidden = false
      if (saveStatus) {
        saveStatus.textContent = 'Updated'
        saveStatus.classList.add('is-updated')
        schedule(() => {
          saveStatus.textContent = 'Saved'
          saveStatus.classList.remove('is-updated')
        }, 1800)
      }
      const fixBtn = heroDemo.querySelector<HTMLButtonElement>('[data-hero-action="fix-note"]')
      if (fixBtn) fixBtn.hidden = true
    }

    const runExchange = (userText: string, quote: string | null, response: SimResponse): void => {
      if (busy) return
      autoPlayCancelled = true
      setBusy(true)
      setQuote(null)
      appendUserTurn(userText, quote)
      const typing = appendTyping()
      schedule(() => {
        typing.remove()
        appendAssistantTurn(response)
        setBusy(false)
      }, 650)
    }

    const triggerFixNote = (): void => {
      runExchange('Yes—update Sodium-ion to 83.5% and add a footnote.', null, {
        toolName: 'edit notes/literature-review.md',
        toolOutput: '- | Sodium-ion | 84.1% | $124 |\n+ | Sodium-ion | 83.5% | $124 |\n+ - Footnote: Sodium-ion RTE aligned to Table 2 median (83.5%).',
        replyHtml:
          '<p>Updated Sodium-ion RTE to <code>83.5%</code> and added the Table 2 footnote in <code>literature-review.md</code>.</p>',
        onComplete: applyNoteFix
      })
    }

    const triggerCompare = (): void => {
      runExchange('Compare LFP vs. pumped hydro at r = 8.5%.', null, {
        toolName: 'read papers/storage-benchmark-2026.pdf',
        toolOutput: 'Section 3: r=6.5% -> 8.5% | Pumped hydro +13.3% ($98 -> $111/MWh) | LFP +8.0% ($112 -> $121/MWh)',
        replyHtml:
          '<p>At <code>r = 8.5%</code>, <strong>pumped hydro</strong> rises <strong>+13.3%</strong> (front-loaded civil capex), while <strong>LFP</strong> rises <strong>+8.0%</strong> with no site-retrofit constraints.</p>'
      })
    }

    const triggerQuoteRow = (): void => {
      const rte = noteFixed ? '83.5%' : '84.1%'
      const quote = `Sodium-ion · ${rte} RTE · $124/MWh`
      runExchange('Why keep Sodium-ion in the memo if RTE trails LFP?', quote, {
        toolName: 'read papers/storage-benchmark-2026.pdf',
        toolOutput: 'Sodium-ion pilot: $149/kWh capex (lowest), strong cold-weather retention, 83.5% median AC RTE',
        replyHtml:
          '<p>It has the lowest upfront capex (<code>$149/kWh</code>) and strong cold-weather retention—worth flagging as a pilot option despite the <strong>4.9 pt</strong> RTE gap.</p>'
      })
    }

    const resolveCustomReply = (text: string, quote: string | null): SimResponse => {
      const q = text.toLowerCase()
      if ((q.includes('update') || q.includes('fix') || q.includes('83.5') || q.includes('footnote')) && !noteFixed) {
        return {
          toolName: 'edit notes/literature-review.md',
          toolOutput: '- | Sodium-ion | 84.1% | $124 |\n+ | Sodium-ion | 83.5% | $124 |\n+ - Footnote: Sodium-ion RTE aligned to Table 2 median (83.5%).',
          replyHtml:
            '<p>Done—updated Sodium-ion RTE to <code>83.5%</code> and appended the footnote in <code>literature-review.md</code>.</p>',
          onComplete: applyNoteFix
        }
      }
      if (q.includes('hydro') || q.includes('lfp') || q.includes('8.5') || q.includes('discount')) {
        return {
          toolName: 'read papers/storage-benchmark-2026.pdf',
          toolOutput: 'LFP +8.0% ($112 -> $121/MWh) | Pumped hydro +13.3% ($98 -> $111/MWh) at r = 8.5%',
          replyHtml:
            '<p>Under <code>r = 8.5%</code>, <strong>LFP</strong> (+8.0%) is less rate-sensitive than <strong>pumped hydro</strong> (+13.3%) and avoids siting friction.</p>'
        }
      }
      if (q.includes('sodium') || q.includes('na-ion') || quote) {
        return {
          replyHtml:
            '<p><strong>Sodium-ion</strong> offers the lowest capex (<code>$149/kWh</code>) and solid cold-weather performance, though median AC RTE (<code>83.5%</code>) still trails LFP.</p>'
        }
      }
      return {
        replyHtml:
          '<p>This is a static preview on <code>piframe.dev</code>. In the Mac app, Pi reads and edits your local folder directly and shares sessions with <code>pi</code> CLI.</p>'
      }
    }

    for (const btn of chipBtns) {
      btn.addEventListener('click', () => {
        const action = btn.dataset['heroAction']
        if (action === 'fix-note') triggerFixNote()
        else if (action === 'compare') triggerCompare()
        else if (action === 'quote') triggerQuoteRow()
      })
    }

    const handleQuoteRowActivate = (): void => {
      autoPlayCancelled = true
      const rte = noteFixed ? '83.5%' : '84.1%'
      setQuote(`Sodium-ion · ${rte} RTE · $124/MWh`)
      input.focus()
      if (!input.value.trim()) {
        input.value = 'Why keep Sodium-ion in the memo?'
      }
    }

    quoteRow?.addEventListener('click', handleQuoteRowActivate)
    quoteRow?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        handleQuoteRowActivate()
      }
    })

    quoteClearBtn?.addEventListener('click', () => setQuote(null))

    input.addEventListener('focus', () => {
      autoPlayCancelled = true
    })

    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const text = input.value.trim()
      if (!text || busy) return
      const currentQuote = attachedQuote
      input.value = ''
      runExchange(text, currentQuote, resolveCustomReply(text, currentQuote))
    })

    resetBtn?.addEventListener('click', () => {
      clearTimers()
      autoPlayCancelled = true
      busy = false
      noteFixed = false
      setBusy(false)
      setQuote(null)
      input.value = ''
      thread.innerHTML = initialThreadHtml
      if (rteCell) {
        rteCell.textContent = '84.1%'
        rteCell.classList.remove('is-updated')
      }
      if (footnote) footnote.hidden = true
      if (saveStatus) {
        saveStatus.textContent = 'Saved'
        saveStatus.classList.remove('is-updated')
      }
      const fixBtn = heroDemo.querySelector<HTMLButtonElement>('[data-hero-action="fix-note"]')
      if (fixBtn) fixBtn.hidden = false
      thread.scrollTop = 0
    })

    // Gentle one-shot auto-play of the note-edit turn once hero is visible (skipped on reduced motion)
    if (!reducedMotion) {
      schedule(() => {
        if (!autoPlayCancelled && !busy && !noteFixed) {
          triggerFixNote()
        }
      }, 2200)
    }
  }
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
