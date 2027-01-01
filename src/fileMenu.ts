/** The menu in the title bar: files, and which were opened last. */
import { t } from './i18n'
import { clearRecent, forgetRecent, recentFiles } from './store'
import { icon, type MenuItem, menuGroups, setupPopup } from './ui'

export function setupFileMenu(groups: () => MenuItem[][], open: (path: string) => void, onClose: () => void) {
  const button = document.getElementById('file-button')!
  const panel = document.getElementById('file-menu')!
  return setupPopup(
    button,
    panel,
    (panel, close) => {
      panel.append(menuGroups(groups(), close))
      const column = panel.appendChild(document.createElement('div'))
      const draw = () => {
        const paths = recentFiles()
        const head = document.createElement('h3')
        head.append(t('file.recent'))
        if (paths.length) {
          const clear = head.appendChild(document.createElement('button'))
          clear.type = 'button'
          clear.textContent = t('file.clear')
          clear.addEventListener('click', () => {
            clearRecent()
            draw()
            button.focus()
          })
        }
        column.replaceChildren(head, ...paths.map(row))
        if (!paths.length) {
          const empty = column.appendChild(document.createElement('p'))
          empty.textContent = t('file.noRecent')
        }
      }
      const row = (path: string) => {
        const el = document.createElement('div')
        el.className = 'recent'
        const at = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
        const main = el.appendChild(document.createElement('button'))
        main.type = 'button'
        main.title = path
        main.setAttribute('role', 'menuitem')
        main.appendChild(document.createElement('b')).textContent = path.slice(at + 1)
        main.appendChild(document.createElement('small')).textContent = path.slice(0, Math.max(at, 0))
        main.addEventListener('click', () => {
          close()
          open(path)
        })
        const forget = el.appendChild(document.createElement('button'))
        forget.type = 'button'
        forget.className = 'forget'
        forget.title = t('file.forget')
        forget.setAttribute('aria-label', t('file.forget'))
        forget.append(icon('M1 1l8 8M9 1L1 9'))
        forget.addEventListener('click', () => {
          forgetRecent(path)
          draw()
          button.focus()
        })
        return el
      }
      draw()
    },
    onClose,
  )
}
