/** Files, settings and the last session, with a disk that only exists here. */
import { readFileSync } from 'node:fs'
import type { EditorView } from '@codemirror/view'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, string>()
let started: string[] = []
const writes: string[] = []
const revealed: string[] = []
const backups = new Map<string, string>()
let backupFails = false
let quit: () => void
let quits = 0
let tick: () => void
/** The drive is not connected. */
let offline = false

vi.mock('../src/platform', () => ({
  isDesktop: true,
  takeFiles: async () => started.splice(0),
  reopenRequested: async () => false,
  readDocument: async (path: string) => {
    const text = disk.get(path)
    if (text === undefined) throw '@not-found'
    return { path, text, encoding: 'UTF-8', fingerprint: text }
  },
  diskFingerprint: async (path: string) => disk.get(path) ?? null,
  diskStamp: async (path: string) => (offline ? null : (disk.get(path)?.replace(/^/, '#') ?? '')),
  onDiskTick: (handler: () => void) => (tick = handler),
  writeDocument: async (path: string, text: string, _encoding: string, expected: string | null) => {
    if (expected !== null && disk.has(path) && disk.get(path) !== expected) throw { kind: 'conflict' }
    disk.set(path, text)
    writes.push(path)
    return text
  },
  writeBackup: async (id: string, content: string) => {
    if (backupFails) throw 'disk full'
    backups.set(id, content)
  },
  removeBackup: async (id: string) => void backups.delete(id),
  readBackups: async () => [...backups],
  closeWindow: async () => void quits++,
  imageUrl: (src: string) => src,
  requestClose: () => {},
  reveal: async (path: string) => void revealed.push(path),
  setTitle: (title: string) => (document.title = title),
  setTheme: () => {},
  setupWindowButtons: () => {},
  onCloseRequested: (handler: () => void) => (quit = handler),
  onFilesDropped: () => {},
  onFilesWaiting: () => {},
}))

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
const names = () => [...document.querySelectorAll('.tab .name')].map((el) => el.textContent)
const activeName = () => $('.tab[aria-selected=true] .name').textContent
const settle = (time = 20) => new Promise((r) => setTimeout(r, time))
const press = async (key: string, init: KeyboardEventInit = {}) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true, ...init }))
  await settle()
}
const click = async (within: string, label: string) => {
  const button = [...document.querySelectorAll<HTMLElement>(`${within} button`)].find((b) => b.textContent!.startsWith(label))
  if (!button) throw new Error(`no button ${label}`)
  button.click()
  await settle()
}

// Listeners of the instance before would still react.
const listening: (() => void)[] = []
for (const target of [window, document]) {
  const add = target.addEventListener.bind(target) as (...args: Parameters<Window['addEventListener']>) => void
  target.addEventListener = (...args: Parameters<Window['addEventListener']>) => {
    add(...args)
    listening.push(() => target.removeEventListener(args[0], args[1], args[2]))
  }
}

let view: EditorView
/** Starts the program anew. What it stored stays. */
async function start(...files: string[]) {
  started = files
  for (const stop of listening.splice(0)) stop()
  vi.resetModules()
  const html = readFileSync('index.html', 'utf8')
  document.body.className = ''
  document.body.innerHTML = /<body>([\s\S]*?)<script/.exec(html)![1]!
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  await import('../src/main')
  view = (window as unknown as { aeomark: { view: EditorView } }).aeomark.view
  await settle()
}
const remember = (paths: string[], active: string | null) =>
  localStorage.setItem('session', JSON.stringify({ tabs: paths.map((path) => ({ path, head: 0, top: 0 })), active }))

HTMLDialogElement.prototype.close = function (value?: string) {
  this.open = false
  this.returnValue = value ?? ''
  this.dispatchEvent(new Event('close'))
}

beforeEach(() => {
  localStorage.clear()
  writes.length = 0
  backups.clear()
  backupFails = offline = false
  quits = 0
  disk.clear()
  for (const name of ['a', 'b', 'c', 'd']) disk.set(`D:\\${name}.md`, `text ${name}`)
})

describe('last session', () => {
  it('comes back in order with the same tab shown', async () => {
    remember(['D:\\a.md', 'D:\\b.md', 'D:\\c.md'], 'D:\\b.md')
    await start()
    expect(names()).toEqual(['a.md', 'b.md', 'c.md'])
    expect(activeName()).toBe('b.md')
    await start()
    expect(names()).toEqual(['a.md', 'b.md', 'c.md'])
    expect(activeName()).toBe('b.md')
  })

  it('stays below a file that was opened from outside', async () => {
    remember(['D:\\a.md', 'D:\\b.md'], 'D:\\a.md')
    await start('D:\\d.md')
    expect(names()).toEqual(['a.md', 'b.md', 'd.md'])
    expect(activeName()).toBe('d.md')
    await start('D:\\b.md')
    expect(names()).toEqual(['a.md', 'b.md', 'd.md'])
    expect(activeName()).toBe('b.md')
  })

  it('skips files that are gone', async () => {
    remember(['D:\\gone.md', 'D:\\a.md', 'D:\\b.md'], 'D:\\gone.md')
    await start()
    expect(names()).toEqual(['a.md', 'b.md'])
    expect($('#message').textContent).toContain('1 个')
    expect($('dialog').hasAttribute('open')).toBe(false)
  })

  it('reads what 0.2 stored and puts the cursor back', async () => {
    localStorage.setItem('session', JSON.stringify({ paths: ['D:\\a.md', 'D:\\b.md'], active: 'D:\\b.md' }))
    await start()
    expect(names()).toEqual(['a.md', 'b.md'])
    view.dispatch({ selection: { anchor: 4 } })
    window.dispatchEvent(new Event('blur'))
    await start()
    expect(view.state.selection.main.head).toBe(4)
  })

  it('can be switched off', async () => {
    remember(['D:\\a.md'], 'D:\\a.md')
    localStorage.setItem('settings', '{"restore":false}')
    await start()
    expect(names()).toEqual(['未命名'])
  })
})

describe('menu of a tab', () => {
  const menu = async (name: string, label: string) => {
    const tab = [...document.querySelectorAll('.tab')].find((el) => el.textContent!.includes(name))!
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    await click('#tab-menu', label)
    expect($('#tab-menu').hidden).toBe(true)
  }
  const answer = (label: string) => click('#dialog-buttons', label)
  const all = ['a', 'b', 'c', 'd'].map((name) => `D:\\${name}.md`)

  it('closes tabs around it', async () => {
    await start(...all)
    await menu('b.md', '关闭左侧')
    expect(names()).toEqual(['b.md', 'c.md', 'd.md'])
    expect(activeName()).toBe('d.md')
    await menu('c.md', '关闭右侧')
    expect(names()).toEqual(['b.md', 'c.md'])
    expect(activeName()).toBe('c.md')
    await menu('b.md', '关闭其他')
    expect(names()).toEqual(['b.md'])
    await press('t', { shiftKey: true })
    expect(names()).toEqual(['b.md', 'c.md'])
    await menu('b.md', '关闭')
    expect(names()).toEqual(['c.md'])
    expect(activeName()).toBe('c.md')
  })

  it('asks about changes, and keeps everything when cancelled', async () => {
    await start(...all)
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    await menu('a.md', '关闭其他')
    await answer('取消')
    expect(names()).toEqual(['a.md', 'b.md', 'c.md', 'd.md'])
    await menu('a.md', '关闭其他')
    await answer('保存')
    expect(names()).toEqual(['a.md'])
    expect(activeName()).toBe('a.md')
    expect(disk.get('D:\\d.md')).toBe('xtext d')
  })

  it('opens the folder of that tab, not of the shown one', async () => {
    await start(...all)
    await menu('b.md', '打开所在文件夹')
    expect(revealed).toEqual(['D:\\b.md'])
    expect(activeName()).toBe('d.md')
    const tab = $('.tab')
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const disabled = [...document.querySelectorAll<HTMLButtonElement>('#tab-menu button')].filter((b) => b.disabled)
    expect(disabled.map((b) => b.textContent)).toEqual(['关闭左侧标签'])
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect($('#tab-menu').hidden).toBe(true)
  })
})

describe('file menu', () => {
  it('lists files that were opened last', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    $('#file-button').click()
    expect([...document.querySelectorAll('.recent b')].map((el) => el.textContent)).toEqual(['b.md', 'a.md'])
    $('.recent .forget').click()
    expect([...document.querySelectorAll('.recent b')].map((el) => el.textContent)).toEqual(['a.md'])
    $('.recent button').click()
    await settle()
    expect($('#file-menu').hidden).toBe(true)
    expect(activeName()).toBe('a.md')
  })

  it('opens with Alt alone, not with Alt and another key', async () => {
    await start()
    const alt = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { key: 'Alt', cancelable: true }))
    alt('keydown')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', altKey: true }))
    alt('keyup')
    expect($('#file-menu').hidden).toBe(true)
    alt('keydown')
    alt('keyup')
    expect($('#file-menu').hidden).toBe(false)
  })

  it('saves all', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    await press('Tab')
    view.dispatch({ changes: { from: 0, insert: 'y' } })
    $('#file-button').click()
    await click('#file-menu', '全部保存')
    expect(disk.get('D:\\a.md')).toBe('ytext a')
    expect(disk.get('D:\\b.md')).toBe('xtext b')
    expect(document.querySelectorAll('.tab.dirty').length).toBe(0)
  })
})

describe('settings', () => {
  it('open in a tab and lead back', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    await press('Tab')
    expect(activeName()).toBe('a.md')
    await press(',')
    expect(activeName()).toBe('设置')
    expect($('#editor').hidden).toBe(true)
    await press(',')
    expect(names()).toEqual(['a.md', 'b.md', '设置'])
    await press('s')
    await press('/')
    await press('w')
    expect(names()).toEqual(['a.md', 'b.md'])
    expect(activeName()).toBe('a.md')
    expect($('#settings').hidden).toBe(true)
  })

  it('change the language at once, also in documents', async () => {
    await start('D:\\a.md')
    await press(',')
    const select = $('#settings select') as HTMLSelectElement
    select.value = 'en-US'
    select.dispatchEvent(new Event('change'))
    expect($('#settings h1').textContent).toBe('Settings')
    expect($('#menu-button').textContent).toBe('Edit')
    expect(activeName()).toBe('Settings')
    expect(document.documentElement.lang).toBe('en-US')
    await press('w')
    expect(view.contentDOM.getAttribute('aria-label')).toBe('Markdown editor')
    expect(view.state.phrase('Find')).toBe('Find')
    expect($('#count').textContent).toBe('2 words')
    expect(document.body.textContent!.replace('简体中文', '')).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('follow the language of the system, except after an update from 0.2', async () => {
    Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true })
    await start()
    expect($('#menu-button').textContent).toBe('Edit')
    await start()
    expect($('#menu-button').textContent).toBe('Edit')
    localStorage.clear()
    localStorage.setItem('session', '{"paths":["D:\\\\a.md"],"active":null}')
    await start()
    expect($('#menu-button').textContent).toBe('编辑')
    await start()
    expect($('#menu-button').textContent).toBe('编辑')
    Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
  })

  it('survive a restart, and broken values are ignored', async () => {
    localStorage.setItem('settings', '{"size":"huge","theme":"dark","eol":"crlf","other":1}')
    await start()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.getPropertyValue?.('--size') ?? '16px').toBe('16px')
    expect($('#format').textContent).toBe('UTF-8 · CRLF')
  })
})

describe('width', () => {
  const choose = async (label: string) => {
    if ($('#width-popup').hidden) $('#width-button').click()
    await click('#width-popup', label)
  }
  it('is remembered for each document', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    await choose('宽')
    expect($('#width-button').textContent).toBe('每行 64 字')
    await press('Tab')
    expect($('#width-button').textContent).toBe('每行 48 字')
    await start('D:\\b.md')
    expect($('#width-button').textContent).toBe('每行 64 字')
    await choose('恢复默认')
    expect($('#width-button').textContent).toBe('每行 48 字')
  })

  it('follows the default unless it has its own', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    await choose('窄')
    await press('Tab')
    await choose('铺满')
    await choose('设为默认')
    expect($('#width-button').textContent).toBe('宽度铺满')
    await press('Tab')
    expect($('#width-button').textContent).toBe('每行 40 字')
  })
})

describe('saving automatically', () => {
  beforeEach(() => localStorage.setItem('settings', '{"autosave":true}'))

  it('writes when the window is left', async () => {
    await start('D:\\a.md')
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(disk.get('D:\\a.md')).toBe('xtext a')
    expect(document.title).toBe('a.md - AeoMark')
  })

  it('never replaces what another program wrote', async () => {
    await start('D:\\a.md')
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    disk.set('D:\\a.md', 'theirs')
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(disk.get('D:\\a.md')).toBe('theirs')
    expect(document.title).toBe('● a.md - AeoMark')
    expect(writes).toEqual([])
  })

  it('leaves new documents alone', async () => {
    await start()
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(document.title).toBe('● 未命名 - AeoMark')
  })
})

describe('unsaved changes', () => {
  const type = (text: string) => view.dispatch({ changes: { from: 0, insert: text } })
  const leave = async () => {
    quit()
    await settle()
  }
  const open = () => $('dialog').hasAttribute('open')
  const dirty = () => [...document.querySelectorAll('.tab.dirty .name')].map((el) => el.textContent)
  const text = () => view.state.doc.toString()

  it('come back after quitting, without a question and without touching files', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    type('x')
    await press('n')
    type('new')
    await press('n')
    await press('Tab', { shiftKey: true })
    await leave()
    expect(quits).toBe(1)
    expect(open()).toBe(false)
    expect(writes).toEqual([])
    await start()
    expect(names()).toEqual(['a.md', 'b.md', '未命名'])
    expect(dirty()).toEqual(['b.md', '未命名'])
    expect(activeName()).toBe('未命名')
    expect(text()).toBe('new')
    await press('Tab', { shiftKey: true })
    expect(text()).toBe('xtext b')
    expect(open()).toBe(false)
    await press('s')
    expect(disk.get('D:\\b.md')).toBe('xtext b')
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(backups.size).toBe(1)
  })

  it('are stored while typing, and found without the session', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    type('x')
    await settle(1100)
    expect(backups.size).toBe(1)
    type('y')
    await settle(1100)
    localStorage.clear()
    await start()
    expect(names()).toEqual(['b.md'])
    expect(text()).toBe('yxtext b')
    expect(dirty()).toEqual(['b.md'])
  })

  it('keep line endings, also mixed ones', async () => {
    disk.set('D:\\a.md', 'one\r\ntwo\nthree\r\n')
    await start('D:\\a.md')
    type('x')
    await leave()
    await start()
    await press('s')
    expect(disk.get('D:\\a.md')).toBe('xone\r\ntwo\nthree\r\n')
  })

  it('win over the file when it is opened from outside', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    type('x')
    await leave()
    await start('D:\\b.md')
    expect(names()).toEqual(['a.md', 'b.md'])
    expect(text()).toBe('xtext b')
  })

  it('ask when the file was changed in the meantime', async () => {
    await start('D:\\a.md')
    type('x')
    await leave()
    disk.set('D:\\a.md', 'theirs')
    await start()
    expect(open()).toBe(true)
    expect(text()).toBe('xtext a')
    await click('#dialog-buttons', '保留')
    await press('s')
    expect(disk.get('D:\\a.md')).toBe('xtext a')
  })

  it('come back when the file is gone, and are dropped when it has them', async () => {
    await start('D:\\a.md', 'D:\\b.md')
    type('x')
    await press('Tab')
    type('y')
    await leave()
    disk.delete('D:\\a.md')
    disk.set('D:\\b.md', 'xtext b')
    await start()
    expect(names()).toEqual(['a.md', 'b.md'])
    expect(dirty()).toEqual(['a.md'])
    expect(text()).toBe('ytext a')
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(backups.size).toBe(1)
  })

  it('come back even if documents are not restored', async () => {
    localStorage.setItem('settings', '{"restore":false}')
    await start('D:\\a.md', 'D:\\b.md')
    type('x')
    await leave()
    await start()
    expect(names()).toEqual(['b.md'])
    expect(text()).toBe('xtext b')
  })

  it('are asked about when they cannot be stored', async () => {
    await start('D:\\a.md')
    type('x')
    backupFails = true
    await leave()
    expect(open()).toBe(true)
    await click('#dialog-buttons', '取消')
    expect(quits).toBe(0)
    backupFails = false
    await leave()
    expect(quits).toBe(1)
  })

  it('are asked about if the user wants that, and then forgotten', async () => {
    localStorage.setItem('settings', '{"keepUnsaved":false}')
    await start('D:\\a.md')
    type('x')
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(backups.size).toBe(1)
    await leave()
    expect(open()).toBe(true)
    await click('#dialog-buttons', '不保存')
    expect(quits).toBe(1)
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(backups.size).toBe(0)
    await start()
    expect(text()).toBe('text a')
  })

  it('are forgotten with a tab that was closed', async () => {
    await start('D:\\a.md')
    type('x')
    await settle(1100)
    await press('w')
    await click('#dialog-buttons', '不保存')
    await settle(1100)
    expect(backups.size).toBe(0)
  })

  it('leave broken backups alone', async () => {
    backups.set('broken', '{"te')
    await start()
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(names()).toEqual(['未命名'])
    expect(backups.has('broken')).toBe(true)
  })
})

describe('a file that other programs change', () => {
  const type = (text: string) => view.dispatch({ changes: { from: 0, insert: text }, userEvent: 'input.type' })
  const text = () => view.state.doc.toString()
  const history = async (key: 'z' | 'y') => {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }))
    await settle()
  }
  const look = async () => {
    tick()
    await settle()
  }
  const change = async (content: string | null) => {
    if (content === null) disk.delete('D:\\a.md')
    else disk.set('D:\\a.md', content)
    await look()
    await look()
  }
  const marked = (name: string) => document.querySelectorAll(`.tab.${name}`).length
  const message = () => $('#message').textContent

  it('is loaded once it stays the same, without moving the cursor or taking the focus', async () => {
    disk.set('D:\\a.md', 'one\n\ntwo\n\nthree')
    await start('D:\\a.md')
    view.dispatch({ selection: { anchor: text().indexOf('three') + 2 } })
    const input = document.body.appendChild(document.createElement('input'))
    input.focus()
    disk.set('D:\\a.md', 'zero\n\none')
    await look()
    expect(text()).toBe('one\n\ntwo\n\nthree')
    await change('zero\n\none\n\n2\n\nthree\n\nfour')
    expect(text()).toBe('zero\n\none\n\n2\n\nthree\n\nfour')
    expect(view.state.selection.main.head).toBe(text().indexOf('three') + 2)
    expect(document.activeElement).toBe(input)
    expect(marked('dirty')).toBe(0)
  })

  it('can be undone, with its line endings', async () => {
    disk.set('D:\\a.md', 'one\r\ntwo\nthree\r\n')
    await start('D:\\a.md')
    type('x')
    await press('s')
    await change('new\nlines\n')
    expect(text()).toBe('new\nlines\n')
    await history('z')
    expect(text()).toBe('xone\ntwo\nthree\n')
    expect(marked('dirty')).toBe(1)
    await press('s')
    expect(disk.get('D:\\a.md')).toBe('xone\r\ntwo\nthree\r\n')
    await history('z')
    expect(text()).toBe('one\ntwo\nthree\n')
    await history('y')
    await history('y')
    await press('s')
    expect(disk.get('D:\\a.md')).toBe('new\nlines\n')
  })

  it('does not replace unsaved changes, and is loaded when they are undone', async () => {
    await start('D:\\a.md')
    type('x')
    await change('theirs')
    expect(text()).toBe('xtext a')
    expect($('dialog').hasAttribute('open')).toBe(false)
    await history('z')
    await look()
    expect(text()).toBe('theirs')
  })

  it('saving our own changes is not one of them', async () => {
    await start('D:\\a.md')
    type('x')
    await press('s')
    await look()
    await look()
    expect(message()).toBe('已保存')
    await history('z')
    expect(text()).toBe('text a')
  })

  it('is marked while it is gone', async () => {
    await start('D:\\a.md')
    offline = true
    await look()
    await look()
    expect(marked('gone')).toBe(0)
    offline = false
    await change(null)
    expect(marked('gone')).toBe(1)
    expect(text()).toBe('text a')
    await change('back')
    expect(marked('gone')).toBe(0)
    expect(text()).toBe('back')
    await change(null)
    await press('s')
    expect(marked('gone')).toBe(0)
    expect(disk.get('D:\\a.md')).toBe('back')
  })

  it('is not created again by saving automatically', async () => {
    localStorage.setItem('settings', '{"autosave":true}')
    await start('D:\\a.md')
    await change(null)
    type('x')
    await settle(1100)
    expect(disk.has('D:\\a.md')).toBe(false)
    await change('text a')
    await settle(1100)
    expect(disk.get('D:\\a.md')).toBe('xtext a')
  })
})
