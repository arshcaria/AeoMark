/** Everything that needs the desktop shell. In a plain browser most of it is unavailable. */
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { type Key, t } from './i18n'

export interface OpenedFile {
  path: string
  text: string
  encoding: string
  fingerprint: string
}

export type SaveError = { kind: 'conflict' } | { kind: 'failed'; message: string }

export const isDesktop = isTauri()

/** Files that were opened from outside since the last call. */
export const takeFiles = () => invoke<string[]>('take_files')
/** Whether to open the files of the last session again, as after an update. */
export const reopenRequested = () => invoke<boolean>('reopen_requested')
export const readDocument = (path: string) => invoke<OpenedFile>('read_document', { path })
export const diskFingerprint = (path: string) => invoke<string | null>('disk_fingerprint', { path })
/** Cheap, and different after every change. Empty when the file is gone, null when that is unknown. */
export const diskStamp = (path: string) => invoke<string | null>('disk_stamp', { path })
/** Calls again and again, to look for changes of the file that is shown. */
export const onDiskTick = (handler: () => void) => void setInterval(handler, 500)
export const pickOpen = () => invoke<string | null>('pick_open', { allFiles: t('file.allFiles') })
export const pickSave = (suggested: string) => invoke<string | null>('pick_save', { suggested, allFiles: t('file.allFiles') })
/** Shows a file in the file manager. */
export const reveal = (path: string) => invoke<void>('reveal', { path })
export const openExternal = (url: string) => invoke<void>('open_external', { url })

/** Resolves to the new fingerprint, rejects with a `SaveError`. */
export const writeDocument = (path: string, text: string, encoding: string, expected: string | null) =>
  invoke<string>('write_document', { path, text, encoding, expected })

/** Changes that were not saved, as JSON under a name. They outlive the program. */
export const writeBackup = (id: string, content: string) => invoke<void>('write_backup', { id, content })
export const removeBackup = (id: string) => invoke<void>('remove_backup', { id })
export const readBackups = () => invoke<[id: string, content: string][]>('read_backups')

export function setTitle(title: string) {
  document.title = title
  if (isDesktop) void getCurrentWindow().setTitle(title)
}

/** The frame of the window and menus of the system. */
export const setTheme = (theme: 'light' | 'dark' | null) => void (isDesktop && getCurrentWindow().setTheme(theme))

export const requestClose = () => void getCurrentWindow().close()
export const closeWindow = () => getCurrentWindow().destroy()

export function onCloseRequested(handler: () => void) {
  void getCurrentWindow().onCloseRequested((event) => {
    event.preventDefault()
    handler()
  })
}

/** Another AeoMark was started with a file, which belongs into this window. */
export const onFilesWaiting = (handler: () => void) => void listen('files-waiting', handler)

/** Connects the buttons that stand in for the ones of the system. */
export function setupWindowButtons(draw: (button: HTMLElement, maximized: boolean, label: Key) => void) {
  const current = getCurrentWindow()
  const maximize = document.getElementById('maximize')!
  const update = async () => {
    const maximized = await current.isMaximized()
    draw(maximize, maximized, maximized ? 'window.restore' : 'window.maximize')
  }
  document.getElementById('minimize')!.addEventListener('click', () => void current.minimize())
  document.getElementById('close')!.addEventListener('click', () => void current.close())
  maximize.addEventListener('click', () => void current.toggleMaximize())
  // A native window on top of the button takes its mouse events.
  void listen<boolean>('maximize-hover', ({ payload }) => maximize.classList.toggle('hover', payload))
  void current.onResized(() => void update())
  void update()
}

export function onFilesDropped(handler: (paths: string[]) => void) {
  void getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === 'drop' && payload.paths.length) handler(payload.paths)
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
