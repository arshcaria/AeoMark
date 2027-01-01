/** Everything that needs the desktop shell. In a plain browser most of it is unavailable. */
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'

export interface OpenedFile {
  path: string
  text: string
  encoding: string
  fingerprint: string
}

export type SaveError = { kind: 'conflict' } | { kind: 'failed'; message: string }

export const isDesktop = isTauri()

export const startupFile = () => invoke<string | null>('startup_file')
export const readDocument = (path: string) => invoke<OpenedFile>('read_document', { path })
export const diskFingerprint = (path: string) => invoke<string | null>('disk_fingerprint', { path })
export const pickOpen = () => invoke<string | null>('pick_open')
export const pickSave = (suggested: string) => invoke<string | null>('pick_save', { suggested })
export const openExternal = (url: string) => invoke<void>('open_external', { url })

/** Resolves to the new fingerprint, rejects with a `SaveError`. */
export const writeDocument = (path: string, text: string, encoding: string, expected: string | null) =>
  invoke<string>('write_document', { path, text, encoding, expected })

export function setTitle(title: string) {
  document.title = title
  if (isDesktop) void getCurrentWindow().setTitle(title)
}

export const closeWindow = () => getCurrentWindow().destroy()

export function onCloseRequested(handler: () => void) {
  void getCurrentWindow().onCloseRequested((event) => {
    event.preventDefault()
    handler()
  })
}

export function onFileDropped(handler: (path: string) => void) {
  void getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === 'drop' && payload.paths[0]) handler(payload.paths[0])
  })
}

/** Makes an image path from a document loadable. Relative paths start at the document. */
export function imageUrl(src: string, documentPath: string | null): string {
  if (/^(https?|data|asset):/i.test(src)) return src
  let path = src.replace(/^file:\/\/\/?/i, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    // A literal "%" in the file name.
  }
  const absolute = /^([a-z]:[\\/]|[\\/])/i.test(path)
  if (!absolute) {
    if (!documentPath) return src
    path = joinPath(documentPath.replace(/[\\/][^\\/]*$/, ''), path)
  }
  return isDesktop ? convertFileSrc(path) : src
}

export function joinPath(directory: string, relative: string): string {
  const separator = directory.includes('\\') ? '\\' : '/'
  const parts = directory.split(/[\\/]/)
  for (const part of relative.split(/[\\/]/)) {
    if (part === '..') {
      if (parts.length > 1) parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join(separator)
}
