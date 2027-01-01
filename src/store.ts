/** What is remembered about files: which were opened last, and their width. */
import { readStore } from './settings'

const RECENT = 'recent'
const RECENT_LIMIT = 15
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export const recentFiles = () => readStore<string[]>(RECENT, [])
const setRecent = (paths: string[]) => localStorage.setItem(RECENT, JSON.stringify(paths.slice(0, RECENT_LIMIT)))
export const addRecent = (path: string) => setRecent([path, ...recentFiles().filter((other) => !same(other, path))])
export const forgetRecent = (path: string) => setRecent(recentFiles().filter((other) => !same(other, path)))
export const clearRecent = () => setRecent([])

const WIDTHS = 'widths'
const WIDTH_LIMIT = 500

export const storedWidth = (path: string): number | undefined => readStore<Record<string, number>>(WIDTHS, {})[path.toLowerCase()]

/** `undefined` goes back to the default width. */
export function storeWidth(path: string, width: number | undefined) {
  const entries = Object.entries(readStore<Record<string, number>>(WIDTHS, {})).filter(([key]) => key !== path.toLowerCase())
  if (width !== undefined) entries.push([path.toLowerCase(), width])
  localStorage.setItem(WIDTHS, JSON.stringify(Object.fromEntries(entries.slice(-WIDTH_LIMIT))))
}
