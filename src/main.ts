import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { type EditorState, type StateCommand, type StateEffect, Text } from '@codemirror/state'
import { EditorView, runScopeHandlers, type ViewUpdate } from '@codemirror/view'
import { createState, replaceText, setContext, setLivePreview, updatePreferences } from './editor'
import {
  insertCodeBlock,
  insertDiagram,
  insertLink,
  insertMath,
  insertTable,
  setHeading,
  toggleInline,
  toggleLines,
} from './editor/commands'
import type { EditorContext } from './editor/context'
import { mainLineEnding, serialize } from './editor/lineEndings'
import { setupFileMenu } from './fileMenu'
import { errorText, type Key, locale, t, translatePage } from './i18n'
import { setupOutline } from './outline'
import * as platform from './platform'
import { onSettings, readStore, settings } from './settings'
import { setupSettingsPage } from './settingsPage'
import { addRecent, forgetRecent, storedWidth, storeWidth } from './store'
import { setupTabs } from './tabs'
import { ask, countWords, flash, icon, menuGroups, setupContextMenu, setupPopup, tell } from './ui'
import { setupWidth } from './width'

interface OpenFile {
  path: string | null
  encoding: string
  fingerprint: string | null
}

const untitled = (): OpenFile => ({ path: null, encoding: 'UTF-8', fingerprint: null })

/** Where the reader was, as positions in the text. */
interface Place {
  head: number
  top: number
}

interface Tab {
  readonly id: number
  /** The settings are a tab without a document. */
  readonly settings: boolean
  file: OpenFile
  /** Out of date for the tab that is shown, see `stateOf`. */
  state: EditorState
  savedDoc: Text
  dirty: boolean
  live: boolean
  scroll: StateEffect<unknown> | null
  place: Place | null
  /** `undefined` uses the default. */
  width: number | undefined
  /** Saving automatically failed. Left to the user from then on. */
  stuck: boolean
  /** The file was deleted or moved. */
  gone: boolean
  /** What `platform.diskStamp` gave when the file was last compared with the text. */
  stamp: string | null
  /** The same for a change that has to wait because of unsaved changes. */
  noticed: string | null
  /** Names the copy of its unsaved changes, see `backUp`. */
  backup: string
  /** Which `preferences` its state was made with. */
  preferences: number
}

let live = true
let serial = 0
/** Counts the changes of language and settings that editors have to follow. */
let preferences = 0
let tabs: Tab[] = []
let active: Tab
/** Tabs that were closed, most recent last. */
const closed: Tab[] = []
const CLOSED_LIMIT = 20

const view = new EditorView({ parent: document.getElementById('editor')! })
const outline = setupOutline(view)

// --- Tabs ----------------------------------------------------------------

const stateOf = (tab: Tab) => (tab === active ? view.state : tab.state)
const nameOf = (tab: Tab) => (tab.settings ? t('settings') : (tab.file.path?.split(/[\\/]/).pop() ?? t('app.untitled')))
const samePath = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()

function editorContext({ path }: OpenFile): EditorContext {
  return {
    resolveImage: (src) => platform.imageUrl(src, path),
    openLink(url) {
      if (!platform.isDesktop) return
      platform.openExternal(url).catch((error) => tell(t('dialog.cannotOpenLink'), errorText(error)))
    },
  }
}

function setText(tab: Tab, text: string, file: OpenFile) {
  tab.file = file
  tab.live = live
  tab.scroll = null
  tab.place = null
  tab.stuck = tab.gone = false
  tab.stamp = tab.noticed = null
  tab.preferences = preferences
  tab.state = createState(text, {
    context: editorContext(file),
    live,
    newLine: settings.eol === 'crlf' ? '\r\n' : '\n',
    extra: EditorView.updateListener.of((update) => {
      if (update.docChanged) documentChanged(update)
    }),
  })
  tab.savedDoc = tab.state.doc
  tab.dirty = false
}

function createTab(text: string, file: OpenFile, isSettings = false): Tab {
  const tab = { id: ++serial, settings: isSettings, backup: crypto.randomUUID(), width: file.path ? storedWidth(file.path) : undefined } as Tab
  setText(tab, text, file)
  return tab
}

/** Remembers how the active tab looks before another one is shown. */
function keep() {
  active.state = view.state
  if (active.settings) return
  active.scroll = view.scrollSnapshot()
  active.place = placeNow()
}

function placeNow(): Place {
  const top = view.scrollDOM.getBoundingClientRect().top - view.documentTop
  return { head: view.state.selection.main.head, top: top > 0 ? view.lineBlockAtHeight(top).from : 0 }
}

/** Shows the state that is stored in the tab. */
function display(tab: Tab) {
  active = tab
  document.body.classList.toggle('on-settings', tab.settings)
  document.getElementById('settings')!.hidden = !tab.settings
  document.getElementById('editor')!.hidden = tab.settings
  view.setState(tab.state)
  if (tab.preferences !== preferences) updatePreferences(view)
  tab.preferences = preferences
  if (tab.live !== live) setLivePreview(view, live)
  tab.live = live
  view.scrollDOM.scrollTop = 0
  if (tab.scroll) view.dispatch({ effects: tab.scroll })
  else if (tab.place) {
    const at = (pos: number) => Math.min(pos, view.state.doc.length)
    const { head, top } = tab.place
    view.dispatch({
      selection: { anchor: at(head) },
      effects: top ? EditorView.scrollIntoView(at(top), { y: 'start', yMargin: 0 }) : [],
    })
  }
  outline.reset()
  width.apply()
  updateStatus()
  updateCount()
  drawTabs()
  view.focus()
}

function show(tab: Tab) {
  if (tab === active) return view.focus()
  keep()
  display(tab)
}

const isBlank = (tab: Tab) => !tab.settings && !tab.file.path && !tab.dirty && stateOf(tab).doc.length === 0

/** Opens a document. An untouched empty tab makes room for it. */
function addTab(text: string, file: OpenFile, place: Place | null = null) {
  const tab = createTab(text, file)
  tab.place = place
  insertTab(tab)
}

function insertTab(tab: Tab) {
  const at = tabs.indexOf(active)
  if ((tab.file.path || tab.dirty) && isBlank(active)) tabs[at] = tab
  else tabs.splice(at + 1, 0, tab)
  keep()
  display(tab)
}

function removeTab(tab: Tab) {
  const at = tabs.indexOf(tab)
  if (tab === active) keep()
  const blank = isBlank(tab)
  tabs.splice(at, 1)
  if (!blank && !tab.settings) closed.push(tab)
  if (closed.length > CLOSED_LIMIT) closed.shift()
  if (!tabs.length) tabs.push(createTab('', untitled()))
  const next = tab.settings && tabs.includes(beforeSettings!) ? beforeSettings! : tabs[Math.min(at, tabs.length - 1)]!
  if (tab === active) display(next)
  else drawTabs()
}

/** Where closing the settings leads back to. */
let beforeSettings: Tab | null = null
function openSettings() {
  const open = tabs.find((tab) => tab.settings)
  if (!active.settings) beforeSettings = active
  if (open) show(open)
  else {
    const tab = createTab('', untitled(), true)
    tabs.push(tab)
    keep()
    display(tab)
  }
  document.querySelector<HTMLElement>('#settings select')?.focus()
}

const width = setupWidth(view, {
  get: () => active.width,
  set(value) {
    active.width = value
    if (active.file.path) storeWidth(active.file.path, value)
  },
})

const openTabMenu = setupContextMenu(document.getElementById('tab-menu')!, () => view.focus())

const drawStrip = setupTabs({
  select: (id) => switchTo(tabs.find((tab) => tab.id === id)!),
  close: (id) => closeTab(tabs.find((tab) => tab.id === id)!),
  menu(id, x, y) {
    const at = tabs.findIndex((tab) => tab.id === id)
    const tab = tabs[at]!
    const many = (label: Key, targets: Tab[]) => ({ label: t(label), disabled: !targets.length, run: () => closeTabs(targets, tab) })
    openTabMenu(x, y, [
      [
        { label: t('tabs.closeThis'), keys: tab === active ? 'Ctrl+W' : undefined, run: () => closeTab(tab) },
        many('tabs.closeOthers', tabs.filter((other) => other !== tab)),
        many('tabs.closeLeft', tabs.slice(0, at)),
        many('tabs.closeRight', tabs.slice(at + 1)),
      ],
      [{ label: t('tabs.openFolder'), disabled: !tab.file.path || !platform.isDesktop, run: () => reveal(tab) }],
    ])
  },
  move(id, to) {
    const [tab] = tabs.splice(tabs.findIndex((other) => other.id === id), 1)
    tabs.splice(to, 0, tab!)
    drawTabs()
  },
}).draw

const SESSION = 'session'
interface Entry extends Place {
  /** Null for a document that was never saved. */
  path: string | null
  /** Where its unsaved changes are, if it has any. */
  backup?: string
}
/** Until 0.2 only the paths were stored. */
interface Session {
  tabs?: Entry[]
  paths?: string[]
  active: string | null
  activeBackup?: string
}
const lastSession = readStore<Session>(SESSION, { tabs: [], active: null })
/** Documents of the last session that are still being read. */
let pending: Entry[] = []

function drawTabs() {
  drawStrip(tabs.map((tab) => ({ id: tab.id, name: nameOf(tab), path: tab.file.path, dirty: tab.dirty, gone: tab.gone })), active.id)
  saveSession()
  backUpSoon()
}

/** While typing, `measure` stays off: looking up the place would force a layout. */
function saveSession(measure = false) {
  if (measure && !active.settings) active.place = placeNow()
  const backupOf = (tab: Tab) => (tab.dirty ? tab.backup : undefined)
  const entries = tabs.flatMap((tab): Entry[] => {
    const { path } = tab.file
    const { head, top } = tab.place ?? { head: 0, top: 0 }
    return path || tab.dirty ? [{ path, head, top, backup: backupOf(tab) }] : []
  })
  const shown = active.settings ? beforeSettings : active
  const session: Session = { tabs: [...entries, ...pending], active: shown?.file.path ?? null, activeBackup: shown ? backupOf(shown) : undefined }
  localStorage.setItem(SESSION, JSON.stringify(session))
}

let sessionTimer = 0
view.scrollDOM.addEventListener('scroll', () => {
  clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => saveSession(true), 500)
})

// --- Unsaved changes -------------------------------------------------------

/** What is stored of a document with unsaved changes. */
interface Backup extends OpenFile {
  text: string
}
/** The backups on disk, and what they were made from. */
const backups = new Map<string, { doc: Text; file: OpenFile }>()

const backupDue = () =>
  tabs.filter((tab) => {
    if (!tab.dirty) return false
    const stored = backups.get(tab.backup)
    return !stored || stored.file !== tab.file || !stored.doc.eq(stateOf(tab).doc)
  })

let backupTimer = 0
/** Not put off by more typing, so that little is lost when the program is killed. */
function backUpSoon() {
  if (backupTimer || !platform.isDesktop) return
  const delay = view.state.doc.length > 1_000_000 ? 5000 : 1000
  backupTimer = window.setTimeout(() => {
    backupTimer = 0
    // Tried again after the next change, and when quitting.
    backUp().then(
      // Typed while it was being written.
      () => backupDue().length && backUpSoon(),
      (error) => console.error(error),
    )
  }, delay)
}

let backingUp: Promise<void> | null = null
/** The user chose what to do with every change, so nothing is stored any more. */
let decided = false
/** Makes the backups match the tabs: one for each document with unsaved changes. */
const backUp = () => (backingUp ??= updateBackups().finally(() => (backingUp = null)))
async function updateBackups() {
  if (decided) return
  for (const tab of backupDue()) {
    // Closed or saved while another one was written.
    if (!tab.dirty || !tabs.includes(tab)) continue
    const state = stateOf(tab)
    const { file } = tab
    const content: Backup = { ...file, text: serialize(state) }
    await platform.writeBackup(tab.backup, JSON.stringify(content))
    backups.set(tab.backup, { doc: state.doc, file })
  }
  for (const id of [...backups.keys()]) {
    if (tabs.some((tab) => tab.dirty && tab.backup === id)) continue
    await platform.removeBackup(id)
    backups.delete(id)
  }
}

/** Whether all unsaved changes are safe on disk, also those typed while waiting. */
async function allBackedUp(): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await backUp()
    } catch {
      return false
    }
    if (!backupDue().length) return true
  }
  return false
}

async function quit() {
  if (settings.keepUnsaved) {
    if (settings.autosave) await saveDue()
    if (!(await allBackedUp())) for (const tab of backupDue()) if (!(await mayClose(tab))) return
  } else {
    for (const tab of [...tabs]) if (!(await mayClose(tab))) return
    await backingUp?.catch(() => {})
    decided = true
    for (const id of backups.keys()) await platform.removeBackup(id).catch(() => {})
  }
  saveSession(true)
  await platform.closeWindow()
}

let countTimer = 0
function documentChanged(update: ViewUpdate) {
  outline.changed(update)
  updateDirty(active)
  clearTimeout(countTimer)
  countTimer = window.setTimeout(updateCount, 300)
  autosaveSoon()
  backUpSoon()
}

function updateDirty(tab: Tab) {
  const dirty = !stateOf(tab).doc.eq(tab.savedDoc)
  if (dirty === tab.dirty) return
  tab.dirty = dirty
  updateStatus()
  drawTabs()
}

let shownTitle = ''
function updateStatus() {
  // scripts/install.ps1 reads from the dot whether anything is unsaved.
  const title = `${tabs.some((tab) => tab.dirty) ? '● ' : ''}${nameOf(active)} - AeoMark`
  if (title !== shownTitle) platform.setTitle((shownTitle = title))
  const ending = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[mainLineEnding(view.state)]
  document.getElementById('format')!.textContent = `${active.file.encoding} · ${ending}`
  document.getElementById('mode')!.textContent = t(live ? 'mode.live' : 'mode.source')
}

function updateCount() {
  const count = countWords(view.state.doc.toString())
  const text = t(count === 1 ? 'count.word' : 'count.words', { count: count.toLocaleString(locale()) })
  document.getElementById('count')!.textContent = text
}

// --- Files ---------------------------------------------------------------

/** File operations run one after the other, never on top of each other. */
let busy = false
function exclusive(task: () => Promise<unknown>, focus = true) {
  return async () => {
    if (busy) return
    busy = true
    try {
      if (autosaving) await autosaving
      await task()
    } catch (error) {
      await tell(t('app.error'), errorText(error))
    } finally {
      busy = false
      if (focus && !document.querySelector('dialog[open]')) view.focus()
      if (filesWaiting) void openWaiting()
    }
  }
}

/** Another tab may be shown by the time the file is written. */
async function save(as = false, tab = active): Promise<boolean> {
  if (!platform.isDesktop || tab.settings) return false
  const { file } = tab
  let { path, fingerprint } = file
  if (as || !path) {
    const firstLine = stateOf(tab).doc.line(1).text.replace(/[#*`$<>:"/\\|?]/g, '').trim().slice(0, 60)
    path = await platform.pickSave(file.path ?? `${firstLine || t('app.untitled')}.md`)
    if (!path) return false
    fingerprint = null
  }
  const state = stateOf(tab)
  const text = serialize(state)
  let result: string
  try {
    result = await platform.writeDocument(path, text, file.encoding, fingerprint)
  } catch (e) {
    const error = e as platform.SaveError
    if (error.kind !== 'conflict') {
      await tell(t('dialog.saveFailed'), errorText(e))
      return false
    }
    const answer = await ask(t('dialog.changedOnDisk'), t('dialog.overwriteText', { name: nameOf(tab) }), [
      { value: 'overwrite', label: t('dialog.overwrite') },
      { value: 'as', label: t('dialog.saveAs'), primary: true },
      { value: '', label: t('cancel') },
    ])
    if (answer === 'as') {
      show(tab)
      return save(true)
    }
    if (answer !== 'overwrite') return false
    try {
      result = await platform.writeDocument(path, text, file.encoding, null)
    } catch (again) {
      await tell(t('dialog.saveFailed'), errorText(again))
      return false
    }
  }
  const moved = path !== file.path
  tab.file = { ...file, path, fingerprint: result }
  tab.savedDoc = state.doc
  tab.dirty = !stateOf(tab).doc.eq(state.doc)
  tab.stuck = tab.gone = false
  if (moved) {
    addRecent(path)
    storeWidth(path, tab.width)
    // Saved over a file that is open in another tab: this one replaces it.
    for (const other of tabs.filter((other) => other !== tab && samePath(other.file.path, path))) {
      if (!other.dirty) tabs.splice(tabs.indexOf(other), 1)
    }
    show(tab)
    setContext(view, editorContext(tab.file))
  }
  updateStatus()
  drawTabs()
  flash(t('message.saved'))
  return true
}

/** False when the user wants to keep the tab. */
async function mayClose(tab: Tab): Promise<boolean> {
  if (!tab.dirty) return true
  if (settings.autosave && tab.file.path && !tab.stuck) return save(false, tab)
  show(tab)
  const answer = await ask(t('dialog.saveChanges'), t('dialog.unsavedText', { name: nameOf(tab) }), [
    { value: 'save', label: t('dialog.save'), primary: true },
    { value: 'discard', label: t('dialog.discard') },
    { value: '', label: t('cancel') },
  ])
  if (answer === 'save') return save()
  return answer === 'discard'
}

let autosaving: Promise<void> | null = null
let autosaveTimer = 0
function autosaveSoon(delay = 1000) {
  clearTimeout(autosaveTimer)
  if (settings.autosave && platform.isDesktop) autosaveTimer = window.setTimeout(autosave, delay)
}

/** Never asks anything and never takes the focus. */
function autosave() {
  if (!settings.autosave) return
  if (busy || autosaving) return autosaveSoon()
  autosaving = saveDue().finally(() => (autosaving = null))
}

async function saveDue() {
  const due = tabs.filter((tab) => tab.dirty && tab.file.path && !tab.stuck)
  if (!due.length) return
  for (const tab of due) {
    const state = stateOf(tab)
    const { file } = tab
    try {
      const fingerprint = await platform.writeDocument(file.path!, serialize(state), file.encoding, file.fingerprint)
      tab.file = { ...file, fingerprint }
      tab.savedDoc = state.doc
      tab.dirty = !stateOf(tab).doc.eq(state.doc)
    } catch {
      tab.stuck = true
      flash(t('message.autosaveFailed'), 8000)
    }
  }
  updateStatus()
  drawTabs()
}

async function openPath(path: string, place: Place | null = null) {
  const open = tabs.find((tab) => samePath(tab.file.path, path))
  if (open) {
    addRecent(path)
    show(open)
    return refreshFromDisk()
  }
  let opened: platform.OpenedFile
  try {
    opened = await platform.readDocument(path)
  } catch (error) {
    forgetRecent(path)
    await tell(t('dialog.cannotOpenFile'), `${path}\n${errorText(error)}`)
    return
  }
  const { text, ...file } = opened
  addTab(text, file, place)
  addRecent(file.path)
}

/** Files opened in the file manager while this window is already there. */
let filesWaiting = false
const openWaiting = () => {
  filesWaiting = true
  return exclusive(async () => {
    filesWaiting = false
    for (const path of await platform.takeFiles()) await openPath(path)
  })()
}

const newFile = exclusive(async () => addTab('', untitled()))
const openFile = exclusive(async () => {
  if (!platform.isDesktop) return
  const path = await platform.pickOpen()
  if (path) await openPath(path)
})
const saveFile = exclusive(() => save())
const saveFileAs = exclusive(() => save(true))
const saveAll = exclusive(async () => {
  for (const tab of tabs.filter((tab) => tab.dirty)) {
    if (!tab.file.path) show(tab)
    if (!(await save(false, tab))) return
  }
})
const openRecent = (path: string) => void exclusive(() => openPath(path))()
const closeTab = (tab: Tab) =>
  void exclusive(async () => {
    if (await mayClose(tab)) removeTab(tab)
  })()

/** All or none: cancelling one question keeps every tab. Afterwards `kept` is shown if the active one is gone. */
const closeTabs = (targets: Tab[], kept: Tab) =>
  void exclusive(async () => {
    const before = active
    for (const tab of targets) if (!(await mayClose(tab))) return
    show(targets.includes(before) ? kept : before)
    for (const tab of targets) if (tabs.includes(tab)) removeTab(tab)
  })()

/** With changes that were not saved, if there were any. */
const reopenTab = exclusive(async () => {
  const tab = closed.pop()
  if (!tab) return flash(t('message.nothingClosed'))
  const open = tab.file.path && tabs.find((other) => samePath(other.file.path, tab.file.path!))
  if (open) return show(open)
  tabs.splice(tabs.indexOf(active) + 1, 0, tab)
  if (isBlank(active)) tabs.splice(tabs.indexOf(active), 1)
  show(tab)
  await refreshFromDisk()
})

function switchTo(tab: Tab) {
  show(tab)
  void checkDisk()
}
const stepTab = (by: number) => () => switchTo(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length]!)

async function refreshFromDisk() {
  const tab = active
  const { path, fingerprint } = tab.file
  if (!path || !fingerprint) return
  const now = await platform.diskFingerprint(path)
  // Meanwhile another tab may have been chosen, or this one saved.
  if (now === null || tab !== active || tab.file.fingerprint !== fingerprint || now === fingerprint) return
  if (tab.dirty) {
    const answer = await ask(t('dialog.changedOnDisk'), t('dialog.bothChanged', { name: nameOf(tab) }), [
      { value: 'keep', label: t('dialog.keepMine'), primary: true },
      { value: 'reload', label: t('dialog.reload') },
    ])
    if (answer !== 'reload') {
      // Already decided, so saving does not ask again.
      tab.file = { ...tab.file, fingerprint: now }
      tab.stuck = false
      backUpSoon()
      return
    }
  }
  await reload(tab, path)
}
const checkDisk = exclusive(refreshFromDisk)

/** Takes over what is on disk, as an edit that can be undone. */
async function reload(tab: Tab, path: string) {
  const before = stateOf(tab).doc
  const { text, ...file } = await platform.readDocument(path)
  // Typed in the meantime: leave it, saving will ask.
  if (tab !== active || !view.state.doc.eq(before)) return
  const change = replaceText(view.state, text)
  // First, so that the new text does not count as unsaved.
  tab.file = file
  tab.savedDoc = change.newDoc
  tab.stuck = false
  // At the very top, what was added above should be seen.
  const place = view.scrollDOM.scrollTop > 0 ? view.scrollSnapshot().map(change.changes) : undefined
  view.dispatch(change)
  if (place) view.dispatch({ effects: place })
  updateDirty(tab)
  setGone(tab, false)
  updateStatus()
  flash(t('message.reloaded'))
}

function setGone(tab: Tab, gone: boolean) {
  if (gone === tab.gone) return
  tab.gone = gone
  // Saving automatically would bring back what was deleted on purpose.
  tab.stuck = gone
  if (gone) flash(t('message.gone'), 8000)
  else autosaveSoon()
  drawTabs()
}

let watching = false
/** What the last look at the disk found. */
let seen = ''
/**
 * Follows changes of the file that is shown, also while another window is in
 * front. Never asks anything: that waits until the user comes back or saves.
 */
async function watchDisk() {
  const tab = active
  const { file } = tab
  const { path } = file
  const interrupted = () => busy || autosaving || view.composing || tab !== active || tab.file !== file
  if (watching || !path || !file.fingerprint || document.hidden || interrupted()) return
  watching = true
  try {
    const stamp = await platform.diskStamp(path)
    // Other programs may still be writing, or replace the file by deleting it first.
    const settled = seen === `${stamp} ${path}`
    seen = `${stamp} ${path}`
    if (!settled || stamp === null || stamp === tab.stamp || interrupted()) return
    if (!stamp) {
      tab.stamp = stamp
      return setGone(tab, true)
    }
    if (tab.dirty && stamp === tab.noticed) return
    const now = await platform.diskFingerprint(path)
    if (now === null || interrupted()) return
    setGone(tab, false)
    if (now !== file.fingerprint) {
      if (tab.dirty) {
        tab.noticed = stamp
        if (document.hasFocus()) flash(t('message.changedOnDisk'), 8000)
        return
      }
      await exclusive(() => reload(tab, path), false)()
    }
    tab.stamp = stamp
  } catch (error) {
    console.error(error)
  } finally {
    watching = false
  }
}

/** Backups that can be read. Broken ones are left alone. */
async function storedBackups(): Promise<Map<string, Backup>> {
  const found = new Map<string, Backup>()
  for (const [id, content] of await platform.readBackups().catch(() => [])) {
    try {
      const { path, encoding, fingerprint, text } = JSON.parse(content) as Backup
      if (typeof text === 'string' && typeof encoding === 'string') found.set(id, { path: path ?? null, encoding, fingerprint: fingerprint ?? null, text })
    } catch {
      // Not written by this version.
    }
  }
  return found
}

/** The documents to bring back. None of the backups may be missing, whatever the session says. */
function entriesToRestore(stored: Map<string, Backup>, all: boolean): Entry[] {
  const session: Entry[] = lastSession.tabs ?? lastSession.paths?.map((path) => ({ path, head: 0, top: 0 })) ?? []
  const left = new Set(stored.keys())
  const entries = session.map(({ path, head, top, backup }): Entry => ({ path, head, top, backup: backup && left.delete(backup) ? backup : undefined }))
  for (const id of left) {
    const { path } = stored.get(id)!
    const entry = path && entries.find((entry) => !entry.backup && samePath(entry.path, path))
    if (entry) entry.backup = id
    else entries.push({ path, head: 0, top: 0, backup: id })
  }
  return entries.filter((entry) => entry.backup || (all && entry.path))
}

/** A document as it was left, `opened` being what is on disk now. */
function tabFor(entry: Entry, backup: Backup | undefined, opened: platform.OpenedFile | null): Tab | null {
  let tab: Tab
  if (backup) {
    const { text, ...file } = backup
    tab = createTab(text, file)
    tab.backup = entry.backup!
    tab.savedDoc = opened ? Text.of(opened.text.split(/\r\n?|\n/)) : Text.empty
    tab.dirty = !opened || !tab.state.doc.eq(tab.savedDoc)
    // Saved after all. Otherwise the old fingerprint tells whether the file was changed since.
    if (!tab.dirty) tab.file = { path: file.path, encoding: opened!.encoding, fingerprint: opened!.fingerprint }
    tab.gone = tab.stuck = !opened && !!file.path
    backups.set(tab.backup, { doc: tab.state.doc, file: tab.file })
  } else if (opened) {
    const { text, ...file } = opened
    tab = createTab(text, file)
  } else return null
  tab.place = entry
  return tab
}

/** Brings back the documents of the last session. Files from outside are shown on top of them. */
async function restore(files: string[], reopen: boolean) {
  const stored = await storedBackups()
  const entries = entriesToRestore(stored, settings.restore || reopen)
  pending = [...entries]
  const reads = entries.map(({ path }) => (path ? platform.readDocument(path).catch(() => null) : Promise.resolve(null)))
  const made = new Map<Entry, Tab | null>()
  const make = async (entry: Entry) => {
    const opened = await reads[entries.indexOf(entry)]!
    const tab = tabFor(entry, stored.get(entry.backup ?? ''), opened)
    made.set(entry, tab)
    pending = pending.filter((other) => other !== entry)
    return tab
  }
  const entryOf = (path: string | null) => (path ? entries.find((entry) => samePath(entry.path, path)) : undefined)
  if (files.length) {
    await exclusive(async () => {
      for (const path of files) {
        const entry = entryOf(path)
        const tab = entry && !made.has(entry) ? await make(entry) : null
        if (tab) {
          insertTab(tab)
          addRecent(path)
        } else await openPath(path)
      }
    })()
  } else {
    // The one that was shown comes first, the others follow without being waited for.
    const shown = entries.find((entry) => entry.backup && entry.backup === lastSession.activeBackup) ?? entryOf(lastSession.active)
    const tab = shown && (await make(shown))
    if (tab) insertTab(tab)
  }
  let previous: Tab | undefined
  let missing = 0
  for (const entry of entries) {
    let tab = made.get(entry)
    if (tab === undefined) {
      await reads[entries.indexOf(entry)]
      const open = !entry.backup && tabs.find((tab) => samePath(tab.file.path, entry.path!))
      if (open) pending = pending.filter((other) => other !== entry)
      tab = open || (await make(entry))
      if (tab && !open) tabs.splice(previous ? tabs.indexOf(previous) + 1 : 0, 0, tab)
    }
    if (!tab) missing++
    // May have been closed again by now.
    else if (tabs.includes(tab)) previous = tab
  }
  if (previous && isBlank(active)) {
    const blank = active
    show(previous)
    tabs.splice(tabs.indexOf(blank), 1)
  }
  updateStatus()
  drawTabs()
  if (missing) flash(t('message.missing', { count: missing }), 8000)
  autosaveSoon()
  // Asks if the file was changed while the unsaved changes were waiting.
  if (active.dirty) void checkDisk()
}

// --- Commands ------------------------------------------------------------

function toggleMode() {
  if (active.settings) return
  live = active.live = !live
  setLivePreview(view, live)
  updateStatus()
  view.focus()
}

const edit = (command: StateCommand) => () => {
  command(view)
  view.focus()
}

const find = () => {
  if (!active.settings) openSearchPanel(view)
}
const reveal = (tab: Tab) => platform.reveal(tab.file.path!).catch((error) => tell(t('app.error'), errorText(error)))
const copyPath = () =>
  navigator.clipboard.writeText(active.file.path!).then(
    () => flash(t('message.pathCopied')),
    (error) => tell(t('app.error'), errorText(error)),
  )

const fileMenu = setupFileMenu(
  () => {
    const noPath = !active.file.path || !platform.isDesktop
    return [
      [
        { label: t('file.new'), keys: 'Ctrl+N', run: newFile },
        { label: t('file.open'), keys: 'Ctrl+O', run: openFile },
      ],
      [
        { label: t('file.save'), keys: 'Ctrl+S', disabled: active.settings, run: saveFile },
        { label: t('file.saveAs'), keys: 'Ctrl+Shift+S', disabled: active.settings, run: saveFileAs },
        { label: t('file.saveAll'), keys: 'Ctrl+Alt+S', disabled: !tabs.some((tab) => tab.dirty), run: saveAll },
      ],
      [
        { label: t('file.reveal'), disabled: noPath, run: () => reveal(active) },
        { label: t('file.copyPath'), disabled: noPath, run: copyPath },
      ],
      [
        { label: t('file.close'), keys: 'Ctrl+W', run: () => closeTab(active) },
        { label: t('file.reopen'), keys: 'Ctrl+Shift+T', disabled: !closed.length, run: reopenTab },
      ],
      [
        { label: t('file.find'), keys: 'Ctrl+F', disabled: active.settings, run: find },
        { label: t('settings'), keys: 'Ctrl+,', run: openSettings },
      ],
      [{ label: t('file.exit'), keys: 'Alt+F4', disabled: !platform.isDesktop, run: platform.requestClose }],
    ]
  },
  openRecent,
  () => view.focus(),
)

const editItem = (key: Key, keys: string | undefined, command: StateCommand) => ({ label: t(key), keys, run: edit(command) })
setupPopup(
  document.getElementById('menu-button')!,
  document.getElementById('menu')!,
  (menu, close) => {
    const columns = [
      [
        [editItem('edit.undo', 'Ctrl+Z', undo), editItem('edit.redo', 'Ctrl+Y', redo)],
        [
          editItem('edit.bold', 'Ctrl+B', toggleInline('StrongEmphasis')),
          editItem('edit.italic', 'Ctrl+I', toggleInline('Emphasis')),
          editItem('edit.link', 'Ctrl+K', insertLink),
          editItem('edit.heading', 'Ctrl+2', setHeading(2)),
          editItem('edit.text', 'Ctrl+0', setHeading(0)),
        ],
      ],
      [
        [
          editItem('edit.bullets', 'Ctrl+Shift+]', toggleLines('bullet')),
          editItem('edit.numbers', 'Ctrl+Shift+[', toggleLines('number')),
          editItem('edit.tasks', 'Ctrl+Shift+X', toggleLines('task')),
          editItem('edit.quote', 'Ctrl+Shift+Q', toggleLines('quote')),
        ],
        [
          editItem('edit.table', 'Ctrl+T', insertTable),
          editItem('edit.code', 'Ctrl+Shift+K', insertCodeBlock),
          editItem('edit.math', 'Ctrl+Shift+M', insertMath),
          editItem('edit.diagram', undefined, insertDiagram),
        ],
      ],
    ]
    menu.append(...columns.map((groups) => menuGroups(groups, close)))
  },
  () => view.focus(),
)
for (const [id, path] of Object.entries({
  'file-button': 'M0 1h10M0 5h10M0 9h10',
  'new-tab': 'M5 0v10M0 5h10',
  'all-tabs-button': 'M1 3l4 4 4-4',
  'outline-close': 'M1 1l8 8M9 1L1 9',
  minimize: 'M0 5h10',
  maximize: 'M.5.5h9v9h-9z',
  close: 'M0 0l10 10M10 0L0 10',
})) {
  document.getElementById(id)!.append(icon(path))
}
document.getElementById('new-tab')!.addEventListener('click', newFile)
document.getElementById('mode')!.addEventListener('click', toggleMode)

const shortcuts: Record<string, () => void> = {
  'ctrl+n': newFile,
  'ctrl+o': openFile,
  'ctrl+s': saveFile,
  'ctrl+shift+s': saveFileAs,
  'ctrl+alt+s': saveAll,
  'ctrl+,': openSettings,
  'ctrl+/': toggleMode,
  'ctrl+w': () => closeTab(active),
  'ctrl+shift+t': reopenTab,
  'ctrl+tab': stepTab(1),
  'ctrl+shift+tab': stepTab(-1),
  'ctrl+shift+1': () => active.settings || outline.toggle(),
}
// Browser shortcuts that would throw the document away or make no sense here.
const blocked = new Set(['f5', 'ctrl+f5', 'ctrl+r', 'ctrl+shift+r', 'ctrl+p', 'ctrl+j', 'ctrl+u', 'ctrl+g', 'f3', 'f7'])

window.addEventListener(
  'keydown',
  (event) => {
    if (document.querySelector('dialog[open]')) return
    const ctrl = event.ctrlKey || event.metaKey
    const key = `${ctrl ? 'ctrl+' : ''}${event.altKey ? 'alt+' : ''}${event.shiftKey ? 'shift+' : ''}${event.code === 'Digit1' ? '1' : event.key.toLowerCase()}`
    const run = shortcuts[key]
    if (run) {
      event.preventDefault()
      event.stopPropagation()
      run()
    } else if (blocked.has(key)) {
      event.preventDefault()
    } else if (key === 'ctrl+f' && !view.dom.contains(document.activeElement)) {
      event.preventDefault()
      if (!active.settings) runScopeHandlers(view, event, 'editor')
    }
  },
  true,
)

/** Alt pressed and released on its own opens the menu. */
let onlyAlt = false
window.addEventListener('keydown', (event) => (onlyAlt = event.key === 'Alt' && !event.ctrlKey && !event.shiftKey), true)
window.addEventListener('keyup', (event) => {
  if (event.key !== 'Alt') return
  event.preventDefault()
  if (onlyAlt && !document.querySelector('dialog[open]')) fileMenu.toggle()
  onlyAlt = false
})
for (const type of ['mousedown', 'wheel', 'blur'] as const) {
  window.addEventListener(type, () => (onlyAlt = false), { capture: true, passive: true })
}

// The browser menu is only useful where text can be edited; elsewhere it offers "Reload".
window.addEventListener('contextmenu', (event) => {
  const target = event.target as HTMLElement
  // The closest one counts: table cells are editable inside a table that is not.
  const closest = target.closest('.cm-content, input[type=text], .cm-textfield, [contenteditable=false]')
  if (!closest || closest.matches('[contenteditable=false]')) event.preventDefault()
})

function applyAppearance() {
  const root = document.documentElement
  if (settings.theme === 'system') delete root.dataset.theme
  else root.dataset.theme = settings.theme
  root.style.setProperty('--size', `${settings.size}px`)
  root.style.setProperty('--leading', String(settings.leading))
  root.style.setProperty('--body', `var(--${settings.font})`)
}

onSettings((changed) => {
  applyAppearance()
  if (changed('theme')) platform.setTheme(settings.theme === 'system' ? null : settings.theme)
  if (changed('language') || changed('spell')) {
    preferences++
    updatePreferences(view)
    active.preferences = preferences
  }
  if (changed('language')) {
    translatePage()
    updateStatus()
    updateCount()
    drawTabs()
    outline.redraw()
  }
  if (changed('eol')) for (const tab of tabs) if (isBlank(tab) && tab !== active) setText(tab, '', tab.file)
  autosaveSoon()
  width.apply()
})

applyAppearance()
translatePage()
setupSettingsPage()
if (settings.theme !== 'system') platform.setTheme(settings.theme)

const first = createTab('', untitled())
tabs.push(first)
display(first)

if (platform.isDesktop) {
  document.getElementById('window-buttons')!.hidden = false
  platform.setupWindowButtons((button, maximized, label) => {
    button.replaceChildren(icon(maximized ? 'M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z' : 'M.5.5h9v9h-9z'))
    button.dataset.tLabel = label
    button.setAttribute('aria-label', t(label))
  })
  platform.onCloseRequested(
    exclusive(quit),
  )
  platform.onFilesDropped((paths) =>
    void exclusive(async () => {
      for (const path of paths) await openPath(path)
    })(),
  )
  window.addEventListener('focus', () => void checkDisk())
  platform.onDiskTick(() => void watchDisk())
  window.addEventListener('blur', () => {
    saveSession(true)
    autosaveSoon(0)
    backUp().catch((error) => console.error(error))
  })
  platform.onFilesWaiting(() => void openWaiting())
  void (async () => restore(await platform.takeFiles(), await platform.reopenRequested()))()
} else {
  window.addEventListener('beforeunload', (event) => {
    if (tabs.some((tab) => tab.dirty)) event.preventDefault()
  })
}

if (import.meta.env.DEV) {
  const cell = () => {
    const dom = document.querySelector<HTMLElement>('.cm-md-cell-active .cm-editor')
    return dom && EditorView.findFromDOM(dom)
  }
  const load = (text: string, path: string | null = null) => {
    setText(active, text, { ...untitled(), path })
    display(active)
  }
  const add = (text: string, path: string | null = null) => addTab(text, { ...untitled(), path })
  Object.assign(window, { aeomark: { view, cell, load, add, serialize: () => serialize(view.state) } })
}
