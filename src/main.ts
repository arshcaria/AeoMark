import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import type { EditorState, StateCommand, StateEffect, Text } from '@codemirror/state'
import { EditorView, runScopeHandlers, type ViewUpdate } from '@codemirror/view'
import { createState, setContext, setLivePreview } from './editor'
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
import { setupOutline } from './outline'
import * as platform from './platform'
import { setupTabs } from './tabs'
import { ask, countWords, flash, icon, setupMenu, tell } from './ui'

interface OpenFile {
  path: string | null
  encoding: string
  fingerprint: string | null
}

const untitled = (): OpenFile => ({ path: null, encoding: 'UTF-8', fingerprint: null })

interface Tab {
  readonly id: number
  file: OpenFile
  /** Out of date for the tab that is shown, see `stateOf`. */
  state: EditorState
  savedDoc: Text
  dirty: boolean
  live: boolean
  scroll: StateEffect<unknown> | null
}

let live = true
let serial = 0
let tabs: Tab[] = []
let active: Tab
/** Tabs that were closed, most recent last. */
const closed: Tab[] = []
const CLOSED_LIMIT = 20

const view = new EditorView({ parent: document.getElementById('editor')! })
const outline = setupOutline(view)

// --- Tabs ----------------------------------------------------------------

const stateOf = (tab: Tab) => (tab === active ? view.state : tab.state)
const nameOf = (tab: Tab) => tab.file.path?.split(/[\\/]/).pop() ?? '未命名'
const samePath = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()

function editorContext({ path }: OpenFile): EditorContext {
  return {
    resolveImage: (src) => platform.imageUrl(src, path),
    openLink(url) {
      if (!platform.isDesktop) return
      platform.openExternal(url).catch((error) => tell('无法打开链接', String(error)))
    },
  }
}

function setText(tab: Tab, text: string, file: OpenFile) {
  tab.file = file
  tab.live = live
  tab.scroll = null
  tab.state = createState(text, {
    context: editorContext(file),
    live,
    extra: EditorView.updateListener.of((update) => {
      if (update.docChanged) documentChanged(update)
    }),
  })
  tab.savedDoc = tab.state.doc
  tab.dirty = false
}

function createTab(text: string, file: OpenFile): Tab {
  const tab = { id: ++serial } as Tab
  setText(tab, text, file)
  return tab
}

/** Shows the state that is stored in the tab. */
function display(tab: Tab) {
  active = tab
  view.setState(tab.state)
  if (tab.live !== live) setLivePreview(view, live)
  tab.live = live
  view.scrollDOM.scrollTop = 0
  if (tab.scroll) view.dispatch({ effects: tab.scroll })
  outline.reset()
  updateStatus()
  updateCount()
  drawTabs()
  view.focus()
}

function show(tab: Tab) {
  if (tab === active) return view.focus()
  active.state = view.state
  active.scroll = view.scrollSnapshot()
  display(tab)
}

const isBlank = (tab: Tab) => !tab.file.path && !tab.dirty && stateOf(tab).doc.length === 0

/** Opens a document. An untouched empty tab makes room for it. */
function addTab(text: string, file: OpenFile) {
  const tab = createTab(text, file)
  const at = tabs.indexOf(active)
  if (file.path && isBlank(active)) tabs[at] = tab
  else tabs.splice(at + 1, 0, tab)
  active.state = view.state
  active.scroll = view.scrollSnapshot()
  display(tab)
}

function removeTab(tab: Tab) {
  const at = tabs.indexOf(tab)
  tab.state = stateOf(tab)
  if (tab === active) tab.scroll = view.scrollSnapshot()
  tabs.splice(at, 1)
  if (!isBlank(tab)) closed.push(tab)
  if (closed.length > CLOSED_LIMIT) closed.shift()
  if (!tabs.length) tabs.push(createTab('', untitled()))
  if (tab === active) display(tabs[Math.min(at, tabs.length - 1)]!)
  else drawTabs()
}

const drawStrip = setupTabs({
  select: (id) => switchTo(tabs.find((tab) => tab.id === id)!),
  close: (id) => closeTab(tabs.find((tab) => tab.id === id)!),
  move(id, to) {
    const [tab] = tabs.splice(tabs.findIndex((other) => other.id === id), 1)
    tabs.splice(to, 0, tab!)
    drawTabs()
  },
}).draw

const SESSION = 'session'
const lastSession = localStorage.getItem(SESSION)

function drawTabs() {
  drawStrip(tabs.map((tab) => ({ id: tab.id, name: nameOf(tab), path: tab.file.path, dirty: tab.dirty })), active.id)
  const paths = tabs.flatMap((tab) => tab.file.path ?? [])
  localStorage.setItem(SESSION, JSON.stringify({ paths, active: active.file.path }))
}

let countTimer = 0
function documentChanged(update: ViewUpdate) {
  outline.changed(update)
  updateDirty(active)
  clearTimeout(countTimer)
  countTimer = window.setTimeout(updateCount, 300)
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
  document.getElementById('mode')!.textContent = live ? '即时渲染' : '源码模式'
}

function updateCount() {
  document.getElementById('count')!.textContent = `${countWords(view.state.doc.toString()).toLocaleString()} 字`
}

// --- Files ---------------------------------------------------------------

/** File operations run one after the other, never on top of each other. */
let busy = false
function exclusive(task: () => Promise<unknown>) {
  return async () => {
    if (busy) return
    busy = true
    try {
      await task()
    } catch (error) {
      await tell('出错了', String(error))
    } finally {
      busy = false
      if (!document.querySelector('dialog[open]')) view.focus()
      if (filesWaiting) void openWaiting()
    }
  }
}

async function save(as = false): Promise<boolean> {
  if (!platform.isDesktop) return false
  // Another tab may be shown by the time the file is written.
  const tab = active
  const { file } = tab
  let { path, fingerprint } = file
  if (as || !path) {
    const firstLine = view.state.doc.line(1).text.replace(/[#*`$<>:"/\\|?]/g, '').trim().slice(0, 60)
    path = await platform.pickSave(file.path ?? `${firstLine || '未命名'}.md`)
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
      await tell('保存失败', error.message ?? String(e))
      return false
    }
    const answer = await ask('文件已被其他程序修改', `“${nameOf(tab)}”在磁盘上的内容和打开时不同。要用当前内容覆盖它吗？`, [
      { value: 'overwrite', label: '覆盖' },
      { value: 'as', label: '另存为', primary: true },
      { value: '', label: '取消' },
    ])
    if (answer === 'as') {
      show(tab)
      return save(true)
    }
    if (answer !== 'overwrite') return false
    try {
      result = await platform.writeDocument(path, text, file.encoding, null)
    } catch (again) {
      await tell('保存失败', (again as { message?: string }).message ?? String(again))
      return false
    }
  }
  const moved = path !== file.path
  tab.file = { ...file, path, fingerprint: result }
  tab.savedDoc = state.doc
  tab.dirty = !stateOf(tab).doc.eq(state.doc)
  if (moved) {
    // Saved over a file that is open in another tab: this one replaces it.
    for (const other of tabs.filter((other) => other !== tab && samePath(other.file.path, path))) {
      if (!other.dirty) tabs.splice(tabs.indexOf(other), 1)
    }
    show(tab)
    setContext(view, editorContext(tab.file))
  }
  updateStatus()
  drawTabs()
  flash('已保存')
  return true
}

/** False when the user wants to keep the tab. */
async function mayClose(tab: Tab): Promise<boolean> {
  if (!tab.dirty) return true
  show(tab)
  const answer = await ask('保存更改吗？', `“${nameOf(tab)}”有未保存的更改。`, [
    { value: 'save', label: '保存', primary: true },
    { value: 'discard', label: '不保存' },
    { value: '', label: '取消' },
  ])
  if (answer === 'save') return save()
  return answer === 'discard'
}

async function openPath(path: string) {
  const open = tabs.find((tab) => samePath(tab.file.path, path))
  if (open) {
    show(open)
    return refreshFromDisk()
  }
  let opened: platform.OpenedFile
  try {
    opened = await platform.readDocument(path)
  } catch (error) {
    await tell('无法打开文件', `${path}\n${error}`)
    return
  }
  const { text, ...file } = opened
  addTab(text, file)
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
const closeTab = (tab: Tab) =>
  void exclusive(async () => {
    if (await mayClose(tab)) removeTab(tab)
  })()

/** With changes that were not saved, if there were any. */
const reopenTab = exclusive(async () => {
  const tab = closed.pop()
  if (!tab) return flash('没有刚关闭的标签')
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
    const answer = await ask('文件已被其他程序修改', `“${nameOf(tab)}”在磁盘上有新内容，你这里也有未保存的更改。`, [
      { value: 'keep', label: '保留我的更改', primary: true },
      { value: 'reload', label: '载入磁盘上的内容' },
    ])
    if (answer !== 'reload') {
      // Already decided, so saving does not ask again.
      tab.file = { ...tab.file, fingerprint: now }
      return
    }
  }
  const before = stateOf(tab).doc
  const { text, ...file } = await platform.readDocument(path)
  // Typed in the meantime: leave it, saving will ask.
  if (tab !== active || !view.state.doc.eq(before)) return
  const { head } = view.state.selection.main
  const { scrollTop } = view.scrollDOM
  setText(tab, text, file)
  display(tab)
  view.dispatch({ selection: { anchor: Math.min(head, view.state.doc.length) } })
  view.scrollDOM.scrollTop = scrollTop
  flash('已载入磁盘上的新内容')
}
const checkDisk = exclusive(refreshFromDisk)

// --- Commands ------------------------------------------------------------

function toggleMode() {
  live = active.live = !live
  setLivePreview(view, live)
  updateStatus()
  view.focus()
}

const edit = (command: StateCommand) => () => {
  command(view)
  view.focus()
}

setupMenu(
  [
    [
      [
        { label: '新建', keys: 'Ctrl+N', run: newFile },
        { label: '打开…', keys: 'Ctrl+O', run: openFile },
        { label: '保存', keys: 'Ctrl+S', run: saveFile },
        { label: '另存为…', keys: 'Ctrl+Shift+S', run: saveFileAs },
        { label: '关闭标签', keys: 'Ctrl+W', run: () => closeTab(active) },
        { label: '恢复关闭的标签', keys: 'Ctrl+Shift+T', run: reopenTab },
      ],
      [
        { label: '撤销', keys: 'Ctrl+Z', run: edit(undo) },
        { label: '重做', keys: 'Ctrl+Y', run: edit(redo) },
        { label: '查找和替换', keys: 'Ctrl+F', run: () => openSearchPanel(view) },
      ],
      [
        { label: '大纲', keys: 'Ctrl+Shift+1', run: outline.toggle },
        { label: '源码模式', keys: 'Ctrl+/', run: toggleMode },
      ],
    ],
    [
      [
        { label: '粗体', keys: 'Ctrl+B', run: edit(toggleInline('StrongEmphasis')) },
        { label: '斜体', keys: 'Ctrl+I', run: edit(toggleInline('Emphasis')) },
        { label: '链接', keys: 'Ctrl+K', run: edit(insertLink) },
        { label: '二级标题', keys: 'Ctrl+2', run: edit(setHeading(2)) },
        { label: '正文', keys: 'Ctrl+0', run: edit(setHeading(0)) },
      ],
      [
        { label: '无序列表', keys: 'Ctrl+Shift+]', run: edit(toggleLines('bullet')) },
        { label: '有序列表', keys: 'Ctrl+Shift+[', run: edit(toggleLines('number')) },
        { label: '任务列表', keys: 'Ctrl+Shift+X', run: edit(toggleLines('task')) },
        { label: '引用', keys: 'Ctrl+Shift+Q', run: edit(toggleLines('quote')) },
      ],
      [
        { label: '表格', keys: 'Ctrl+T', run: edit(insertTable) },
        { label: '代码块', keys: 'Ctrl+Shift+K', run: edit(insertCodeBlock) },
        { label: '公式', keys: 'Ctrl+Shift+M', run: edit(insertMath) },
        { label: 'Mermaid 图表', run: edit(insertDiagram) },
      ],
    ],
  ],
  () => view.focus(),
)
for (const [id, path] of Object.entries({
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
  'ctrl+/': toggleMode,
  'ctrl+w': () => closeTab(active),
  'ctrl+shift+t': reopenTab,
  'ctrl+tab': stepTab(1),
  'ctrl+shift+tab': stepTab(-1),
  'ctrl+shift+1': outline.toggle,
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
      runScopeHandlers(view, event, 'editor')
    }
  },
  true,
)

// The browser menu is only useful where text can be edited; elsewhere it offers "Reload".
window.addEventListener('contextmenu', (event) => {
  const target = event.target as HTMLElement
  // The closest one counts: table cells are editable inside a table that is not.
  const closest = target.closest('.cm-content, input[type=text], .cm-textfield, [contenteditable=false]')
  if (!closest || closest.matches('[contenteditable=false]')) event.preventDefault()
})

const first = createTab('', untitled())
tabs.push(first)
display(first)

if (platform.isDesktop) {
  document.getElementById('window-buttons')!.hidden = false
  platform.setupWindowButtons((button, maximized) => {
    button.replaceChildren(icon(maximized ? 'M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z' : 'M.5.5h9v9h-9z'))
    button.setAttribute('aria-label', maximized ? '还原' : '最大化')
  })
  platform.onCloseRequested(
    exclusive(async () => {
      for (const tab of [...tabs]) if (!(await mayClose(tab))) return
      await platform.closeWindow()
    }),
  )
  platform.onFilesDropped((paths) =>
    void exclusive(async () => {
      for (const path of paths) await openPath(path)
    })(),
  )
  window.addEventListener('focus', () => void checkDisk())
  platform.onFilesWaiting(() => void openWaiting())
  void exclusive(async () => {
    if (lastSession && (await platform.reopenRequested())) {
      const { paths, active: last } = JSON.parse(lastSession) as { paths: string[]; active: string | null }
      for (const path of last ? [...paths, last] : paths) await openPath(path)
    }
    for (const path of await platform.takeFiles()) await openPath(path)
  })()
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
