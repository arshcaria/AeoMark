/** Draws the tabs in the title bar. Which tabs there are is decided in main.ts. */
import { icon } from './ui'

export interface TabInfo {
  id: number
  name: string
  path: string | null
  dirty: boolean
}

export interface TabActions {
  select(id: number): void
  close(id: number): void
  /** Puts a tab at another position. */
  move(id: number, to: number): void
}

const folderOf = (path: string | null) => path?.split(/[\\/]/).slice(-2, -1)[0] ?? ''

export function setupTabs(actions: TabActions) {
  const strip = document.getElementById('tabs')!
  const more = document.getElementById('all-tabs-button') as HTMLButtonElement
  const list = document.getElementById('all-tabs')!
  let shown: readonly TabInfo[] = []
  let active = 0

  const idAt = (target: EventTarget | null) => {
    const el = (target as HTMLElement).closest<HTMLElement>('.tab')
    return el ? Number(el.dataset.id) : null
  }

  function draw(tabs: readonly TabInfo[], activeId: number) {
    shown = tabs
    active = activeId
    const names = tabs.map((tab) => tab.name.toLowerCase())
    strip.replaceChildren(
      ...tabs.map((tab) => {
        const el = document.createElement('div')
        el.className = 'tab'
        el.classList.toggle('dirty', tab.dirty)
        el.dataset.id = String(tab.id)
        el.setAttribute('role', 'tab')
        el.setAttribute('aria-selected', String(tab.id === activeId))
        el.tabIndex = tab.id === activeId ? 0 : -1
        el.title = `${tab.path ?? tab.name}${tab.dirty ? '（未保存）' : ''}`
        const name = el.appendChild(document.createElement('span'))
        name.className = 'name'
        const twins = names.filter((other) => other === tab.name.toLowerCase()).length > 1
        if (twins && tab.path) {
          name.appendChild(document.createElement('small')).textContent = `${folderOf(tab.path)}/`
        }
        name.append(tab.name)
        const close = el.appendChild(document.createElement('button'))
        close.type = 'button'
        close.className = 'x'
        close.tabIndex = -1
        close.title = '关闭（Ctrl+W）'
        close.setAttribute('aria-label', `关闭 ${tab.name}`)
        close.append(icon('M1 1l8 8M9 1L1 9'))
        return el
      }),
    )
    measure()
  }

  function measure() {
    more.hidden = strip.scrollWidth <= strip.clientWidth + 1
    if (more.hidden) showList(false)
    // After the button for the list has taken its space.
    strip.querySelector('[aria-selected=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(document.getElementById('titlebar')!)

  // --- Pointer -------------------------------------------------------------

  let drag: { id: number; x: number; moving: boolean } | null = null
  strip.addEventListener('mousedown', (event) => {
    // Keeps the cursor in the text, and no scrolling with the middle button.
    if (idAt(event.target) !== null) event.preventDefault()
  })
  strip.addEventListener('pointerdown', (event) => {
    const id = idAt(event.target)
    if (event.button !== 0 || id === null || (event.target as HTMLElement).closest('.x')) return
    drag = { id, x: event.clientX, moving: false }
    if (id !== active) actions.select(id)
  })
  strip.addEventListener('pointermove', (event) => {
    if (!drag) return
    if (!drag.moving) {
      if (Math.abs(event.clientX - drag.x) < 6) return
      drag.moving = true
      strip.setPointerCapture(event.pointerId)
    }
    const over = [...strip.children].findIndex((el) => {
      const { left, right } = el.getBoundingClientRect()
      return event.clientX >= left && event.clientX < right
    })
    if (over >= 0 && shown[over]!.id !== drag.id) actions.move(drag.id, over)
  })
  for (const type of ['pointerup', 'pointercancel'] as const) strip.addEventListener(type, () => (drag = null))
  strip.addEventListener('click', (event) => {
    const id = idAt(event.target)
    if (id !== null && (event.target as HTMLElement).closest('.x')) actions.close(id)
  })
  strip.addEventListener('auxclick', (event) => {
    const id = idAt(event.target)
    if (event.button === 1 && id !== null) actions.close(id)
  })
  strip.addEventListener('wheel', (event) => (strip.scrollLeft += event.deltaY || event.deltaX), { passive: true })
  strip.addEventListener('keydown', (event) => {
    const at = shown.findIndex((tab) => tab.id === active)
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (!by) return
    event.preventDefault()
    actions.select(shown[(at + by + shown.length) % shown.length]!.id)
    strip.querySelector<HTMLElement>('[aria-selected=true]')?.focus()
  })

  // --- List of all tabs ----------------------------------------------------

  function showList(open: boolean) {
    list.hidden = !open
    more.setAttribute('aria-expanded', String(open))
  }
  more.addEventListener('click', () => {
    if (!list.hidden) return showList(false)
    list.replaceChildren(
      ...shown.map((tab) => {
        const button = document.createElement('button')
        button.type = 'button'
        if (tab.id === active) button.setAttribute('aria-current', 'true')
        button.appendChild(document.createElement('span')).textContent = tab.name
        button.appendChild(document.createElement('kbd')).textContent = tab.dirty ? '未保存' : folderOf(tab.path)
        button.addEventListener('click', () => {
          showList(false)
          actions.select(tab.id)
        })
        return button
      }),
    )
    showList(true)
    const left = more.getBoundingClientRect().left - 130
    list.style.left = `${Math.max(8, Math.min(left, window.innerWidth - 300))}px`
    list.querySelector<HTMLElement>('[aria-current]')?.focus()
  })
  list.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    showList(false)
    more.focus()
  })
  document.addEventListener('mousedown', (event) => {
    const target = event.target as Node
    if (!list.contains(target) && !more.contains(target)) showList(false)
  })

  return { draw }
}
