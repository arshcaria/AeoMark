/**
 * Editing inside drawn tables. The cell with the cursor contains a small editor
 * of its own. The document stays the single source of truth: what is typed in
 * the cell goes straight into it, and the selection of the main editor always
 * says which cell is open and where the cursor is.
 */
import { defaultKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
  Annotation,
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  type SelectionRange,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import { Decoration, EditorView, keymap, runScopeHandlers, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { t } from '../i18n'
import { settings } from '../settings'
import { drawnBlockAt } from './blocks'
import { editorContext } from './context'
import { previewPlugin } from './livePreview'
import { inlineMath, mathPeek } from './math'
import { nativeInput, startsComposing } from './nativeInput'
import {
  addColumn,
  addRow,
  type Align,
  barePipes,
  cellAt,
  cellContent,
  type CellPosition,
  fillRow,
  prepareCell,
  readAlign,
  readTable,
  removeColumn,
  removeRow,
  removeTable,
  setAlign,
  type Span,
  type Table,
  type TableEdit,
} from './tableModel'
import { positionOf, tableAround, type TableElement, tableField } from './tables'

/** Marks changes that only carry state between a cell and the document. */
const mirrored = Annotation.define<boolean>()

// --- The editor inside a cell ----------------------------------------------

/** Cells only contain inline Markdown, so "# a" or "- a" have no meaning there. */
const inlineMarkdown = markdown({
  base: markdownLanguage,
  addKeymap: false,
  extensions: [{
    remove: [
      'Subscript', 'Superscript', 'Emoji', 'LinkReference', 'IndentedCode', 'FencedCode', 'Blockquote', 'HorizontalRule',
      'BulletList', 'OrderedList', 'ATXHeading', 'HTMLBlock', 'SetextHeading', 'Table', 'TaskList',
    ],
  }, inlineMath],
})

/** A line break or a bare "|" would end the cell. */
const keepInCell = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(mirrored)) return tr
  const text = tr.newDoc.toString()
  const changes = [
    ...barePipes(text.replace(/\n/g, ' ')).map((from) => ({ from, to: from, insert: '\\' })),
    ...[...text.matchAll(/\s*\n\s*/g)].map((m) => ({
      from: m.index,
      to: m.index + m[0].length,
      insert: m.index === 0 || m.index + m[0].length === text.length ? '' : '<br>',
    })),
  ]
  return changes.length ? [tr, { changes, sequential: true }] : tr
})

/** Shows a search result, as browsers hide the selection while the search panel has the focus. */
const selectedMatch = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' })
const showMatch = EditorView.decorations.of((view) => {
  const { from, to } = view.state.selection.main
  return from === to || view.hasFocus ? Decoration.none : Decoration.set(selectedMatch.range(from, to))
})

/** "\|" is one character to the user. */
const deletePipe = (forward: boolean) => (view: EditorView) => {
  const { main } = view.state.selection
  if (!main.empty) return false
  const text = view.state.doc.toString()
  const starts = forward ? [main.head, main.head - 1] : [main.head - 2, main.head - 1]
  const from = starts.find((i) => i >= 0 && text.slice(i, i + 2) === '\\|')
  if (from === undefined) return false
  view.dispatch({ changes: { from, to: from + 2 }, userEvent: forward ? 'delete.forward' : 'delete.backward' })
  return true
}

/** Whether the cursor is in the first or last drawn line of the cell. */
function atEdgeLine(view: EditorView, forward: boolean) {
  const { head } = view.state.selection.main
  const cursor = view.coordsAtPos(head)
  const edge = view.coordsAtPos(forward ? view.state.doc.length : 0)
  if (!cursor || !edge) return true
  return Math.abs(cursor.top - edge.top) < (cursor.bottom - cursor.top) / 2
}

// Shortcuts of the main editor that also make sense for the text of a cell.
const SHARED_KEYS = /^(b|i|k|z|y|f|g|t|m|`|~)$/i
// Shortcuts the cell editor handles by itself.
const OWN_KEYS = /^(a|c|v|x|insert|arrow.*|home|end|backspace|delete|enter|control|shift|alt|meta)$/i

interface OpenCell extends CellPosition {
  view: EditorView
  host: HTMLElement
  wrapper: TableElement
  toolbar: HTMLElement
  /** The source of the cell in the document. */
  range: Span
}

class TableEditing {
  private open: OpenCell | null = null
  /** The cell had the focus, so a cell opened in its place gets it too. */
  private focused = false
  private syncing = false
  /** What was typed in the cell is being applied to the document. */
  private pushing = false
  private wantedX: number | null = null

  constructor(private readonly main: EditorView) {
    queueMicrotask(() => this.sync())
  }

  update() {}

  destroy() {
    const hadFocus = this.open?.view.hasFocus
    this.close()
    if (hadFocus) setTimeout(() => this.main.focus())
  }

  /** Runs after the main editor has updated the page. */
  afterUpdate(update: ViewUpdate) {
    if (this.open && update.docChanged && !this.pushing) {
      const { range } = this.open
      this.open.range = { from: update.changes.mapPos(range.from, -1), to: update.changes.mapPos(range.to, 1) }
    }
    this.sync(update.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo')))
  }

  /**
   * Opens, updates or closes the cell editor to match the selection. After undo
   * the document must stay as it is, or the next undo would only revert that.
   */
  sync(afterUndo = false) {
    if (this.syncing || !this.main.dom.isConnected) return
    this.syncing = true
    try {
      this.syncCell(afterUndo)
    } finally {
      this.syncing = false
    }
  }

  private syncCell(afterUndo = false): void {
    const { state } = this.main
    const { anchor, head } = state.selection.main
    const block = tableAround(state, head)
    if (!block || (anchor !== head && !sameCell(state, anchor, head))) return this.leave()
    const table = readTable(state.doc, block)
    // From the line of dashes, go to the header.
    const at = cellAt(table, head) ?? { row: 0, column: head === table.delimiter.line.to ? table.columns - 1 : 0 }

    if (afterUndo) while (at.row > 0 && !cellContent(state.doc, table, at)) at.row--
    if (!cellContent(state.doc, table, at)) {
      // A short row. Give it the missing cells so that there is something to edit.
      const changes = state.changes(fillRow(table, at.row))
      const filled = readTable(changes.apply(state.doc), { from: block.from, to: changes.mapPos(block.to, 1) })
      const { from } = cellContent(changes.apply(state.doc), filled, at)!
      this.main.dispatch({ changes, selection: { anchor: from }, annotations: mirrored.of(true), userEvent: 'input.table' })
      return this.syncCell()
    }
    const wrapper = this.findElement(block.from)
    const host = wrapper?.querySelector<HTMLElement>(`[data-row="${at.row}"][data-column="${at.column}"]`)
    if (!wrapper || !host) return this.leave()

    if (this.open && this.open.host !== host) this.close()
    if (this.open) {
      Object.assign(this.open, at)
      if (!this.rangeIsValid(table)) this.open.range = cellContent(state.doc, table, at)!
    } else this.mount(wrapper, host, at, cellContent(state.doc, table, at)!)
    this.pull()
    this.updateToolbar(table)
    if (this.main.hasFocus || (this.focused && this.focusIsFree())) this.open!.view.focus()
  }

  /** Nothing else, such as the search panel, has taken the focus. */
  private focusIsFree() {
    const active = this.main.root.activeElement
    if (!active || active === document.body) return true
    return this.main.contentDOM.contains(active) && !this.open!.view.hasFocus
  }

  private findElement(from: number): TableElement | undefined {
    return [...this.main.contentDOM.querySelectorAll<TableElement>('.cm-md-table')].find(
      (el) => this.main.posAtDOM(el) === from,
    )
  }

  private rangeIsValid(table: Table) {
    const { range, row, column } = this.open!
    const cell = table.rows[row]?.cells[column]
    return Boolean(cell && range.from >= cell.from && range.to <= cell.to)
  }

  /** Copies text and selection from the document into the cell editor. */
  private pull() {
    const { view, range } = this.open!
    const { state } = this.main
    const text = state.sliceDoc(range.from, range.to)
    const clamp = (pos: number) => Math.max(0, Math.min(pos - range.from, text.length))
    const { main } = state.selection
    const anchor = clamp(main.anchor)
    const head = clamp(main.head)
    const old = view.state.doc.toString()
    const current = view.state.selection.main
    if (old !== text || current.anchor !== anchor || current.head !== head) {
      view.dispatch({
        changes: old === text ? undefined : difference(old, text),
        selection: { anchor, head },
        annotations: mirrored.of(true),
      })
    }
    // The cursor may have been in the padding next to the text.
    if (main.anchor !== range.from + anchor || main.head !== range.from + head) this.pushSelection()
  }

  private pushSelection() {
    const { view, range } = this.open!
    const { anchor, head } = view.state.selection.main
    this.main.dispatch({
      selection: { anchor: range.from + anchor, head: range.from + head },
      annotations: mirrored.of(true),
    })
  }

  /** Applies what happened in the cell editor to the document. */
  private push(transactions: readonly Transaction[]) {
    const { view, range } = this.open!
    const { doc } = this.main.state
    const block = tableAround(this.main.state, range.from)
    if (!block) return
    const table = readTable(doc, block)
    const prepared = prepareCell(doc, table, this.open!)
    // Padding around existing text may already have been typed into.
    const from = range.from === range.to ? prepared.from : range.from + (table.rows[this.open!.row]!.leadingPipe ? 0 : 2)
    const text = view.state.doc.toString()
    const before = doc.sliceString(range.from, range.to)
    const specs: TransactionSpec[] = [{ changes: prepared.changes }]
    for (const tr of transactions) {
      const changes: { from: number; to: number; insert: string }[] = []
      tr.changes.iterChanges((a, b, _from, _to, insert) =>
        changes.push({ from: from + a, to: from + b, insert: insert.toString() }),
      )
      if (changes.length) specs.push({ changes, sequential: true })
    }
    const { anchor, head } = view.state.selection.main
    const last = transactions.filter((tr) => tr.docChanged).pop()
    this.open!.range = { from, to: from + text.length }
    // "\" right before "|" would escape it.
    const following = doc.sliceString(range.to, range.to + 1)
    if (before !== text && following === '|' && /(^|[^\\])(\\\\)*\\$/.test(text)) {
      specs.push({ changes: { from: from + text.length, insert: ' ' }, sequential: true })
    }
    this.pushing = true
    try {
      this.main.dispatch(...specs, {
        selection: { anchor: from + anchor, head: from + head },
        annotations: [mirrored.of(true), Transaction.userEvent.of(last?.annotation(Transaction.userEvent) ?? 'input')],
        sequential: true,
      })
    } finally {
      this.pushing = false
    }
  }

  private mount(wrapper: TableElement, host: HTMLElement, at: CellPosition, range: Span) {
    const view = new EditorView({
      state: EditorState.create({
        doc: this.main.state.sliceDoc(range.from, range.to),
        extensions: [
          editorContext.of(this.main.state.facet(editorContext)),
          nativeInput,
          Prec.highest(EditorView.domEventHandlers({ keydown: (event) => this.onShortcut(event) })),
          keymap.of([...this.keys(), ...defaultKeymap]),
          inlineMarkdown,
          previewPlugin,
          mathPeek,
          keepInCell,
          showMatch,
          EditorView.lineWrapping,
          EditorView.editorAttributes.of({ class: 'cm-live' }),
          EditorView.contentAttributes.of({ spellcheck: String(settings.spell), 'aria-label': t('table.cell') }),
          EditorView.domEventObservers({
            focus: () => void (this.focused = true),
            blur: () => this.onBlur(view),
          }),
        ],
      }),
      dispatchTransactions: (transactions, view) => {
        view.update(transactions)
        if (this.open?.view !== view || transactions.every((tr) => tr.annotation(mirrored))) return
        if (transactions.some((tr) => tr.docChanged)) this.push(transactions)
        else if (transactions.some((tr) => tr.selection)) this.pushSelection()
      },
    })
    const toolbar = this.createToolbar()
    host.replaceChildren(view.dom)
    host.classList.add('cm-md-cell-active')
    wrapper.append(toolbar)
    this.open = { ...at, view, host, wrapper, toolbar, range }
  }

  private onBlur(view: EditorView) {
    // Moving to another cell also blurs; then a different editor is open.
    setTimeout(() => {
      if (this.open?.view === view && !view.hasFocus) this.focused = false
    })
  }

  private close() {
    if (!this.open) return
    const { view, host, wrapper, toolbar } = this.open
    this.open = null
    view.destroy()
    toolbar.remove()
    host.classList.remove('cm-md-cell-active')
    wrapper.widget.drawCell(host, true)
  }

  /** The cursor is no longer in a table that is on the page. */
  private leave() {
    const refocus = this.open !== null && this.focused && (this.open.view.hasFocus || this.focusIsFree())
    this.close()
    this.focused = false
    if (refocus) this.main.focus()
  }

  // --- Moving around -------------------------------------------------------

  /** Changes the document without opening a cell yet. */
  private quietly(spec: TransactionSpec) {
    this.syncing = true
    try {
      this.main.dispatch({ ...spec, annotations: mirrored.of(true) })
    } finally {
      this.syncing = false
    }
  }

  /** Puts the cursor into a cell of the table that currently has it. */
  private select(at: CellPosition, side: 'start' | 'end'): void {
    const { state } = this.main
    const block = tableAround(state, state.selection.main.head)
    if (!block) return
    const table = readTable(state.doc, block)
    const row = table.rows[at.row]
    if (!row) return
    const content = cellContent(state.doc, table, at)
    if (!content) {
      this.quietly({ changes: fillRow(table, at.row), userEvent: 'input.table' })
      return this.select(at, side)
    }
    this.main.dispatch({
      selection: { anchor: side === 'start' ? content.from : content.to },
      annotations: mirrored.of(true),
    })
    this.reveal()
  }

  private reveal() {
    this.sync()
    const view = this.open?.view
    if (view) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head), annotations: mirrored.of(true) })
  }

  /** Opens a cell at the point that was clicked. */
  click(cell: HTMLElement, wrapper: TableElement, event: MouseEvent) {
    const block = tableAround(this.main.state, this.main.posAtDOM(wrapper))
    if (!block) return
    this.focused = true
    this.quietly({ selection: { anchor: block.from } })
    this.select(positionOf(cell), 'end')
    const view = this.open?.view
    const pos = view?.posAtCoords({ x: event.clientX, y: event.clientY }, false)
    if (view && pos !== undefined) view.dispatch({ selection: { anchor: pos } })
    view?.focus()
  }

  private table(): Table {
    return readTable(this.main.state.doc, tableAround(this.main.state, this.main.state.selection.main.head)!)
  }

  private moveSideways(step: 1 | -1, side: 'start' | 'end'): boolean {
    const { row, column } = this.open!
    const { rows, columns } = this.table()
    const index = row * columns + column + step
    if (index < 0) return this.exit(false)
    if (index >= rows.length * columns) return false
    this.select({ row: Math.floor(index / columns), column: index % columns }, side)
    return true
  }

  private moveVertically(step: 1 | -1): boolean {
    const { row, column, view } = this.open!
    if (!view.state.selection.main.empty || !atEdgeLine(view, step > 0)) return false
    const x = this.wantedX ?? view.coordsAtPos(view.state.selection.main.head)?.left ?? null
    if (row + step < 0 || row + step >= this.table().rows.length) return this.exit(step > 0)
    this.select({ row: row + step, column }, step > 0 ? 'start' : 'end')
    this.moveToX(x, step > 0)
    return true
  }

  private moveToX(x: number | null, top: boolean) {
    const view = this.open?.view
    const line = view?.coordsAtPos(top ? 0 : view.state.doc.length)
    if (!view || !line || x === null) return
    view.dispatch({ selection: { anchor: view.posAtCoords({ x, y: (line.top + line.bottom) / 2 }, false) } })
    this.wantedX = x
  }

  /** Leaves the table. Adds a line when the document starts or ends with it. */
  private exit(down: boolean): boolean {
    const { state } = this.main
    const block = tableAround(state, state.selection.main.head)!
    if (down) {
      const last = block.to === state.doc.length
      this.main.dispatch({
        changes: last ? { from: block.to, insert: '\n' } : undefined,
        selection: { anchor: block.to + 1 },
        scrollIntoView: true,
        userEvent: last ? 'input' : 'select',
      })
    } else {
      const first = block.from === 0
      this.main.dispatch({
        changes: first ? { from: 0, insert: '\n' } : undefined,
        selection: { anchor: first ? 0 : block.from - 1 },
        scrollIntoView: true,
        userEvent: first ? 'input' : 'select',
      })
    }
    return true
  }

  /** Enters a table from the line next to it. */
  enter(block: Span, down: boolean) {
    const x = this.main.coordsAtPos(this.main.state.selection.main.head)?.left ?? null
    const table = readTable(this.main.state.doc, block)
    const row = down ? 0 : table.rows.length - 1
    const cells = this.findElement(block.from)?.querySelectorAll<HTMLElement>(`[data-row="${row}"]`) ?? []
    let column = x === null ? 0 : [...cells].findIndex((cell) => x < cell.getBoundingClientRect().right)
    if (column < 0) column = table.columns - 1
    this.quietly({ selection: { anchor: block.from }, scrollIntoView: true })
    this.select({ row, column }, down ? 'start' : 'end')
    this.moveToX(x, down)
  }

  private keys() {
    const always = (run: () => void) => () => {
      run()
      return true
    }
    const atEnd = (view: EditorView) =>
      view.state.selection.main.empty && view.state.selection.main.head === view.state.doc.length
    const atStart = (view: EditorView) => view.state.selection.main.empty && view.state.selection.main.head === 0
    const nextRow = always(() => {
      const { row, column } = this.open!
      if (row === this.table().rows.length - 1) this.edit(addRow)
      else this.select({ row: row + 1, column }, 'end')
    })
    return [
      {
        key: 'Tab',
        run: always(() => this.moveSideways(1, 'end') || this.edit((doc, table, at) => ({ ...addRow(doc, table, at), target: { row: at.row + 1, column: 0 } }))),
        shift: always(() => {
          const { row, column } = this.open!
          if (row || column) this.moveSideways(-1, 'end')
        }),
      },
      {
        key: 'Enter',
        run: nextRow,
        shift: (view: EditorView) => {
          view.dispatch(view.state.replaceSelection('<br>'), { userEvent: 'input' })
          return true
        },
      },
      { key: 'Mod-Enter', run: always(() => this.edit(addRow)) },
      { key: 'ArrowDown', run: () => this.moveVertically(1) },
      { key: 'ArrowUp', run: () => this.moveVertically(-1) },
      { key: 'ArrowRight', run: (view: EditorView) => atEnd(view) && (this.moveSideways(1, 'start') || this.exit(true)) },
      { key: 'ArrowLeft', run: (view: EditorView) => atStart(view) && this.moveSideways(-1, 'end') },
      { key: 'Backspace', run: deletePipe(false) },
      { key: 'Delete', run: deletePipe(true) },
      {
        key: 'Mod-a',
        // The second time selects the whole document.
        run: (view: EditorView) => {
          const { from, to } = view.state.selection.main
          if (from !== 0 || to !== view.state.doc.length) return false
          this.main.dispatch({ selection: { anchor: 0, head: this.main.state.doc.length }, userEvent: 'select' })
          return true
        },
      },
    ]
  }

  private onShortcut(event: KeyboardEvent): boolean {
    if (!/^Arrow(Up|Down)$/.test(event.key)) this.wantedX = null
    const ctrl = event.ctrlKey || event.metaKey
    // These move through the whole document.
    if (/^Page(Up|Down)$/.test(event.key) || (ctrl && /^(Home|End)$/.test(event.key))) {
      return runScopeHandlers(this.main, event, 'editor')
    }
    // Ctrl and Alt together type characters on some keyboards.
    if (ctrl === event.altKey || OWN_KEYS.test(event.key)) return false
    if (SHARED_KEYS.test(event.key) || event.code === 'Digit5' && event.altKey) runScopeHandlers(this.main, event, 'editor')
    // Anything else, such as Ctrl+1 for headings, does not apply to cells.
    return true
  }

  // --- Changing the table ----------------------------------------------------

  private edit(command: (doc: EditorState['doc'], table: Table, at: CellPosition) => TableEdit | null) {
    const { state } = this.main
    const edit = this.open && command(state.doc, this.table(), this.open)
    if (!edit) return
    this.focused = true
    const changes = state.changes(edit.changes)
    const from = changes.mapPos(tableAround(state, state.selection.main.head)!.from, -1)
    this.quietly({ changes, selection: { anchor: from }, userEvent: 'input.table' })
    if (edit.target) this.select(edit.target, 'end')
    else {
      this.leave()
      this.main.focus()
    }
  }

  private createToolbar() {
    const toolbar = document.createElement('div')
    toolbar.className = 'cm-md-table-tools'
    const button = (label: string, title: string, run: () => void, name = '') => {
      const el = toolbar.appendChild(document.createElement('button'))
      el.type = 'button'
      el.tabIndex = -1
      el.textContent = label
      el.title = title
      el.dataset.tool = name
      // Keeps the focus in the cell.
      el.addEventListener('mousedown', (event) => event.preventDefault())
      el.addEventListener('click', run)
    }
    const align = (value: Align) => () =>
      this.edit((doc, table, at) => setAlign(doc, table, at, readAlign(doc, table, at.column) === value ? '' : value))
    button(t('table.addRow'), t('table.addRowHint'), () => this.edit(addRow))
    button(t('table.addColumn'), t('table.addColumnHint'), () => this.edit((_doc, table, at) => addColumn(table, at)))
    button(t('table.removeRow'), t('table.removeRowHint'), () => this.edit((_doc, table, at) => removeRow(table, at)), 'remove-row')
    button(t('table.removeColumn'), t('table.removeColumnHint'), () => this.edit((_doc, table, at) => removeColumn(table, at)))
    button(t('table.left'), t('table.leftHint'), align('left'), 'left')
    button(t('table.center'), t('table.centerHint'), align('center'), 'center')
    button(t('table.right'), t('table.rightHint'), align('right'), 'right')
    button(t('table.remove'), t('table.removeHint'), () => this.edit((_doc, table) => removeTable(table)))
    return toolbar
  }

  private updateToolbar(table: Table) {
    const { toolbar, row, column } = this.open!
    const align = readAlign(this.main.state.doc, table, column)
    for (const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      const { tool } = button.dataset
      if (tool === 'remove-row') button.disabled = row === 0
      else if (tool) button.setAttribute('aria-pressed', String(tool === align))
    }
  }
}

/** One replacement that turns `old` into `text`. */
function difference(old: string, text: string) {
  let start = 0
  while (start < old.length && start < text.length && old[start] === text[start]) start++
  let end = 0
  while (end < old.length - start && end < text.length - start && old[old.length - 1 - end] === text[text.length - 1 - end]) end++
  return { from: start, to: old.length - end, insert: text.slice(start, text.length - end) }
}

function sameCell(state: EditorState, a: number, b: number): boolean {
  const block = tableAround(state, a)
  if (!block || block !== tableAround(state, b)) return false
  const table = readTable(state.doc, block)
  const [x, y] = [cellAt(table, a), cellAt(table, b)]
  return x !== null && y !== null && x.row === y.row && x.column === y.column
}

// --- The main editor ---------------------------------------------------------

/** With nothing but tables selected, browsers see no editable text and ignore typing. */
function typedWithoutTarget(event: KeyboardEvent, view: EditorView): boolean {
  if (view.state.selection.main.empty || event.isComposing || event.key.length !== 1) return false
  if (event.ctrlKey !== event.altKey || event.metaKey) return false
  return !view.contentDOM.querySelector(':scope > .cm-line')
}

const tableEditing = ViewPlugin.fromClass(TableEditing, {
  eventHandlers: {
    keydown(event, view) {
      if (typedWithoutTarget(event, view)) {
        view.dispatch(view.state.replaceSelection(event.key), { userEvent: 'input.type', scrollIntoView: true })
        return true
      }
      // Only happens while the table with the cursor is scrolled out of view.
      const { main } = view.state.selection
      if (!tableAround(view.state, main.head) || (!main.empty && !sameCell(view.state, main.anchor, main.head))) return false
      if (/^(Control|Shift|Alt|Meta)$/.test(event.key) || event.ctrlKey || event.metaKey) return false
      view.dispatch({ effects: EditorView.scrollIntoView(main.head, { y: 'center' }) })
      this.sync()
      return true
    },
    beforeinput(event, view) {
      const { main } = view.state.selection
      if (!main.empty || !tableAround(view.state, main.head)) return false
      event.preventDefault()
      this.sync()
      return true
    },
  },
  eventObservers: {
    focus() {
      queueMicrotask(() => this.sync())
    },
  },
})

/** The drawn table handles its own mouse events, the editor ignores them. */
const clicks = ViewPlugin.define((view) => {
  const onMouseDown = (event: MouseEvent) => {
    const target = event.target as HTMLElement
    const wrapper = target.closest?.('.cm-md-table') as TableElement | null
    if (!wrapper || event.button !== 0 || target.closest('.cm-md-cell-active, .cm-md-table-tools')) return
    const link = target.closest<HTMLElement>('[data-url]')
    if (link && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      view.state.facet(editorContext).openLink(link.dataset.url!)
      return
    }
    const cell = target.closest<HTMLElement>('[data-column]')
    if (cell) {
      event.preventDefault()
      view.plugin(tableEditing)?.click(cell, wrapper, event)
    }
  }
  const onLoad = (event: Event) => {
    if ((event.target as HTMLElement).closest?.('.cm-md-table')) view.requestMeasure()
  }
  view.contentDOM.addEventListener('mousedown', onMouseDown)
  view.contentDOM.addEventListener('load', onLoad, true)
  return {
    destroy() {
      view.contentDOM.removeEventListener('mousedown', onMouseDown)
      view.contentDOM.removeEventListener('load', onLoad, true)
    },
  }
})

/** Lets the arrow keys walk into a table instead of jumping over it. */
const enterWithArrow = (down: boolean) => (view: EditorView) => {
  const { state } = view
  const range = state.selection.main
  if (!range.empty) return false
  const line = state.doc.lineAt(range.head)
  const block = tableAround(state, down ? line.to + 1 : line.from - 1)
  if (!block || tableAround(state, range.head)) return false
  const next = view.moveVertically(range, down)
  if (next.head !== range.head && next.head >= line.from && next.head <= line.to) return false
  view.plugin(tableEditing)?.enter(block, down)
  return true
}

/** Deleting towards a table moves into it instead of merging text with it. */
const deleteTowards = (forward: boolean) => (view: EditorView) => {
  const { state } = view
  const range = state.selection.main
  if (!range.empty) return false
  const line = state.doc.lineAt(range.head)
  if (range.head !== (forward ? line.to : line.from)) return false
  let edge = forward ? line.to + 1 : line.from - 1
  if (!forward && line.text && edge > 0 && !tableAround(state, edge)) {
    // The blank line in between has to stay.
    const above = state.doc.lineAt(edge)
    if (!above.text.trim()) edge = above.from - 1
  }
  if (edge < 0 || edge > state.doc.length) return false
  const block = tableAround(state, edge)
  if (!block) return false
  // An empty line above a table can simply go away.
  if (forward && !line.text) return false
  view.dispatch({ selection: { anchor: forward ? block.from : block.to }, scrollIntoView: true, userEvent: 'select' })
  return true
}

/**
 * Text directly below a table would become a row of it, and text in front of
 * it would destroy the header. Adds the missing line breaks.
 */
const keepTablesApart = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(mirrored) || tr.isUserEvent('input.type.compose')) return tr
  if (!tr.isUserEvent('input') && !tr.isUserEvent('delete') && !tr.isUserEvent('move')) return tr
  const { doc } = tr.startState
  const next = tr.newDoc
  const changes: { from: number; insert: string }[] = []
  // Where the text of an input method goes, after it has replaced a selection.
  const target = tr.isUserEvent('delete.selection.compose') ? tr.newSelection.main.head : -1
  let cursor = target
  const isBlank = (line: { text: string }) => !line.text.trim()
  for (const table of tr.startState.field(tableField).tables) {
    if (!tr.changes.touchesRange(Math.max(0, table.from - 2), Math.min(doc.length, table.to + 2))) continue
    const from = tr.changes.mapPos(table.from, 1)
    const to = tr.changes.mapPos(table.to, -1)
    if (from >= to) continue
    const first = next.lineAt(from)
    const last = next.lineAt(to)
    if (first.from !== from || from === target) changes.push({ from, insert: '\n\n' })
    else if (first.number > 1) {
      const wasSeparate = table.from === 0 || isBlank(doc.lineAt(table.from - 1))
      if (wasSeparate && !isBlank(next.line(first.number - 1))) changes.push({ from, insert: '\n' })
    }
    if (last.to !== to || to === target) {
      changes.push({ from: to, insert: '\n\n' })
      if (to === target) cursor = to + 2
    } else if (last.number < next.lines) {
      const below = next.line(last.number + 1)
      const wasSeparate = table.to === doc.length || isBlank(doc.lineAt(table.to + 1))
      // Starting a line with "|" is how one writes another row.
      if (wasSeparate && !isBlank(below) && !below.text.trimStart().startsWith('|')) changes.push({ from: to, insert: '\n' })
    }
  }
  if (!changes.length) return tr
  const before = changes.filter((c) => c.from < target).reduce((sum, c) => sum + c.insert.length, 0)
  return [tr, { changes, sequential: true, selection: target < 0 ? undefined : { anchor: cursor + before } }]
})

/** The same for input methods, where the text must not move once composing has started. */
function separateFromTable(view: EditorView) {
  const { state } = view
  const line = state.doc.lineAt(state.selection.main.head)
  const block = line.from > 0 && !line.text.trim() ? tableAround(state, line.from - 1) : null
  if (block) view.dispatch({ changes: { from: block.to, insert: '\n' }, userEvent: 'input' })
  const here = view.state.doc.lineAt(view.state.selection.main.head)
  if (!here.text.trim() && here.to < view.state.doc.length && tableAround(view.state, here.to + 1)) {
    view.dispatch({ changes: { from: here.to, insert: '\n' }, userEvent: 'input' })
  }
}

const composing = EditorView.domEventHandlers({
  keydown(event, view) {
    if (startsComposing(event)) separateFromTable(view)
    return false
  },
  compositionstart(_event, view) {
    separateFromTable(view)
    return false
  },
})

const drawnAround = (state: EditorState, pos: number): Span | null => tableAround(state, pos) ?? drawnBlockAt(state, pos)

/**
 * A selection contains a table, drawn formula or diagram completely or not at
 * all, unless it is within one cell. It also never starts or ends right at the
 * edge of one that it does not contain, because text cannot be put there.
 */
const selectWholeTables = EditorState.transactionFilter.of((tr) => {
  const range = tr.newSelection.main
  if (!tr.selection || tr.docChanged || range.empty || !tr.isUserEvent('select')) return tr
  const state = tr.startState
  if (sameCell(state, range.anchor, range.head)) return tr
  // A search result inside a formula or diagram, which opens it.
  const block = drawnBlockAt(state, range.anchor)
  if (block && block === drawnBlockAt(state, range.head)) return tr
  const down = range.head > state.selection.main.head
  let { anchor, head } = range

  const atAnchor = drawnAround(state, range.anchor)
  if (atAnchor) {
    if (anchor === atAnchor.to && head > anchor) anchor++
    else if (anchor === atAnchor.from && head < anchor) anchor--
    else anchor = anchor <= head ? atAnchor.from : atAnchor.to
  }
  const atHead = drawnAround(state, range.head)
  if (atHead) {
    if (range.anchor > atHead.to) head = !down || head === atHead.from ? atHead.from : atHead.to + 1
    else if (range.anchor < atHead.from) head = down || head === atHead.to ? atHead.to : atHead.from - 1
    else head = down ? atHead.to : atHead.from
  }
  if (anchor === range.anchor && head === range.head) return tr
  const selection: SelectionRange = EditorSelection.range(anchor, head)
  return [tr, { selection, sequential: true }]
})

export const tables: Extension = [
  tableField,
  tableEditing,
  clicks,
  composing,
  keepTablesApart,
  selectWholeTables,
  EditorView.updateListener.of((update) => update.view.plugin(tableEditing)?.afterUpdate(update)),
  Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: enterWithArrow(true) },
      { key: 'ArrowUp', run: enterWithArrow(false) },
      { key: 'Backspace', run: deleteTowards(false) },
      { key: 'Delete', run: deleteTowards(true) },
    ]),
  ),
]
