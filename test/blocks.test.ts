import { syntaxTree } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { createState } from '../src/editor'
import { blockField } from '../src/editor/blocks'
import { insertDiagram, insertMath, markdownKeys } from '../src/editor/commands'
import { findHeadings } from '../src/editor/headings'
import { drawMath } from '../src/editor/math'
import { at, run, visible } from './helpers'

let view: EditorView | undefined
function mount(marked: string) {
  view = new EditorView({ state: at(marked), parent: document.body })
  return view
}
afterEach(() => view?.destroy())

function nodes(text: string, name: string) {
  const state = at(text)
  const found: string[] = []
  syntaxTree(state).iterate({ enter: (n) => void (n.name === name && found.push(state.sliceDoc(n.from, n.to))) })
  return found
}

describe('formulas', () => {
  it('tells formulas from prices', () => {
    expect(nodes('a $x^2$ b $y$。', 'InlineMath')).toEqual(['$x^2$', '$y$'])
    for (const text of ['$5 和 $10', '花了 $5，剩 $ 3$', '\\$x$', '`$x$`', '$ x $', 'a$', '$$']) {
      expect(nodes(text, 'InlineMath'), text).toEqual([])
    }
    expect(nodes('$a\\$b$ 和 $*a*$', 'InlineMath')).toEqual(['$a\\$b$', '$*a*$'])
    expect(nodes('$*a*$', 'Emphasis')).toEqual([])
  })

  it('finds blocks', () => {
    expect(nodes('a\n$$\nx\n\ny\n$$\nb', 'BlockMath')).toEqual(['$$\nx\n\ny\n$$'])
    expect(nodes('$$ x $$', 'BlockMath')).toEqual(['$$ x $$'])
    expect(nodes('$$ x\ny $$', 'BlockMath')).toEqual(['$$ x\ny $$'])
    expect(nodes('a $$x$$ b', 'BlockMath')).toEqual([])
    expect(nodes('- a\n\n  $$\n  x\n  $$\n\nb', 'BlockMath')).toEqual(['$$\n  x\n  $$'])
    expect(nodes('> $$\n> x\n\nb', 'BlockMath')).toEqual(['$$\n> x'])
    expect(nodes('```\n$$\nx\n$$\n```', 'BlockMath')).toEqual([])
  })

  it('shows the source only next to the cursor', () => {
    expect(visible(at('¦质能 $E=mc^2$ 方程'))).toBe('质能 ⟨Math⟩ 方程')
    expect(visible(at('质能 $E¦=mc^2$ 方程'))).toBe('质能 $E=mc^2$ 方程')
  })

  it('explains mistakes', () => {
    const out = document.createElement('div')
    expect(drawMath('\\frac{1}{2}', out, false)).toBeNull()
    expect(out.querySelector('mfrac')).not.toBeNull()
    expect(drawMath('\\frac{1', out, false)).toBe('公式有语法错误：缺少 }')
    expect(drawMath('\\foo', out, false)).toBe('公式有语法错误：不认识 \\foo')
    expect(drawMath('a}', out, false)).toBe('公式有语法错误：多了 }')
    // The last good result stays.
    expect(out.querySelector('mfrac')).not.toBeNull()
  })

  it('does not let a document run or load anything', () => {
    const out = document.createElement('div')
    drawMath('\\href{javascript:alert(1)}{x} \\includegraphics{http://a/b.png}', out, false)
    expect(out.querySelector('a, img, [href]')).toBeNull()
  })
})

describe('drawn blocks', () => {
  const open = () => view!.state.field(blockField).open.length

  it('draws a formula block and opens it with the cursor', () => {
    mount('¦a\n\n$$\nx^2\n$$\n\nb')
    expect(view!.dom.querySelectorAll('.cm-md-block-math math')).toHaveLength(1)
    expect(view!.contentDOM.textContent).not.toContain('$$')
    view!.dispatch({ selection: { anchor: 6 } })
    expect(open()).toBe(1)
    expect(view!.contentDOM.textContent).toContain('$$')
    expect(view!.dom.querySelector('.cm-md-block-editing math')).not.toBeNull()
  })

  it('opens on a click and closes with Escape', () => {
    mount('¦a\n\n$$\nx^2\n$$')
    view!.dom.querySelector('.cm-md-drawing')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(view!.state.selection.main.head).toBe('a\n\n$$\nx^2'.length)
    view!.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(open()).toBe(0)
    expect(view!.state.doc.toString()).toBe('a\n\n$$\nx^2\n$$\n')
  })

  it('keeps the last good drawing while there is a mistake', () => {
    mount('$$\nx^2¦\n$$')
    view!.dispatch({ changes: { from: 6, insert: '}' } })
    const block = view!.dom.querySelector('.cm-md-block')!
    expect(block.classList.contains('cm-md-block-wrong')).toBe(true)
    expect(block.querySelector('math')).not.toBeNull()
    expect(block.querySelector('.cm-md-problem')!.textContent).toContain('多了 }')
  })

  it('recognises diagrams and leaves other code alone', () => {
    const kinds = (text: string) => at(`¦x\n\n${text}`).field(blockField).blocks.map((b) => [b.kind, b.source])
    expect(kinds('```mermaid\nflowchart LR\n  A\n```')).toEqual([['mermaid', 'flowchart LR\n  A']])
    expect(kinds('- a\n\n  ```mermaid\n  pie\n  ```')).toEqual([['mermaid', 'pie']])
    expect(kinds('```js\na\n```\n\n```mermaid\nunfinished')).toEqual([])
  })

  it('opens a diagram with its button only', () => {
    mount('¦a\n\n```mermaid\npie\n```\n\nb')
    const press = (el: Element) => {
      for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
    }
    press(view!.dom.querySelector('.cm-md-drawing')!)
    expect(open()).toBe(0)
    expect(view!.state.selection.main.head).toBe(0)
    press(view!.dom.querySelector('.cm-md-block-tools button')!)
    expect(open()).toBe(1)
  })

  it('deletes towards a block by opening it', () => {
    mount('$$\nx\n$$\n¦b')
    view!.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', keyCode: 8, bubbles: true, cancelable: true }))
    expect(view!.state.doc.toString()).toBe('$$\nx\n$$\nb')
    expect(open()).toBe(1)
  })

  it('selects drawn blocks as a whole', () => {
    mount('¦ab\n\n$$\nx\n$$\n\nb')
    view!.dispatch({ selection: { anchor: 1, head: 7 }, userEvent: 'select' })
    expect(view!.state.selection.main).toMatchObject({ from: 1, to: 11 })
  })

  it('does not exist in source mode', () => {
    const state = createState('$$\nx\n$$', { context: { resolveImage: (s) => s, openLink: () => {} }, live: false })
    expect(state.field(blockField, false)).toBeUndefined()
  })
})

describe('inserting', () => {
  it('inserts formulas', () => {
    expect(run('a ¦b', insertMath)).toBe('a $¦$b')
    expect(run('a ¦x^2¦ b', insertMath)).toBe('a $¦x^2¦$ b')
    expect(run('a\n\n¦', insertMath)).toBe('a\n\n$$\n¦\n$$')
  })
  it('inserts a diagram', () => {
    expect(run('a¦', insertDiagram)).toMatch(/^a\n\n```mermaid\nflowchart LR\n[\s\S]+¦\n```$/)
  })
  it('completes $$ on Enter', () => {
    const enter = (marked: string) => {
      const state = at(marked)
      let text = ''
      for (const { key, run } of markdownKeys) {
        if (key === 'Enter' && run!({ state, dispatch: (tr: { state: typeof state }) => (text = tr.state.doc.toString()) } as never)) break
      }
      return text
    }
    expect(enter('a\n\n$$¦')).toBe('a\n\n$$\n\n$$')
    expect(enter('$$\nx\n$$¦')).not.toContain('$$\n\n$$')
  })
})

describe('outline', () => {
  it('lists headings without syntax', () => {
    const text = '---\na: b\n---\n# 一 **粗** `码` $x$ [链接](u)\n\n标题\n---\n\n> # 引用里\n\n```\n# 代码\n```\n\n#\n\n### 三 ##'
    const { headings, complete } = findHeadings(at(text), 1000)
    expect(complete).toBe(true)
    expect(headings.map((h) => [h.level, h.text])).toEqual([[1, '一 粗 码 x 链接'], [2, '标题'], [3, '三']])
  })
})

it('opens a block for a search result inside it', () => {
  mount('¦a\n\n$$\nx^2\n$$')
  view!.dispatch({ selection: { anchor: 6, head: 7 }, userEvent: 'select.search' })
  expect(view!.state.selection.main).toMatchObject({ from: 6, to: 7 })
  expect(view!.state.field(blockField).open).toHaveLength(1)
})

describe('in quotes', () => {
  const found = (text: string) => {
    const { blocks } = at(text).field(blockField)
    return blocks.map((b) => [b.depth, b.source])
  }

  it('leaves the quote marks out of formulas and diagrams', () => {
    expect(found('a\n\n> $$\n> x\n> + y\n> $$\n\nb')).toEqual([[1, 'x\n+ y']])
    expect(found('> > $$\n> > x > y\n> > $$')).toEqual([[2, 'x > y']])
    expect(found('> $$ x $$')).toEqual([[1, 'x']])
    expect(found('> $$ x\n> y $$')).toEqual([[1, 'x\ny']])
    expect(found('> ```mermaid\n> flowchart LR\n>   A --> B\n>\n>   B --> C\n> ```')).toEqual([[1, 'flowchart LR\n  A --> B\n\n  B --> C']])
    expect(found('>```mermaid\n>pie\n>```')).toEqual([[1, 'pie']])
    expect(found('> $$\n> x\n\nb')).toEqual([])
    expect(found('- $$\n  x\n  $$')).toEqual([])
  })

  it('draws them, and shows the source with the cursor inside', () => {
    const view = mount('¦a\n\n> b\n>\n> $$\n> x\n> $$')
    const drawn = view.dom.querySelector<HTMLElement>('.cm-md-block')!
    expect(drawn.classList.contains('cm-md-block-quoted')).toBe(true)
    expect(drawn.querySelector('math')).not.toBeNull()
    drawn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    const { head } = view.state.selection.main
    expect(view.state.sliceDoc(0, head)).toBe('a\n\n> b\n>\n> $$\n> x')
    expect(view.dom.querySelector('.cm-md-block-editing math')).not.toBeNull()
  })

  it('stays in the quote while typing and inserting', () => {
    const enter = (view: EditorView) => markdownKeys.some((k) => k.key === 'Enter' && k.run!(view))
    const type = (marked: string) => {
      const view = mount(marked)
      enter(view)
      const { head } = view.state.selection.main
      const text = view.state.doc.toString()
      view.destroy()
      return `${text.slice(0, head)}¦${text.slice(head)}`
    }
    expect(type('> $$¦')).toBe('> $$\n> ¦\n> $$')
    expect(type('> $$\n> x¦\n> $$')).toBe('> $$\n> x\n> ¦\n> $$')
    expect(type('> ```mermaid\n> pie¦\n> ```')).toBe('> ```mermaid\n> pie\n> ¦\n> ```')
    expect(run('> a\n> ¦', insertMath)).toBe('> a\n> \n> $$\n> ¦\n> $$')
    expect(run('> a\n>\n> ¦', insertMath)).toBe('> a\n>\n> $$\n> ¦\n> $$')
    expect(run('> a¦\n> b', insertDiagram)).toMatch(/^> a\n> \n> ```mermaid\n> flowchart LR\n> [\s\S]+¦\n> ```\n> \n> b$/)
  })
})
