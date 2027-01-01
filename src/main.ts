import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { type StateCommand, type Text } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { createState, setContext, setLivePreview } from './editor'
import { insertCodeBlock, insertLink, insertTable, setHeading, toggleInline, toggleLines } from './editor/commands'
import type { EditorContext } from './editor/context'
import { mainLineEnding, serialize } from './editor/lineEndings'
import * as platform from './platform'
import { ask, countWords, flash, setupMenu, tell } from './ui'

interface OpenFile {
  path: string | null
  encoding: string
  fingerprint: string | null
}

const untitled = (): OpenFile => ({ path: null, encoding: 'UTF-8', fingerprint: null })

let file = untitled()
let savedDoc: Text
let live = true

const view = new EditorView({ parent: document.getElementById('editor')! })

function editorContext(): EditorContext {
  const { path } = file
  return {
    resolveImage: (src) => platform.imageUrl(src, path),
    openLink(url) {
      if (!platform.isDesktop) return
      platform.openExternal(url).catch((error) => tell('无法打开链接', String(error)))
    },
  }
}

function load(text: string, next: OpenFile) {
  file = next
  view.setState(
    createState(text, {
      context: editorContext(),
      live,
      extra: EditorView.updateListener.of((update) => {
        if (update.docChanged) documentChanged()
      }),
    }),
  )
  savedDoc = view.state.doc
  updateStatus()
  updateCount()
  view.focus()
}

const isDirty = () => !view.state.doc.eq(savedDoc)
const fileName = () => file.path?.split(/[\\/]/).pop() ?? '未命名'

let countTimer = 0
function documentChanged() {
  updateStatus()
  clearTimeout(countTimer)
  countTimer = window.setTimeout(updateCount, 300)
}

let shownTitle = ''
function updateStatus() {
  const title = `${isDirty() ? '● ' : ''}${fileName()} - AeoMark`
  if (title !== shownTitle) platform.setTitle((shownTitle = title))
  const ending = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[mainLineEnding(view.state)]
  document.getElementById('format')!.textContent = `${file.encoding} · ${ending}`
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
      view.focus()
    }
  }
}

async function save(as = false): Promise<boolean> {
  if (!platform.isDesktop) return false
  let { path, fingerprint } = file
  if (as || !path) {
    const firstLine = view.state.doc.line(1).text.replace(/[#*`<>:"/\\|?]/g, '').trim().slice(0, 60)
    path = await platform.pickSave(file.path ?? `${firstLine || '未命名'}.md`)
    if (!path) return false
    fingerprint = null
  }
  const { doc } = view.state
  const text = serialize(view.state)
  let result: string
  try {
    result = await platform.writeDocument(path, text, file.encoding, fingerprint)
  } catch (e) {
    const error = e as platform.SaveError
    if (error.kind !== 'conflict') {
      await tell('保存失败', error.message ?? String(e))
      return false
    }
    const answer = await ask('文件已被其他程序修改', `“${fileName()}”在磁盘上的内容和打开时不同。要用当前内容覆盖它吗？`, [
      { value: 'overwrite', label: '覆盖' },
      { value: 'as', label: '另存为', primary: true },
      { value: '', label: '取消' },
    ])
    if (answer === 'as') return save(true)
    if (answer !== 'overwrite') return false
    try {
      result = await platform.writeDocument(path, text, file.encoding, null)
    } catch (again) {
      await tell('保存失败', (again as { message?: string }).message ?? String(again))
      return false
    }
  }
  const moved = path !== file.path
  file = { ...file, path, fingerprint: result }
  savedDoc = doc
  if (moved) setContext(view, editorContext())
  updateStatus()
  flash('已保存')
  return true
}

/** False when the user wants to stay with the current document. */
async function mayLeave(): Promise<boolean> {
  if (!isDirty()) return true
  const answer = await ask('保存更改吗？', `“${fileName()}”有未保存的更改。`, [
    { value: 'save', label: '保存', primary: true },
    { value: 'discard', label: '不保存' },
    { value: '', label: '取消' },
  ])
  if (answer === 'save') return save()
  return answer === 'discard'
}

async function openPath(path: string) {
  let opened: platform.OpenedFile
  try {
    opened = await platform.readDocument(path)
  } catch (error) {
    await tell('无法打开文件', `${path}\n${error}`)
    return
  }
  const { text, ...rest } = opened
  load(text, rest)
}

const newFile = exclusive(async () => {
  if (await mayLeave()) load('', untitled())
})
const openFile = exclusive(async () => {
  if (!platform.isDesktop || !(await mayLeave())) return
  const path = await platform.pickOpen()
  if (path) await openPath(path)
})
const saveFile = exclusive(() => save())
const saveFileAs = exclusive(() => save(true))

const checkDisk = exclusive(async () => {
  if (!file.path || !file.fingerprint) return
  const now = await platform.diskFingerprint(file.path)
  if (now === null || now === file.fingerprint) return
  if (isDirty()) {
    const answer = await ask('文件已被其他程序修改', `“${fileName()}”在磁盘上有新内容，你这里也有未保存的更改。`, [
      { value: 'keep', label: '保留我的更改', primary: true },
      { value: 'reload', label: '载入磁盘上的内容' },
    ])
    if (answer !== 'reload') {
      // Already decided, so saving does not ask again.
      file = { ...file, fingerprint: now }
      return
    }
  }
  const { head } = view.state.selection.main
  const { scrollTop } = view.scrollDOM
  await openPath(file.path)
  view.dispatch({ selection: { anchor: Math.min(head, view.state.doc.length) } })
  view.scrollDOM.scrollTop = scrollTop
  flash('已载入磁盘上的新内容')
})

// --- Commands ------------------------------------------------------------

function toggleMode() {
  live = !live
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
      { label: '新建', keys: 'Ctrl+N', run: newFile },
      { label: '打开…', keys: 'Ctrl+O', run: openFile },
      { label: '保存', keys: 'Ctrl+S', run: saveFile },
      { label: '另存为…', keys: 'Ctrl+Shift+S', run: saveFileAs },
    ],
    [
      { label: '撤销', keys: 'Ctrl+Z', run: edit(undo) },
      { label: '重做', keys: 'Ctrl+Y', run: edit(redo) },
      { label: '查找和替换', keys: 'Ctrl+F', run: () => openSearchPanel(view) },
    ],
    [
      { label: '粗体', keys: 'Ctrl+B', run: edit(toggleInline('StrongEmphasis')) },
      { label: '斜体', keys: 'Ctrl+I', run: edit(toggleInline('Emphasis')) },
      { label: '链接', keys: 'Ctrl+K', run: edit(insertLink) },
      { label: '二级标题', keys: 'Ctrl+2', run: edit(setHeading(2)) },
      { label: '正文', keys: 'Ctrl+0', run: edit(setHeading(0)) },
      { label: '无序列表', keys: 'Ctrl+Shift+]', run: edit(toggleLines('bullet')) },
      { label: '有序列表', keys: 'Ctrl+Shift+[', run: edit(toggleLines('number')) },
      { label: '任务列表', keys: 'Ctrl+Shift+X', run: edit(toggleLines('task')) },
      { label: '引用', keys: 'Ctrl+Shift+Q', run: edit(toggleLines('quote')) },
      { label: '代码块', keys: 'Ctrl+Shift+K', run: edit(insertCodeBlock) },
      { label: '表格', keys: 'Ctrl+T', run: edit(insertTable) },
    ],
    [{ label: '切换源码模式', keys: 'Ctrl+/', run: toggleMode }],
  ],
  () => view.focus(),
)
document.getElementById('mode')!.addEventListener('click', toggleMode)

const shortcuts: Record<string, () => void> = {
  'ctrl+n': newFile,
  'ctrl+o': openFile,
  'ctrl+s': saveFile,
  'ctrl+shift+s': saveFileAs,
  'ctrl+/': toggleMode,
}
// Browser shortcuts that would throw the document away or make no sense here.
const blocked = new Set(['f5', 'ctrl+f5', 'ctrl+r', 'ctrl+shift+r', 'ctrl+p', 'ctrl+j', 'ctrl+u', 'ctrl+g', 'f3', 'f7'])

window.addEventListener(
  'keydown',
  (event) => {
    if (document.querySelector('dialog[open]')) return
    const ctrl = event.ctrlKey || event.metaKey
    const key = `${ctrl ? 'ctrl+' : ''}${event.altKey ? 'alt+' : ''}${event.shiftKey ? 'shift+' : ''}${event.key.toLowerCase()}`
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

load('', untitled())

if (platform.isDesktop) {
  platform.onCloseRequested(
    exclusive(async () => {
      if (await mayLeave()) await platform.closeWindow()
    }),
  )
  platform.onFileDropped((path) =>
    void exclusive(async () => {
      if (await mayLeave()) await openPath(path)
    })(),
  )
  window.addEventListener('focus', () => void checkDisk())
  void exclusive(async () => {
    const path = await platform.startupFile()
    if (path) await openPath(path)
  })()
} else {
  window.addEventListener('beforeunload', (event) => {
    if (isDirty()) event.preventDefault()
  })
}

if (import.meta.env.DEV) {
  const cell = () => {
    const dom = document.querySelector<HTMLElement>('.cm-md-cell-active .cm-editor')
    return dom && EditorView.findFromDOM(dom)
  }
  Object.assign(window, { aeomark: { view, cell, load: (text: string) => load(text, untitled()), serialize: () => serialize(view.state) } })
}
