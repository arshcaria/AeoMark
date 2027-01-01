import { redo, undo } from '@codemirror/commands'
import { Text } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { createState } from '../src/editor'
import { addColumn, addRow, cellAt, readTable, removeColumn, removeRow, setAlign, type TableEdit } from '../src/editor/tableModel'

describe('table model', () => {
  const edit = (source: string, run: (doc: Text, table: ReturnType<typeof readTable>) => TableEdit | null) => {
    const doc = Text.of(source.split('\n'))
    const result = run(doc, readTable(doc, { from: 0, to: doc.length }))
    if (!result) return null
    const view = new EditorView({ doc: source })
    view.dispatch({ changes: result.changes })
    return view.state.doc.toString()
  }
  const full = '| a | b |\n| - | :-: |\n| 1 | 2 |'
  const bare = 'a | b\n- | -\n1 | 2'

  it('finds cells, also with escaped pipes and missing cells', () => {
    const source = '| a \\| x | b |\n|---|---|\n| 1 |'
    const doc = Text.of(source.split('\n'))
    const table = readTable(doc, { from: 0, to: doc.length })
    expect(table.columns).toBe(2)
    expect(table.rows.map((r) => r.cells.length)).toEqual([2, 1])
    expect(cellAt(table, source.indexOf('x'))).toEqual({ row: 0, column: 0 })
    expect(cellAt(table, source.indexOf('b'))).toEqual({ row: 0, column: 1 })
    expect(cellAt(table, source.indexOf('---'))).toBeNull()
  })
  it('adds and removes rows', () => {
    expect(edit(full, (d, t) => addRow(d, t, { row: 0, column: 0 }))).toBe('| a | b |\n| - | :-: |\n|  |  |\n| 1 | 2 |')
    expect(edit(full, (d, t) => addRow(d, t, { row: 1, column: 0 }))).toBe(`${full}\n|  |  |`)
    expect(edit(full, (_, t) => removeRow(t, { row: 1, column: 0 }))).toBe('| a | b |\n| - | :-: |')
    expect(edit(full, (_, t) => removeRow(t, { row: 0, column: 0 }))).toBeNull()
  })
  it('adds and removes columns', () => {
    expect(edit(full, (_, t) => addColumn(t, { row: 0, column: 0 }))).toBe('| a |  | b |\n| - | --- | :-: |\n| 1 |  | 2 |')
    expect(edit(full, (_, t) => addColumn(t, { row: 0, column: 1 }))).toBe('| a | b |  |\n| - | :-: | --- |\n| 1 | 2 |  |')
    expect(edit(full, (_, t) => removeColumn(t, { row: 0, column: 0 }))).toBe('| b |\n| :-: |\n| 2 |')
    expect(edit(full, (_, t) => removeColumn(t, { row: 0, column: 1 }))).toBe('| a |\n| - |\n| 1 |')
    expect(edit('| a |\n| - |', (_, t) => removeColumn(t, { row: 0, column: 0 }))).toBe('')
  })
  it('keeps tables without outer pipes valid', () => {
    for (const column of [0, 1]) {
      for (const run of [addColumn, removeColumn]) {
        const result = edit(bare, (_, t) => run(t, { row: 0, column }))!
        for (const line of result.split('\n')) expect(line).toMatch(/^\|.*\|$/)
      }
    }
  })
  it('sets the alignment', () => {
    expect(edit(full, (d, t) => setAlign(d, t, { row: 0, column: 0 }, 'right'))).toBe('| a | b |\n| --: | :-: |\n| 1 | 2 |')
    expect(edit(full, (d, t) => setAlign(d, t, { row: 0, column: 1 }, ''))).toBe('| a | b |\n| - | --- |\n| 1 | 2 |')
  })
})

describe('editing in tables', () => {
  let main: EditorView
  afterEach(() => main?.destroy())

  const TABLE = '| a   | b |\n|-----|:-:|\n| 1   | 2 |'
  const DOC = `x\n\n${TABLE}\n\ny`

  function mount(doc: string, cursor?: number) {
    const state = createState(doc, { context: { resolveImage: (s) => s, openLink: () => {} }, live: true })
    main = new EditorView({ state, parent: document.body })
    main.focus()
    if (cursor !== undefined) main.dispatch({ selection: { anchor: cursor } })
  }
  const text = () => main.state.doc.toString()
  const host = () => main.contentDOM.querySelector<HTMLElement>('.cm-md-cell-active')
  const inner = () => EditorView.findFromDOM(host()!.querySelector<HTMLElement>('.cm-editor')!)!
  const where = () => (host() ? [Number(host()!.dataset.row), Number(host()!.dataset.column)] : null)
  const open = (row: number, column: number) =>
    main.contentDOM
      .querySelector(`[data-row="${row}"][data-column="${column}"]`)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
  const type = (insert: string) => inner().dispatch(inner().state.replaceSelection(insert), { userEvent: 'input.type' })
  const press = (key: string, options: KeyboardEventInit = {}, view = inner()) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    return runScopeHandlers(view, event, 'editor')
  }
  const toEnd = () => inner().dispatch({ selection: { anchor: inner().state.doc.length } })
  const tool = (label: string) =>
    [...main.contentDOM.querySelectorAll<HTMLElement>('.cm-md-table-tools button')].find((b) => b.textContent === label)!.click()

  it('changes only the cell that is edited', () => {
    mount(DOC)
    open(1, 0)
    expect(where()).toEqual([1, 0])
    toEnd()
    type('2 ')
    type('3')
    expect(text()).toBe(DOC.replace('| 1   ', '| 12 3   '))
    expect(inner().state.doc.toString()).toBe('12 3')
    expect(inner().hasFocus).toBe(true)
  })

  it('does not change anything by clicking and moving around', () => {
    mount(DOC)
    for (const [r, c] of [[0, 0], [1, 1], [0, 1], [1, 0]] as const) open(r, c)
    press('ArrowUp')
    expect(where()).toEqual([0, 0])
    press('ArrowUp')
    expect(where()).toBeNull()
    expect(main.hasFocus).toBe(true)
    expect(text()).toBe(DOC)
  })

  it('keeps "|" and line breaks from breaking the table', () => {
    mount(DOC)
    open(0, 1)
    toEnd()
    type('|c')
    type('\nd')
    expect(text()).toBe(DOC.replace('| b |', '| b\\|c<br>d |'))
    press('Backspace', {}, inner())
    inner().dispatch({ selection: { anchor: 3 } })
    press('Backspace')
    expect(text()).toContain('| bc<br>')
    toEnd()
    type('\\')
    expect(main.contentDOM.querySelectorAll('th').length).toBe(2)
  })

  it('protects a backslash in a tight cell', () => {
    mount('|a|b|\n|-|-|\n|1|2|')
    open(1, 0)
    toEnd()
    type('\\')
    expect(text()).toBe('|a|b|\n|-|-|\n|1\\ |2|')
    expect(main.contentDOM.querySelectorAll('td').length).toBe(2)
  })

  it('fills empty and missing cells', () => {
    mount('| a | b | c |\n|---|---|---|\n|| |\n\ny')
    open(1, 0)
    type('1')
    expect(text()).toContain('\n| 1 | |\n')
    open(1, 1)
    type('2')
    expect(text()).toContain('\n| 1 | 2 |')
    open(1, 2)
    expect(where()).toEqual([1, 2])
    type('3')
    expect(text()).toContain('\n| 1 | 2 | 3 |\n\ny')
  })

  it('adds outer pipes only when a cell changes', () => {
    const doc = 'a | b\n--|--\n1 | 2'
    mount(doc)
    open(1, 1)
    expect(text()).toBe(doc)
    toEnd()
    type('3')
    expect(text()).toBe('a | b\n--|--\n| 1 | 23 |')
    open(0, 0)
    inner().dispatch({ changes: { from: 0, to: 1 }, userEvent: 'delete' })
    expect(main.contentDOM.querySelectorAll('th').length).toBe(2)
  })

  it('moves with Tab and Enter and adds rows at the end', () => {
    mount(DOC)
    open(0, 0)
    press('Tab')
    press('Tab')
    expect(where()).toEqual([1, 0])
    press('Tab', { shiftKey: true })
    expect(where()).toEqual([0, 1])
    press('Enter')
    expect(where()).toEqual([1, 1])
    press('Tab')
    expect(where()).toEqual([2, 0])
    type('n')
    press('Enter')
    expect(where()).toEqual([3, 0])
    expect(text()).toBe(DOC.replace(TABLE, `${TABLE}\n| n |  |\n|  |  |`))
  })

  it('undoes and redoes, staying in the cell', () => {
    mount(DOC)
    open(1, 1)
    toEnd()
    type('5')
    expect(text()).toContain('| 25 |')
    undo(main)
    expect(text()).toBe(DOC)
    expect(where()).toEqual([1, 1])
    expect(inner().state.doc.toString()).toBe('2')
    redo(main)
    expect(inner().state.doc.toString()).toBe('25')
  })

  it('undoes a row that was started with "|"', () => {
    const doc = `${TABLE}\n\ny`
    mount(doc, TABLE.length + 1)
    main.dispatch(main.state.replaceSelection('|'), { userEvent: 'input.type' })
    expect(where()).toEqual([2, 0])
    type('n')
    expect(text()).toBe(`${TABLE}\n| n |  |\ny`)
    for (let i = 0; i < 3; i++) undo(main)
    expect(text()).toBe(doc)
  })

  it('has working tools', () => {
    mount(DOC)
    open(1, 0)
    tool('加列')
    expect(where()).toEqual([1, 1])
    tool('加行')
    expect(where()).toEqual([2, 1])
    tool('居右')
    expect(text()).toContain('|-----| --: |:-:|')
    expect(main.contentDOM.querySelector('[data-tool=right]')!.getAttribute('aria-pressed')).toBe('true')
    tool('删行')
    tool('删列')
    expect(text()).toBe(DOC)
    expect(inner().hasFocus).toBe(true)
    tool('删除表格')
    expect(text()).toBe('x\n\n\n\ny')
    expect(where()).toBeNull()
  })

  it('follows its cell when the text before it changes', () => {
    mount(DOC)
    open(1, 1)
    tool('居左')
    toEnd()
    type('!')
    main.dispatch({ changes: { from: 0, insert: 'long text\n' } })
    type('?')
    expect(text()).toBe(`long text\n${DOC.replace(':-:', ':--').replace('| 2 |', '| 2!? |')}`)
  })

  it('formats with the shortcuts of the main editor', () => {
    mount(DOC)
    open(0, 1)
    inner().dispatch({ selection: { anchor: 0, head: 1 } })
    inner().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(text()).toContain('| **b** |')
    expect(inner().state.sliceDoc(inner().state.selection.main.from, inner().state.selection.main.to)).toBe('b')
    inner().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(text()).not.toContain('#')
  })

  it('leaves the table with Ctrl+End', () => {
    mount(DOC)
    open(0, 0)
    inner().contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', code: 'End', keyCode: 35, ctrlKey: true, bubbles: true, cancelable: true }),
    )
    expect(main.state.selection.main.head).toBe(DOC.length)
    expect(where()).toBeNull()
    expect(main.hasFocus).toBe(true)
  })

  it('lets the search panel have the focus', () => {
    mount(DOC)
    open(1, 0)
    inner().contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    const field = main.dom.querySelector<HTMLInputElement>('.cm-search [main-field]')!
    field.focus() // Browsers do this when its text is selected.
    main.dispatch({ selection: { anchor: DOC.indexOf('b'), head: DOC.indexOf('b') + 1 }, userEvent: 'select.search' })
    expect(where()).toEqual([0, 1])
    expect(host()!.querySelector('.cm-searchMatch')!.textContent).toBe('b')
    expect(document.activeElement).toBe(field)
    main.dispatch({ selection: { anchor: 0, head: 1 }, userEvent: 'select.search' })
    expect(where()).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  it('keeps text below the table out of it', () => {
    mount(DOC, DOC.length - 2)
    main.dispatch(main.state.replaceSelection('z'), { userEvent: 'input.type' })
    expect(text()).toBe(`x\n\n${TABLE}\n\nz\ny`)
    main.dispatch({ selection: { anchor: text().indexOf('z') } })
    press('Backspace', {}, main)
    expect(where()).toEqual([1, 1])
    expect(text()).toBe(`x\n\n${TABLE}\n\nz\ny`)
  })

  it('continues below a table at the end of the document', () => {
    mount(TABLE)
    open(1, 1)
    press('ArrowDown')
    expect(text()).toBe(`${TABLE}\n`)
    main.dispatch(main.state.replaceSelection('z'), { userEvent: 'input.type' })
    expect(text()).toBe(`${TABLE}\n\nz`)
    expect(main.state.selection.main.head).toBe(text().length)
  })

  it('keeps text above the table out of it', () => {
    mount(TABLE)
    open(0, 0)
    press('ArrowUp')
    expect(text()).toBe(`\n${TABLE}`)
    expect(main.state.selection.main.head).toBe(0)
    main.dispatch(main.state.replaceSelection('z'), { userEvent: 'input.type' })
    main.dispatch(main.state.replaceSelection('w'), { userEvent: 'input.type' })
    expect(text()).toBe(`zw\n\n${TABLE}`)
    expect(main.contentDOM.querySelectorAll('td').length).toBe(2)
  })

  it('leaves room for an input method next to a table', () => {
    const compose = (from: number, to: number) => {
      main.dispatch({ selection: { anchor: from, head: to } })
      main.dispatch(main.state.update(main.state.replaceSelection('')), { userEvent: 'delete.selection.compose' })
      main.dispatch(main.state.replaceSelection('Z'), { userEvent: 'input.type.compose' })
      expect(main.contentDOM.querySelectorAll('td').length).toBe(2)
      return text()
    }
    mount(DOC)
    const end = 3 + TABLE.length
    expect(compose(end, DOC.length)).toBe(`x\n\n${TABLE}\n\nZ`)
    main.destroy()
    mount(DOC)
    expect(compose(1, 3)).toBe(`xZ\n\n${TABLE}\n\ny`)
  })

  it('types over a document that is only a table', () => {
    mount(TABLE)
    main.dispatch({ selection: { anchor: 0, head: TABLE.length } })
    main.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    expect(text()).toBe('x')
  })

  it('enters with the arrow keys from both sides', () => {
    mount(DOC, 2)
    press('ArrowDown', {}, main)
    expect(where()).toEqual([0, 0])
    main.dispatch({ selection: { anchor: DOC.length - 2 } })
    expect(where()).toBeNull()
    press('ArrowUp', {}, main)
    expect(where()![0]).toBe(1)
  })

  it('starts a table from a typed header', () => {
    mount('| a | b |\ny', 9)
    press('Enter', {}, main)
    expect(text()).toBe('| a | b |\n| --- | --- |\n|  |  |\n\ny')
    expect(where()).toEqual([1, 0])
    type('1')
    expect(text()).toContain('\n| 1 |  |\n')
  })

  it('does not take over while the line of dashes is being typed', () => {
    mount('| a | b |\n| - | ', 16)
    main.dispatch(main.state.replaceSelection('-'), { userEvent: 'input.type' })
    expect(main.contentDOM.querySelector('table')).toBeNull()
    main.dispatch({ selection: { anchor: 2 } })
    expect(main.contentDOM.querySelector('table')).not.toBeNull()
  })

  it('selects whole tables from outside', () => {
    mount(DOC, 0)
    main.dispatch({ selection: { anchor: 0, head: 8 }, userEvent: 'select' })
    const end = 3 + TABLE.length
    const select = (anchor: number, head: number) => {
      main.dispatch({ selection: { anchor, head }, userEvent: 'select' })
      const { main: range } = main.state.selection
      return [range.anchor, range.head]
    }
    expect(main.state.selection.main.head).toBe(end)
    expect(select(0, end - 1)).toEqual([0, 2])
    // Upwards from below, and back.
    main.dispatch({ selection: { anchor: DOC.length } })
    expect(select(DOC.length, end)).toEqual([DOC.length, 3])
    expect(select(DOC.length, 4)).toEqual([DOC.length, end + 1])
    expect(select(end, DOC.length)).toEqual([end + 1, DOC.length])
  })

  it('goes to the header of a table without rows from below', () => {
    const doc = '| a | b |\n|---|---|\n\ny'
    mount(doc, 20)
    main.dispatch({ selection: { anchor: 19 }, userEvent: 'select' })
    expect(where()).toEqual([0, 1])
    expect(text()).toBe(doc)
  })
})
