const statusEl = document.getElementById('runtime-status')
const cardsEl = document.getElementById('cards')
const filterButtons = Array.from(document.querySelectorAll('.filter-btn'))
const counterValueEl = document.getElementById('counter-value')
const decBtn = document.getElementById('dec-btn')
const incBtn = document.getElementById('inc-btn')

let items = []
let activeFilter = 'all'
let count = 0

function renderCards() {
  if (!cardsEl) return
  const visible =
    activeFilter === 'all' ? items : items.filter((item) => item.category === activeFilter)

  cardsEl.textContent = ''
  for (const item of visible) {
    const card = document.createElement('article')
    card.className = 'card'

    const head = document.createElement('div')
    head.className = 'card-head'

    const title = document.createElement('h3')
    title.textContent = item.title

    const badge = document.createElement('span')
    badge.className = `badge badge--${item.category}`
    badge.textContent = item.category

    const desc = document.createElement('p')
    desc.textContent = item.description

    head.append(title, badge)
    card.append(head, desc)
    cardsEl.append(card)
  }
}

for (const btn of filterButtons) {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter ?? 'all'
    for (const candidate of filterButtons) {
      candidate.classList.toggle('is-active', candidate === btn)
    }
    renderCards()
  })
}

function updateCounter(delta) {
  count += delta
  if (counterValueEl) {
    counterValueEl.textContent = String(count)
  }
}

decBtn?.addEventListener('click', () => updateCounter(-1))
incBtn?.addEventListener('click', () => updateCounter(1))

async function init() {
  try {
    const response = await fetch('./data.json')
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const payload = await response.json()
    items = Array.isArray(payload.items) ? payload.items : []
    renderCards()
    if (statusEl) {
      statusEl.textContent = `Loaded ${items.length} local items via fetch('./data.json')`
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Failed to load local data: ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

void init()
