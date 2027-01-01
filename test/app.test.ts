import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createState, setLivePreview } from '../src/editor'
import { serialize } from '../src/editor/lineEndings'
import { imageUrl, joinPath } from '../src/platform'
import { countWords } from '../src/ui'

let view: EditorView
const openLink = vi.fn()
function mount(text: string, cursor = 0) {
  const state = createState(text, { context: { resolveImage: (s) => s, openLink }, live: true })
  view = new EditorView({ state, parent: document.body })
  view.dispatch({ selection: { anchor: cursor } })
  return view.contentDOM
}
afterEach(() => view?.destroy())

const click = (el: Element, init: MouseEventInit = {}) =>
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }))

describe('editor view', () => {
  const table = 'x\n\n| a | **b** |\n|---|:-:|\n| 1 |  |\n| `p\\|q` | [l](http://u) |\n\ny'

  it('renders a table', () => {
    const dom = mount(table)
    const cells = [...dom.querySelectorAll('th,td')].map((c) => c.innerHTML.replace(/ (title|data-url)="[^"]*"/g, ''))
    expect(cells).toEqual(['a', '<strong>b</strong>', '1', '', '<code>p|q</code>', '<span class="cm-md-link">l</span>'])
    expect(dom.querySelectorAll<HTMLElement>('td')[1]!.style.textAlign).toBe('center')
  })

  it('opens links in tables with Ctrl', () => {
    const dom = mount(table)
    click(dom.querySelector('[data-url]')!, { ctrlKey: true })
    expect(openLink).toHaveBeenCalledWith('http://u')
    expect(dom.querySelector('table')).not.toBeNull()
  })

  it('toggles tasks', () => {
    const dom = mount('x\n\n- [ ] a\n- [x] b')
    click(dom.querySelectorAll('input')[0]!)
    click(dom.querySelectorAll('input')[1]!)
    expect(view.state.doc.toString()).toBe('x\n\n- [x] a\n- [ ] b')
  })

  it('puts the cursor behind a hidden prefix, and opens it when going left', () => {
    mount('x\n# ab')
    view.dispatch({ selection: { anchor: 2 }, userEvent: 'select.pointer' })
    expect(view.state.selection.main.head).toBe(4)
    view.dispatch({ selection: { anchor: 3 }, userEvent: 'select' })
    expect(view.state.selection.main.head).toBe(3)
  })

  it('does not redraw around the cursor during input method composition', () => {
    vi.useFakeTimers()
    const dom = mount('a b', 2)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    view.dispatch({ changes: { from: 2, insert: '**中** ' } })
    expect(dom.querySelector('.cm-md-strong')).toBeNull()
    dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    vi.advanceTimersByTime(200)
    expect(dom.querySelector('.cm-md-strong')).not.toBeNull()
    vi.useRealTimers()
  })

  it('never changes the text by switching modes', () => {
    mount(table)
    setLivePreview(view, false)
    expect(view.contentDOM.querySelector('table')).toBeNull()
    setLivePreview(view, true)
    expect(serialize(view.state)).toBe(table)
  })
})

describe('helpers', () => {
  it('resolves image paths', () => {
    expect(joinPath('C:\\notes\\a', '../img/b c.png')).toBe('C:\\notes\\img\\b c.png')
    expect(joinPath('/home/a', './b.png')).toBe('/home/a/b.png')
    expect(imageUrl('https://a.b/c.png', null)).toBe('https://a.b/c.png')
  })
  it('counts words', () => {
    expect(countWords('你好, world')).toBe(3)
    expect(countWords("don't 用Rust写 2 apps")).toBe(6)
    expect(countWords('')).toBe(0)
  })
})
