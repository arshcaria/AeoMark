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

export const tell = (title: string, text: string) => ask(title, text, [{ value: 'ok', label: '知道了', primary: true }])

export interface MenuItem {
  label: string
  keys?: string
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

/** The menu has columns, which consist of groups. */
export function setupMenu(columns: MenuItem[][][], onClose: () => void) {
  const button = $<HTMLButtonElement>('menu-button')
  const menu = $('menu')
  for (const groups of columns) {
    const column = menu.appendChild(document.createElement('div'))
    groups.forEach((group, i) => {
      if (i) column.appendChild(document.createElement('hr'))
      for (const item of group) {
        const el = column.appendChild(document.createElement('button'))
        el.type = 'button'
        el.setAttribute('role', 'menuitem')
        el.append(Object.assign(document.createElement('span'), { textContent: item.label }))
        if (item.keys) el.append(Object.assign(document.createElement('kbd'), { textContent: item.keys }))
        el.addEventListener('click', () => {
          close()
          item.run()
        })
      }
    })
  }
  const items = [...menu.querySelectorAll('button')]
  const toggle = (open: boolean) => {
    menu.hidden = !open
    button.setAttribute('aria-expanded', String(open))
  }
  const close = () => {
    if (menu.hidden) return
    toggle(false)
    onClose()
  }
  button.addEventListener('click', () => {
    if (!menu.hidden) return close()
    toggle(true)
    items[0]?.focus()
  })
  document.addEventListener('mousedown', (event) => {
    const target = event.target as Node
    if (!menu.contains(target) && !button.contains(target)) toggle(false)
  })
  menu.addEventListener('keydown', (event) => {
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') close()
    else if (event.key === 'ArrowDown') items[(at + 1) % items.length]?.focus()
    else if (event.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus()
    else return
    event.preventDefault()
  })
}

let messageTimer = 0
export function flash(text: string) {
  $('message').textContent = text
  clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => ($('message').textContent = ''), 2500)
}

/** Chinese and Japanese characters count one by one, other text by words. */
export function countWords(text: string): number {
  return text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+?(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\p{L}\p{N}'’_-]|$)/gu)?.length ?? 0
}
