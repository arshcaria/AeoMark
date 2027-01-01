/** The page with the settings. */
import { version } from '../package.json'
import { localeNames, t } from './i18n'
import { change, onSettings, resetSettings, type Setting, settings, type Settings } from './settings'
import { segments } from './ui'
import { widthChoices } from './width'

export function setupSettingsPage() {
  const page = document.getElementById('settings')!
  /** Make the controls show the current settings. */
  let updates: (() => void)[] = []

  function build() {
    updates = []
    const inner = document.createElement('div')
    inner.className = 'inner'
    const section = (tag: 'h1' | 'h2', text: string) => {
      inner.appendChild(document.createElement(tag)).textContent = text
    }
    const row = (title: string, hint: string, control: HTMLElement) => {
      const el = inner.appendChild(document.createElement('div'))
      el.className = 'row'
      const text = el.appendChild(document.createElement('span'))
      text.textContent = title
      if (hint) text.appendChild(document.createElement('small')).textContent = hint
      control.setAttribute('aria-label', title)
      el.append(control)
    }
    const choice = <K extends Setting>(name: K, title: string, hint: string, list: readonly (readonly [Settings[K], string])[]) => {
      const { element, select } = segments(list, (value) => change({ [name]: value }))
      updates.push(() => select(settings[name]))
      row(title, hint, element)
    }
    const toggle = (name: 'restore' | 'keepUnsaved' | 'autosave' | 'spell', title: string, hint: string) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'switch'
      el.setAttribute('role', 'switch')
      el.addEventListener('click', () => change({ [name]: !settings[name] }))
      updates.push(() => el.setAttribute('aria-checked', String(settings[name])))
      row(title, hint, el)
    }

    section('h1', t('settings'))
    section('h2', t('settings.general'))
    const language = document.createElement('select')
    for (const [value, name] of [['system', t('settings.system')] as const, ...localeNames]) language.add(new Option(name, value))
    language.addEventListener('change', () => change({ language: language.value }))
    updates.push(() => (language.value = settings.language))
    row(t('settings.language'), '', language)
    toggle('restore', t('settings.restore'), t('settings.restoreHint'))
    toggle('keepUnsaved', t('settings.keepUnsaved'), t('settings.keepUnsavedHint'))

    section('h2', t('settings.appearance'))
    choice('theme', t('settings.theme'), '', [
      ['system', t('settings.system')],
      ['light', t('settings.light')],
      ['dark', t('settings.dark')],
    ])
    choice('font', t('settings.font'), '', [
      ['sans', t('settings.sans')],
      ['serif', t('settings.serif')],
    ])
    const slide = document.createElement('div')
    slide.className = 'slide'
    const range = slide.appendChild(document.createElement('input'))
    Object.assign(range, { type: 'range', min: '12', max: '24' })
    range.setAttribute('aria-label', t('settings.size'))
    const value = slide.appendChild(document.createElement('output'))
    range.addEventListener('input', () => change({ size: Number(range.value) }))
    updates.push(() => {
      range.value = String(settings.size)
      value.textContent = `${settings.size} px`
    })
    row(t('settings.size'), '', slide)
    choice('leading', t('settings.leading'), '', [
      [1.5, t('settings.compact')],
      [1.75, t('settings.standard')],
      [2, t('settings.loose')],
    ])
    choice('width', t('settings.width'), t('settings.widthHint'), widthChoices())

    section('h2', t('settings.editing'))
    toggle('autosave', t('settings.autosave'), t('settings.autosaveHint'))
    toggle('spell', t('settings.spell'), t('settings.spellHint'))
    choice('eol', t('settings.eol'), t('settings.eolHint'), [
      ['lf', 'LF'],
      ['crlf', 'CRLF'],
    ])

    section('h2', t('settings.about'))
    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'plain'
    reset.textContent = t('settings.reset')
    reset.addEventListener('click', resetSettings)
    row(`AeoMark ${version}`, '', reset)
    reset.removeAttribute('aria-label')

    const { scrollTop } = page
    page.replaceChildren(inner)
    page.scrollTop = scrollTop
    for (const update of updates) update()
  }

  build()
  onSettings((changed) => {
    if (changed('language')) {
      build()
      if (!page.hidden) page.querySelector('select')!.focus()
    } else for (const update of updates) update()
  })
}
