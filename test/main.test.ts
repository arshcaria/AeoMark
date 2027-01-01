import { readFileSync } from 'node:fs'
import type { EditorView } from '@codemirror/view'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
const names = () => [...document.querySelectorAll('.tab .name')].map((el) => el.textContent)
const activeName = () => $('.tab[aria-selected=true] .name').textContent
const settle = () => new Promise((r) => setTimeout(r, 0))
const press = async (key: string, init: KeyboardEventInit = {}) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true, ...init }))
  await settle()
}
const answer = async (label: string) => {
  ;[...document.querySelectorAll<HTMLElement>('#dialog-buttons button')].find((b) => b.textContent === label)!.click()
  await settle()
  await settle()
}
let app: { view: EditorView; add(text: string, path?: string): void; load(text: string, path?: string): void }

beforeAll(async () => {
  const html = readFileSync('index.html', 'utf8')
  document.body.innerHTML = /<body>([\s\S]*?)<script/.exec(html)![1]!
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function (value?: string) {
    this.open = false
    this.returnValue = value ?? ''
    this.dispatchEvent(new Event('close'))
  }
  await import('../src/main')
  app = (window as unknown as { aeomark: typeof app }).aeomark
})

it('starts with an empty document', () => {
  expect(document.title).toBe('未命名 - AeoMark')
  expect($('.cm-live .cm-placeholder')).not.toBeNull()
  expect($('#format').textContent).toBe('UTF-8 · LF')
  $('#menu-button').click()
  expect(document.querySelectorAll('#menu button').length).toBe(15)
  $('#menu-button').click()
  expect($('#menu').hidden).toBe(true)
  expect(names()).toEqual(['未命名'])
})

describe('tabs', () => {
  const type = (text: string) => app.view.dispatch({ changes: { from: 0, insert: text } })

  it('replaces the untouched empty tab, then adds', () => {
    app.add('# A', 'C:\\x\\a.md')
    app.add('# B', 'C:\\y\\a.md')
    expect(names()).toEqual(['x/a.md', 'y/a.md'])
    expect(activeName()).toBe('y/a.md')
    expect(document.title).toBe('a.md - AeoMark')
  })

  it('a click on a tab reaches the tab, not the strip that moves the window', () => {
    const tab = document.querySelector<HTMLElement>('.tab:not([aria-selected=true])')!
    let hit: EventTarget | undefined
    document.addEventListener('mousedown', (event) => (hit = event.composedPath()[0]), { once: true })
    tab.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(tab.isConnected).toBe(true)
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(hit).toBe(tab)
    expect(activeName()).toBe('x/a.md')
    // The release got lost. Moving over the other tab must not change the order.
    const strip = $('#tabs')
    strip.setPointerCapture = () => {}
    strip.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 50, buttons: 0 }))
    expect(names()).toEqual(['x/a.md', 'y/a.md'])
    document.querySelectorAll('.tab')[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointerup'))
    expect(activeName()).toBe('y/a.md')
  })

  it('switches with the wheel, and stops at the ends', () => {
    const wheel = (deltaY: number) => {
      $('#tabs').dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }))
      return activeName()
    }
    expect(wheel(100)).toBe('y/a.md')
    expect(wheel(-100)).toBe('x/a.md')
    expect(wheel(-100)).toBe('x/a.md')
    // A touchpad.
    expect(wheel(20)).toBe('x/a.md')
    expect(wheel(20)).toBe('x/a.md')
    expect(wheel(20)).toBe('y/a.md')
  })

  it('keeps text, undo and the unsaved mark of each tab', async () => {
    type('1')
    expect(document.title).toBe('● a.md - AeoMark')
    await press('Tab')
    expect(activeName()).toBe('x/a.md')
    expect(app.view.state.doc.toString()).toBe('# A')
    // Still marked: the installer relies on it.
    expect(document.title).toBe('● a.md - AeoMark')
    expect([...document.querySelectorAll('.tab')].map((t) => t.classList.contains('dirty'))).toEqual([false, true])
    await press('Tab', { shiftKey: true })
    expect(app.view.state.doc.toString()).toBe('1# B')
    const { undo } = await import('@codemirror/commands')
    undo(app.view)
    expect(app.view.state.doc.toString()).toBe('# B')
    expect(document.title).toBe('a.md - AeoMark')
  })

  it('asks before closing and can bring the tab back', async () => {
    type('改')
    await press('w')
    expect($('#dialog-text').textContent).toContain('未保存')
    await answer('取消')
    expect(names()).toHaveLength(2)
    await press('w')
    await answer('不保存')
    expect(names()).toEqual(['a.md'])
    await press('T', { shiftKey: true })
    expect(app.view.state.doc.toString()).toBe('改# B')
    expect($('.tab[aria-selected=true]').classList.contains('dirty')).toBe(true)
    await press('w')
    await answer('不保存')
  })

  it('leaves an empty tab when the last one is closed', async () => {
    await press('w')
    expect(names()).toEqual(['未命名'])
    expect(app.view.state.doc.length).toBe(0)
  })

  it('applies source mode to every tab', async () => {
    app.load('**a**')
    app.add('**b**')
    await press('/')
    await press('Tab')
    expect($('.cm-live')).toBeNull()
    await press('/')
    await press('Tab')
    expect($('.cm-live')).not.toBeNull()
  })
})

describe('outline', () => {
  const items = () => [...document.querySelectorAll('#outline .go')].map((el) => el.textContent)

  it('follows the text', () => {
    vi.useFakeTimers()
    app.load('# 一\n\n## 二\n\n### 三\n\n## 四')
    expect(items()).toEqual(['一', '二', '三', '四'])
    app.view.dispatch({ changes: { from: 0, insert: '# 零\n\n' } })
    vi.advanceTimersByTime(500)
    expect(items()).toEqual(['零', '一', '二', '三', '四'])
    vi.useRealTimers()
  })

  it('folds and stays folded while text above changes', () => {
    vi.useFakeTimers()
    const fold = [...document.querySelectorAll<HTMLElement>('#outline .item')].find((el) => el.textContent === '二')!
    fold.querySelector<HTMLElement>('.fold')!.click()
    expect(items()).toEqual(['零', '一', '二', '四'])
    app.view.dispatch({ changes: { from: 4, insert: '文字' } })
    vi.advanceTimersByTime(500)
    expect(items()).toEqual(['零', '一', '二', '四'])
    vi.useRealTimers()
  })

  it('can be hidden', async () => {
    await press('!', { shiftKey: true, code: 'Digit1' })
    expect($('#outline').hidden).toBe(true)
    await press('!', { shiftKey: true, code: 'Digit1' })
    expect($('#outline').hidden).toBe(false)
  })
})
