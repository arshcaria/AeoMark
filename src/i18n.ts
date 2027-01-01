/** Texts of the user interface. To add a language, add a file to locales and list it here. */
import * as en from './locales/en-US'
import * as zh from './locales/zh-CN'

export type Key = keyof typeof zh.messages
export type Messages = Record<Key, string>

const LOCALES = {
  'zh-CN': { name: '简体中文', ...(zh as { messages: Messages; phrases: Record<string, string> }) },
  'en-US': { name: 'English (US)', ...en },
}
export type Locale = keyof typeof LOCALES
export const localeNames = Object.entries(LOCALES).map(([code, { name }]) => [code as Locale, name] as const)

export const systemLocale = (): Locale => (/^zh\b/i.test(navigator.language) ? 'zh-CN' : 'en-US')

let current: Locale = systemLocale()
export const locale = () => current

export function setLocale(next: string) {
  current = next in LOCALES ? (next as Locale) : systemLocale()
  document.documentElement.lang = current
}

/** A text in the current language. "{name}" stands for a value. */
export function t(key: Key, values: Record<string, string | number> = {}): string {
  return LOCALES[current].messages[key].replace(/\{(\w+)\}/g, (all, name: string) => String(values[name] ?? all))
}

export const searchPhrases = () => LOCALES[current].phrases

/** Errors from Rust are codes such as "@encoding|GBK". Others are texts of the system. */
export function errorText(error: unknown): string {
  const text = typeof error === 'string' ? error : ((error as { message?: string } | null)?.message ?? String(error))
  const [code, ...values] = text.split('|')
  const key = `error.${code!.slice(1)}`
  if (!text.startsWith('@') || !(key in LOCALES[current].messages)) return text
  return t(key as Key, Object.fromEntries(values.map((value, i) => [i, value])))
}

/** Translates elements with data-t (text), data-t-title and data-t-label. */
export function translatePage() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-t]')) el.textContent = t(el.dataset.t as Key)
  for (const el of document.querySelectorAll<HTMLElement>('[data-t-title]')) el.title = t(el.dataset.tTitle as Key)
  for (const el of document.querySelectorAll<HTMLElement>('[data-t-label]')) {
    el.setAttribute('aria-label', t(el.dataset.tLabel as Key))
  }
}
