/** What the user can choose, and where it is stored. Changes take effect at once. */
import { setLocale } from './i18n'

/** Full width. Other widths are the number of Chinese characters in a line. */
export const FULL = 0

const defaults = {
  language: 'system',
  restore: true,
  /** Quit without asking, and bring unsaved changes back the next time. */
  keepUnsaved: true,
  theme: 'system' as 'system' | 'light' | 'dark',
  font: 'sans' as 'sans' | 'serif',
  size: 16,
  leading: 1.75,
  width: 48,
  autosave: false,
  spell: false,
  eol: 'lf' as 'lf' | 'crlf',
}
export type Settings = typeof defaults
export type Setting = keyof Settings

const STORE = 'settings'

/** Reads JSON that an older or newer version may have written. */
export function readStore<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback
  } catch {
    return fallback
  }
}

function load(): Settings {
  const stored = readStore<Record<string, unknown>>(STORE, {})
  const known = Object.entries(stored).filter(([key, value]) => key in defaults && typeof value === typeof defaults[key as Setting])
  return { ...defaults, ...Object.fromEntries(known) }
}

// Before 0.3 everything was in Chinese, whatever the language of the system. It
// stays that way for those who are used to it. Their session has only paths.
if (localStorage.getItem(STORE) === null && readStore<{ paths?: unknown }>('session', {}).paths) {
  localStorage.setItem(STORE, '{"language":"zh-CN"}')
}

export const settings: Settings = load()
setLocale(settings.language)

type Listener = (changed: (name: Setting) => boolean) => void
const listeners: Listener[] = []
export const onSettings = (listener: Listener) => void listeners.push(listener)

export function change(patch: Partial<Settings>) {
  const names = (Object.keys(patch) as Setting[]).filter((name) => patch[name] !== settings[name])
  if (!names.length) return
  Object.assign(settings, patch)
  localStorage.setItem(STORE, JSON.stringify(settings))
  if (names.includes('language')) setLocale(settings.language)
  for (const listener of listeners) listener((name) => names.includes(name))
}

export const resetSettings = () => change({ ...defaults })

// --- Theme -----------------------------------------------------------------

const systemDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
export const isDark = () => (settings.theme === 'system' ? (systemDark?.matches ?? false) : settings.theme === 'dark')

export function onThemeChange(listener: () => void) {
  let dark = isDark()
  const check = () => {
    if (dark === isDark()) return
    dark = !dark
    listener()
  }
  systemDark?.addEventListener('change', check)
  onSettings(check)
}
