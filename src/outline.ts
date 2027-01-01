/** The list of headings next to the text. */
import { EditorView, type ViewUpdate } from '@codemirror/view'
import { findHeadings, type Heading } from './editor/headings'
import { linePrefix } from './editor/structure'
import { t } from './i18n'
import { icon } from './ui'

const NARROW = '(max-width: 760px)'
const STORE = 'outline'
/** Space between the top of the window and a heading after jumping to it. */
const MARGIN = 20

export function setupOutline(view: EditorView) {
  const aside = document.getElementById('outline')!
  const nav = document.getElementById('outline-items')!
  const button = document.getElementById('outline-button')!
  const narrow = typeof matchMedia === 'function' ? matchMedia(NARROW) : null
  const isNarrow = () => narrow?.matches ?? false

  let headings: Heading[] = []
  /** Starts of the headings whose sub-headings are hidden. */
  let folded = new Set<number>()
  let open = !isNarrow() && localStorage.getItem(STORE) !== 'closed'
  let timer = 0
  let drawn = ''

  function show(next: boolean, remember = true) {
    open = next
    if (remember && !isNarrow()) localStorage.setItem(STORE, open ? 'open' : 'closed')
    aside.hidden = !open
    button.setAttribute('aria-pressed', String(open))
    if (open) refresh()
  }

  function refresh() {
    clearTimeout(timer)
    if (!open) return
    const found = findHeadings(view.state)
    headings = found.headings
    draw()
    // Long documents are parsed in several steps.
    if (!found.complete) timer = window.setTimeout(refresh, 100)
  }

  function draw() {
    const rows: { heading: Heading; parent: boolean }[] = []
    let hide = 9
    headings.forEach((heading, i) => {
      if (heading.level > hide) return
      hide = folded.has(heading.from) ? heading.level : 9
      rows.push({ heading, parent: (headings[i + 1]?.level ?? 0) > heading.level })
    })
    const key = JSON.stringify(rows.map(({ heading: h, parent }) => [h.level, h.text, parent, folded.has(h.from)]))
    if (key !== drawn || !nav.hasChildNodes()) {
      drawn = key
      nav.replaceChildren(...rows.map(({ heading, parent }) => row(heading, parent)))
      if (!rows.length) {
        const empty = nav.appendChild(document.createElement('p'))
        empty.className = 'empty'
        empty.textContent = t('outline.empty')
      }
    }
    // Typing above moves headings without changing what is drawn.
    nav.querySelectorAll<HTMLElement>('.item').forEach((el, i) => (el.dataset.from = String(rows[i]!.heading.from)))
    markCurrent()
  }

  function row(heading: Heading, parent: boolean) {
    const el = document.createElement('div')
    el.className = 'item'
    el.classList.toggle('top', heading.level === 1)
    el.style.setProperty('--d', String(heading.level))
    const fold = el.appendChild(document.createElement('button'))
    fold.type = 'button'
    fold.className = 'fold'
    fold.append(icon('M3 1l4 4-4 4'))
    if (parent) {
      fold.setAttribute('aria-label', t('outline.fold'))
      fold.setAttribute('aria-expanded', String(!folded.has(heading.from)))
    } else fold.style.visibility = 'hidden'
    const go = el.appendChild(document.createElement('button'))
    go.type = 'button'
    go.className = 'go'
    go.textContent = go.title = heading.text
    return el
  }

  function markCurrent() {
    if (!open) return
    const top = view.scrollDOM.scrollTop - view.contentDOM.offsetTop
    const pos = view.lineBlockAtHeight(Math.max(0, top + MARGIN + 40)).to
    const items = [...nav.querySelectorAll<HTMLElement>('.item')]
    let now = items[0]
    for (const item of items) if (Number(item.dataset.from) <= pos) now = item
    for (const item of items) {
      if (item.classList.toggle('now', item === now)) item.scrollIntoView?.({ block: 'nearest' })
    }
  }

  function jump(from: number) {
    const { state, scrollDOM } = view
    const line = state.doc.lineAt(Math.min(from, state.doc.length))
    view.dispatch({ selection: { anchor: linePrefix(state, line).to } })
    view.focus()
    const target = () =>
      view.lineBlockAt(line.from).top + view.documentTop - scrollDOM.getBoundingClientRect().top + scrollDOM.scrollTop - MARGIN
    /** Heights further away are only estimates until they have been on the screen. */
    const exact = (tries = 4) => {
      if (view.state.doc !== state.doc) return
      const before = scrollDOM.scrollTop
      scrollDOM.scrollTop = target()
      if (tries && Math.abs(scrollDOM.scrollTop - before) > 1) requestAnimationFrame(() => requestAnimationFrame(() => exact(tries - 1)))
    }
    const top = target()
    const far = Math.abs(top - scrollDOM.scrollTop) > scrollDOM.clientHeight * 3
    if (far || matchMedia('(prefers-reduced-motion: reduce)').matches) return exact()
    scrollDOM.scrollTo({ top, behavior: 'smooth' })
    const arrived = () => {
      clearTimeout(late)
      scrollDOM.removeEventListener('scrollend', arrived)
      exact()
    }
    const late = window.setTimeout(arrived, 900)
    scrollDOM.addEventListener('scrollend', arrived)
  }

  nav.addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const item = target.closest<HTMLElement>('.item')
    if (!item) return
    const from = Number(item.dataset.from)
    if (target.closest('.fold')) {
      if (!folded.delete(from)) folded.add(from)
      draw()
      return
    }
    if (isNarrow()) show(false)
    jump(from)
  })
  const toggle = () => {
    show(!open)
    if (!open) view.focus()
  }
  button.addEventListener('click', toggle)
  document.getElementById('outline-close')!.addEventListener('click', toggle)
  narrow?.addEventListener('change', () => show(!isNarrow() && localStorage.getItem(STORE) !== 'closed', false))
  let frame = 0
  view.scrollDOM.addEventListener('scroll', () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(markCurrent)
  })
  show(open, false)

  return {
    toggle,
    refresh,
    /** The language has changed. */
    redraw() {
      drawn = ''
      nav.replaceChildren()
      refresh()
    },
    /** Another document is shown. */
    reset() {
      folded = new Set()
      refresh()
    },
    changed(update: ViewUpdate) {
      folded = new Set([...folded].map((pos) => update.changes.mapPos(pos, 1)))
      for (const heading of headings) heading.from = update.changes.mapPos(heading.from, 1)
      clearTimeout(timer)
      timer = window.setTimeout(refresh, 150)
    },
  }
}
