import { t } from './i18n'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

export interface Choice {
  value: string
  label: string
  primary?: boolean
}

let queue: Promise<unknown> = Promise.resolve()

/** Shows a question and resolves to the chosen value, or `null` when dismissed. */
export function ask(title: string, text: string, choices: Choice[]): Promise<string | null> {
  const show = () =>
    new Promise<string | null>((resolve) => {
      const dialog = $<HTMLDialogElement>('dialog')
      $('dialog-title').textContent = title
      $('dialog-text').textContent = text
      dialog.returnValue = ''
      $('dialog-buttons').replaceChildren(
        ...choices.map((choice) => {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = choice.label
          button.classList.toggle('primary', Boolean(choice.primary))
          button.autofocus = Boolean(choice.primary)
          button.addEventListener('click', () => dialog.close(choice.value))
          return button
        }),
      )
      dialog.addEventListener('close', () => resolve(dialog.returnValue || null), { once: true })
      dialog.showModal()
    })
  const result = queue.then(show)
  queue = result
  return result
}

export const tell = (title: string, text: string) => ask(title, text, [{ value: 'ok', label: t('ok'), primary: true }])

export interface MenuItem {
  label: string
  keys?: string
  disabled?: boolean
  run: () => void
}

/** A small line drawing in a 10 by 10 box. */
export function icon(path: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 10 10')
  svg.setAttribute('class', 'icon-shape')
  svg.setAttribute('aria-hidden', 'true')
  svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path')).setAttribute('d', path)
  return svg
}

/** Groups of menu items with lines between them. */
export function menuGroups(groups: MenuItem[][], close: () => void): HTMLElement {
  const column = document.createElement('div')
  groups.forEach((group, i) => {
    if (i) column.appendChild(document.createElement('hr'))
    for (const item of group) {
      const el = column.appendChild(document.createElement('button'))
      el.type = 'button'
      el.disabled = item.disabled ?? false
      el.setAttribute('role', 'menuitem')
      el.append(Object.assign(document.createElement('span'), { textContent: item.label }))
      if (item.keys) el.append(Object.assign(document.createElement('kbd'), { textContent: item.keys }))
      el.addEventListener('click', () => {
        close()
        item.run()
      })
    }
  })
  return column
}

/** Before anyone else, as the parts of the title bar that move the window keep the event to themselves. */
export const pressedOutside = (elements: HTMLElement[], hide: () => void) =>
  window.addEventListener('mousedown', (event) => elements.some((el) => el.contains(event.target as Node)) || hide(), true)

function menuKeys(panel: HTMLElement, close: () => void) {
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close()
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...panel.querySelectorAll<HTMLElement>('[role=menuitem]:enabled')]
      if (!items.length) return
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]!.focus()
    } else return
    event.preventDefault()
  })
}

/** A panel that a button opens. It is drawn anew every time. */
export function setupPopup(
  button: HTMLElement,
  panel: HTMLElement,
  draw: (panel: HTMLElement, close: () => void) => void,
  onClose: () => void = () => button.focus(),
) {
  const hide = () => {
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
  }
  const close = () => {
    if (panel.hidden) return
    hide()
    onClose()
  }
  const toggle = () => {
    if (!panel.hidden) return close()
    panel.replaceChildren()
    draw(panel, close)
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')
    panel.querySelector<HTMLElement>('button:enabled, input')?.focus()
  }
  button.addEventListener('click', toggle)
  pressedOutside([panel, button], hide)
  menuKeys(panel, close)
  return { toggle, hide }
}

/** A menu that opens where the mouse is. */
export function setupContextMenu(panel: HTMLElement, onClose: () => void) {
  const hide = () => (panel.hidden = true)
  const close = () => {
    hide()
    onClose()
  }
  menuKeys(panel, close)
  pressedOutside([panel], hide)
  window.addEventListener('blur', hide)
  window.addEventListener('resize', hide)
  return (x: number, y: number, groups: MenuItem[][]) => {
    panel.replaceChildren(menuGroups(groups, close))
    panel.hidden = false
    panel.style.left = `${Math.max(4, Math.min(x, window.innerWidth - panel.offsetWidth - 4))}px`
    panel.style.top = `${Math.max(4, Math.min(y, window.innerHeight - panel.offsetHeight - 4))}px`
    panel.querySelector<HTMLElement>('button:enabled')?.focus()
  }
}

/** A few buttons of which one is chosen. */
export function segments<T extends string | number | boolean>(list: readonly (readonly [T, string])[], choose: (value: T) => void) {
  const element = document.createElement('div')
  element.className = 'segments'
  element.setAttribute('role', 'group')
  const buttons = list.map(([value, label]) => {
    const button = element.appendChild(document.createElement('button'))
    button.type = 'button'
    button.textContent = label
    button.addEventListener('click', () => choose(value))
    return { value, button }
  })
  const select = (chosen: T) => {
    for (const { value, button } of buttons) button.setAttribute('aria-pressed', String(value === chosen))
  }
  return { element, select }
}

let messageTimer = 0
export function flash(text: string, duration = 2500) {
  $('message').textContent = text
  clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => ($('message').textContent = ''), duration)
}

/** Chinese and Japanese characters count one by one, other text by words. */
export function countWords(text: string): number {
  return text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+?(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\p{L}\p{N}'’_-]|$)/gu)?.length ?? 0
}
