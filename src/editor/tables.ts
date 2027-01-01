/** Draws tables as real tables. Editing them is in tableEditing.ts. */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range, StateField, type Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { IterMode, type SyntaxNode } from '@lezer/common'
import { t } from '../i18n'
import { editorContext } from './context'
import { drawMath, inlineSource } from './math'
import { frontmatterEnd, linkTarget } from './structure'
import { type CellPosition, cellContent, readAlign, readTable, type Span, type Table } from './tableModel'

export interface TableBlock extends Span {
  node: SyntaxNode
}

// Blocks that cannot contain a table, so there is no need to look inside.
const SKIP = /^(Paragraph|FencedCode|CodeBlock|HTMLBlock|CommentBlock|ATXHeading\d|SetextHeading\d|LinkReference|Task|BlockMath)$/

function findTables(state: EditorState): TableBlock[] {
  const tables: TableBlock[] = []
  const start = frontmatterEnd(state.doc)
  syntaxTree(state).iterate({
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (SKIP.test(node.name)) return false
      if (node.name !== 'Table') return
      const first = state.doc.lineAt(node.from)
      const last = state.doc.lineAt(node.to)
      const standsAlone = !state.sliceDoc(first.from, node.from).trim()
      if (node.from >= start && standsAlone) tables.push({ from: first.from, to: last.to, node: node.node })
      return false
    },
  })
  return tables
}

/** Renders the inline Markdown inside `node` into `out`. */
export function renderInline(state: EditorState, node: SyntaxNode, out: Node) {
  const text = (from: number, to: number) => {
    if (to > from) out.appendChild(document.createTextNode(state.sliceDoc(from, to)))
  }
  const wrap = (tag: string, child: SyntaxNode) => {
    const el = document.createElement(tag)
    renderInline(state, child, el)
    out.appendChild(el)
    return el
  }
  let pos = node.from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    text(pos, child.from)
    pos = child.to
    const raw = state.sliceDoc(child.from, child.to)
    switch (child.name) {
      case 'StrongEmphasis':
        wrap('strong', child)
        break
      case 'Emphasis':
        wrap('em', child)
        break
      case 'Strikethrough':
        wrap('del', child)
        break
      case 'InlineCode': {
        const el = document.createElement('code')
        el.textContent = raw.replace(/^`+|`+$/g, '').replace(/\\\|/g, '|').trim()
        out.appendChild(el)
        break
      }
      case 'InlineMath': {
        const el = document.createElement('span')
        el.className = 'cm-md-math'
        const { source, display } = inlineSource(state, child)
        const problem = drawMath(source.replace(/\\\|/g, '|'), el, display)
        if (problem) {
          el.classList.add('cm-md-math-wrong')
          el.textContent = source
          el.title = problem
        }
        out.appendChild(el)
        break
      }
      case 'Escape':
        out.appendChild(document.createTextNode(raw.slice(1)))
        break
      case 'Link':
      case 'Autolink':
      case 'URL': {
        const target = linkTarget(state, child)
        if (target === null) {
          text(child.from, child.to)
          break
        }
        const el = document.createElement('span')
        el.className = 'cm-md-link'
        el.dataset.url = target
        el.title = t('link.title', { url: target })
        if (child.name === 'URL') el.textContent = raw
        else if (child.name === 'Autolink') el.textContent = raw.slice(1, -1)
        else renderInline(state, child, el)
        out.appendChild(el)
        break
      }
      case 'Image': {
        const target = linkTarget(state, child)
        if (target === null) {
          text(child.from, child.to)
          break
        }
        const img = document.createElement('img')
        img.src = state.facet(editorContext).resolveImage(target)
        img.alt = raw
        out.appendChild(img)
        break
      }
      case 'HTMLTag':
        if (/^<br\s*\/?>$/i.test(raw)) out.appendChild(document.createElement('br'))
        else text(child.from, child.to)
        break
      case 'EmphasisMark':
      case 'StrikethroughMark':
      case 'LinkMark':
      case 'LinkTitle':
        break
      default:
        text(child.from, child.to)
    }
    // The destination of a link is not part of its text.
    if (node.name === 'Link' && child.name === 'LinkMark' && state.sliceDoc(child.from, child.to) === ']') {
      pos = node.to
      break
    }
  }
  text(pos, node.to)
}

/** Node with the inline Markdown of a cell, if it has any text. */
function cellNode(block: TableBlock, at: number): SyntaxNode | null {
  let node: SyntaxNode | null = block.node.cursor().node.resolve(at, 1)
  while (node && node.name !== 'TableCell') node = node.parent
  return node
}

/** The element with the table, and what it currently shows. */
export interface TableElement extends HTMLElement {
  widget: TableWidget
}

export class TableWidget extends WidgetType {
  private table: Table | null = null

  constructor(
    readonly source: string,
    readonly state: EditorState,
    readonly block: TableBlock,
  ) {
    super()
  }

  get model(): Table {
    return (this.table ??= readTable(this.state.doc, this.block))
  }

  override eq(other: TableWidget) {
    return other.source === this.source && other.state.facet(editorContext) === this.state.facet(editorContext)
  }

  override get estimatedHeight() {
    return this.source.split('\n').length * 38
  }

  override toDOM(): HTMLElement {
    const wrapper = document.createElement('div') as unknown as TableElement
    wrapper.className = 'cm-md-table'
    const scroller = wrapper.appendChild(document.createElement('div'))
    scroller.className = 'cm-md-table-scroll'
    scroller.appendChild(document.createElement('table'))
    wrapper.widget = this
    this.build(wrapper)
    return wrapper
  }

  /** Keeps the elements while cells are edited, so that the cell editor survives. */
  override updateDOM(dom: HTMLElement): boolean {
    const wrapper = dom as TableElement
    const before = wrapper.widget.model
    const contextChanged = wrapper.widget.state.facet(editorContext) !== this.state.facet(editorContext)
    wrapper.widget = this
    if (before.columns !== this.model.columns || before.rows.length !== this.model.rows.length) this.build(wrapper)
    else {
      for (const cell of wrapper.querySelectorAll<HTMLElement>('[data-column]')) this.drawCell(cell, contextChanged)
    }
    return true
  }

  private build(wrapper: HTMLElement) {
    const head = document.createElement('thead')
    const body = document.createElement('tbody')
    this.model.rows.forEach((_, row) => {
      const tr = (row ? body : head).appendChild(document.createElement('tr'))
      for (let column = 0; column < this.model.columns; column++) {
        const cell = tr.appendChild(document.createElement(row ? 'td' : 'th'))
        cell.dataset.row = String(row)
        cell.dataset.column = String(column)
        this.drawCell(cell, true)
      }
    })
    wrapper.querySelector('table')!.replaceChildren(head, body)
  }

  /** Cells that contain an editor only get their alignment updated. */
  drawCell(cell: HTMLElement, force = false) {
    const { doc } = this.state
    const at = positionOf(cell)
    cell.style.textAlign = readAlign(doc, this.model, at.column)
    if (cell.classList.contains('cm-md-cell-active')) return
    const content = cellContent(doc, this.model, at)
    const source = content ? doc.sliceString(content.from, content.to) : ''
    if (!force && cell.dataset.source === source) return
    cell.dataset.source = source
    cell.replaceChildren()
    const node = source ? cellNode(this.block, content!.from) : null
    if (node) renderInline(this.state, node, cell)
    else cell.textContent = source
  }

  override ignoreEvent() {
    return true
  }
}

export const positionOf = (cell: HTMLElement): CellPosition => ({
  row: Number(cell.dataset.row),
  column: Number(cell.dataset.column),
})

interface TableState {
  tables: TableBlock[]
  /** Start of the table that is shown as source, or -1. */
  raw: number
  decorations: DecorationSet
}

/** The table with the cursor in its line of dashes, or -1. */
function tableAtDashes(state: EditorState, tables: TableBlock[]): number {
  const { empty, head } = state.selection.main
  const table = empty && tables.find((t) => head >= t.from && head <= t.to)
  return table && state.doc.lineAt(head).number === state.doc.lineAt(table.from).number + 1 ? table.from : -1
}

/** Whoever types the line of dashes sees the source until the cursor leaves that line. */
function nextRaw(tr: Transaction, before: number, tables: TableBlock[]): number {
  const table = tableAtDashes(tr.state, tables)
  if (table < 0 || (before >= 0 && tr.changes.mapPos(before) === table)) return table
  const typing = tr.docChanged && (tr.isUserEvent('input.type') || tr.isUserEvent('delete') || tr.isUserEvent('input.paste'))
  return typing ? table : -1
}

function decorate(state: EditorState, tables: TableBlock[], raw: number): DecorationSet {
  const ranges: Range<Decoration>[] = []
  for (const table of tables) {
    if (table.from === raw) continue
    const widget = new TableWidget(state.sliceDoc(table.from, table.to), state, table)
    ranges.push(Decoration.replace({ widget, block: true }).range(table.from, table.to))
  }
  return Decoration.set(ranges)
}

export const tableField = StateField.define<TableState>({
  create(state) {
    const tables = findTables(state)
    const raw = tableAtDashes(state, tables)
    return { tables, raw, decorations: decorate(state, tables, raw) }
  },
  update(value, tr) {
    const redraw =
      tr.docChanged ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
      tr.startState.facet(editorContext) !== tr.state.facet(editorContext)
    const tables = redraw ? findTables(tr.state) : value.tables
    const raw = redraw || tr.selection ? nextRaw(tr, value.raw, tables) : value.raw
    if (!redraw && raw === value.raw) return value
    return { tables, raw, decorations: decorate(tr.state, tables, raw) }
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
})

/** The drawn table around a position, including both of its ends. */
export function tableAround(state: EditorState, pos: number): TableBlock | null {
  const field = state.field(tableField, false)
  const table = field?.tables.find((t) => pos >= t.from && pos <= t.to)
  return table && table.from !== field!.raw ? table : null
}
