/**
 * The width of the text. It is the number of characters in a line, so that it
 * stays the same for the reader when the font size changes.
 */
import type { EditorView } from '@codemirror/view'
import { locale, t } from './i18n'
import { change, FULL, settings } from './settings'
import { flash, segments, setupPopup } from './ui'

const MIN = 30
const MAX = 120
/** As in style.css: space left and right of the text. */
const PADDING = 48
/** Distance between the text and the lines that can be dragged. */
const GAP = 18

export const widthChoices = () =>
  [
    [40, t('width.narrow')],
    [48, t('width.standard')],
    [64, t('width.wide')],
    [FULL, t('width.full')],
  ] as const

/** Latin letters are about half as wide as Chinese characters. */
const inLetters = (width: number) => (locale() === 'zh-CN' ? width : width * 2)
const label = (width: number) => (width === FULL ? t('width.full') : t('width.value', { count: inLetters(width) }))

export interface WidthOwner {
  /** Width of the shown document, `undefined` when it uses the default. */
  get(): number | undefined
  set(width: number | undefined): void
}

export function setupWidth(view: EditorView, owner: WidthOwner) {
  const area = document.getElementById('editor')!
  const button = document.getElementById('width-button')!
  const tip = document.getElementById('width-tip')!
  const edges = [...document.querySelectorAll<HTMLElement>('.edge')]
  const current = () => owner.get() ?? settings.width

  function place() {
    const outer = area.getBoundingClientRect()
    const scroller = view.scrollDOM.getBoundingClientRect()
    const text = view.contentDOM.getBoundingClientRect()
    const inset = (parseFloat(getComputedStyle(view.contentDOM).paddingLeft) || PADDING) - GAP
    edges.forEach((edge, i) => {
      edge.style.left = `${(i ? text.right - inset : text.left + inset) - outer.left}px`
      edge.style.top = `${scroller.top - outer.top}px`
    })
  }

  function apply() {
    const width = current()
    area.style.setProperty('--page', width === FULL ? 'none' : `${width * settings.size + 2 * PADDING}px`)
    button.textContent = width === FULL ? t('width.buttonFull') : t('width.button', { count: inLetters(width) })
    view.requestMeasure()
    place()
  }

  const set = (width: number | undefined) => {
    owner.set(width)
    apply()
  }

  setupPopup(button, document.getElementById('width-popup')!, (panel) => {
    const head = panel.appendChild(document.createElement('p'))
    head.append(t('width.title'))
    const value = head.appendChild(document.createElement('output'))
    const range = panel.appendChild(document.createElement('input'))
    Object.assign(range, { type: 'range', min: String(MIN), max: String(MAX) })
    range.setAttribute('aria-label', t('width.title'))
    const choices = segments<number>(widthChoices(), (width) => {
      set(width)
      update()
    })
    panel.append(choices.element)
    const note = panel.appendChild(document.createElement('small'))
    const foot = panel.appendChild(document.createElement('div'))
    foot.className = 'foot'
    const action = (text: string, run: () => void) => {
      const el = foot.appendChild(document.createElement('button'))
      el.type = 'button'
      el.textContent = text
      el.addEventListener('click', () => {
        run()
        update()
      })
      return el
    }
    const reset = action(t('width.reset'), () => set(undefined))
    const makeDefault = action(t('width.makeDefault'), () => {
      const width = current()
      owner.set(undefined)
      change({ width })
      apply()
      flash(t('width.defaultChanged'))
    })
    const update = () => {
      const width = current()
      value.textContent = label(width)
      range.value = String(width === FULL ? MAX : width)
      choices.select(width)
      note.textContent = t(owner.get() === undefined ? 'width.shared' : 'width.own')
      reset.disabled = owner.get() === undefined
      makeDefault.disabled = width === settings.width
    }
    range.addEventListener('input', () => {
      set(Number(range.value))
      update()
    })
    update()
  })

  edges.forEach((edge) => {
    let from = 0
    let moved = false
    edge.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      edge.setPointerCapture(event.pointerId)
      from = event.clientX
      moved = false
      area.classList.add('resizing')
    })
    edge.addEventListener('pointermove', (event) => {
      if (!edge.hasPointerCapture(event.pointerId)) return
      if (!moved && Math.abs(event.clientX - from) < 4) return
      moved = true
      const text = view.contentDOM.getBoundingClientRect()
      const middle = (text.left + text.right) / 2
      const wanted = Math.abs(event.clientX - middle) * 2
      const room = view.scrollDOM.clientWidth
      set(wanted > room - 2 * GAP ? FULL : Math.max(MIN, Math.round((wanted - 2 * GAP) / settings.size)))
      tip.hidden = false
      tip.textContent = label(current())
      tip.style.left = `${middle - area.getBoundingClientRect().left}px`
    })
    for (const type of ['pointerup', 'pointercancel'] as const) {
      edge.addEventListener(type, () => {
        area.classList.remove('resizing')
        tip.hidden = true
      })
    }
    edge.addEventListener('dblclick', () => {
      set(undefined)
      flash(t('width.wasReset'))
    })
    // The lines lie on top of the text, which still has to scroll.
    edge.addEventListener('wheel', (event) => view.scrollDOM.scrollBy({ top: event.deltaY }), { passive: true })
  })
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(place)
    observer.observe(view.scrollDOM)
    observer.observe(area)
  }

  return { apply }
}
