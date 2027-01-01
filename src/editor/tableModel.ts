/** Reads the source of a table and works out the changes for editing it. */
import type { ChangeSpec, Line, Text } from '@codemirror/state'

export interface Span {
  from: number
  to: number
}

export interface Row {
  line: Line
  /** Position after the indentation. */
  start: number
  /** Position after the last character that is not white space. */
  end: number
  /** Everything between two "|", including the padding. */
  cells: Span[]
  leadingPipe: boolean
  trailingPipe: boolean
}

export interface Table extends Span {
  /** The header followed by the body. */
  rows: Row[]
  delimiter: Row
  columns: number
}

export type Align = '' | 'left' | 'center' | 'right'

export interface CellPosition {
  row: number
  column: number
}

/** Positions of every "|" that separates cells, so not "\|". */
export function barePipes(text: string): number[] {
  const found: number[] = []
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    if (!escaped && text[i] === '|') found.push(i)
    escaped = !escaped && text[i] === '\\'
  }
  return found
}

export function readRow(line: Line): Row {
  const { text, from } = line
  const start = text.length - text.trimStart().length
  const end = Math.max(start, text.trimEnd().length)
  const pipes = barePipes(text)
  const leadingPipe = pipes[0] === start
  const trailingPipe = pipes.length > 0 && pipes[pipes.length - 1] === end - 1
  const cells: Span[] = []
  let cellStart = leadingPipe ? start + 1 : start
  for (const pipe of leadingPipe ? pipes.slice(1) : pipes) {
    cells.push({ from: from + cellStart, to: from + pipe })
    cellStart = pipe + 1
  }
  if (!trailingPipe && cellStart < end) cells.push({ from: from + cellStart, to: from + end })
  return { line, start: from + start, end: from + end, cells, leadingPipe, trailingPipe }
}

export function readTable(doc: Text, { from, to }: Span): Table {
  const rows: Row[] = []
  const first = doc.lineAt(from).number
  const last = doc.lineAt(to).number
  for (let n = first; n <= last; n++) if (n !== first + 1) rows.push(readRow(doc.line(n)))
  const delimiter = readRow(doc.line(first + 1))
  return { from, to, rows, delimiter, columns: delimiter.cells.length }
}

/** The text of a cell without padding. In an empty cell, where the text would go. */
export function cellContent(doc: Text, table: Table, { row, column }: CellPosition): Span | null {
  const cell = table.rows[row]?.cells[column]
  if (!cell) return null
  const text = doc.sliceString(cell.from, cell.to)
  if (!text.trim()) {
    const at = Math.min(cell.from + 1, cell.to)
    return { from: at, to: at }
  }
  return {
    from: cell.from + text.length - text.trimStart().length,
    to: cell.from + text.trimEnd().length,
  }
}

/** The cell at a position, or `null` on the line with the dashes. */
export function cellAt(table: Table, pos: number): CellPosition | null {
  const row = table.rows.findIndex((r) => pos >= r.line.from && pos <= r.line.to)
  if (row < 0) return null
  const { cells } = table.rows[row]!
  let column = cells.findIndex((c) => pos <= c.to)
  if (column < 0) column = cells.length - 1
  return { row, column: Math.max(0, Math.min(column, table.columns - 1)) }
}

export function readAlign(doc: Text, table: Table, column: number): Align {
  const cell = table.delimiter.cells[column]
  const text = cell ? doc.sliceString(cell.from, cell.to).trim() : ''
  const left = text.startsWith(':')
  const right = text.endsWith(':')
  return left && right ? 'center' : right ? 'right' : left ? 'left' : ''
}

/** Makes sure the row starts and ends with "|", so that no cell can break the table. */
function closeRow(row: Row): ChangeSpec[] {
  const changes: ChangeSpec[] = []
  if (!row.leadingPipe) changes.push({ from: row.start, insert: '| ' })
  if (!row.trailingPipe) changes.push({ from: row.end, insert: ' |' })
  return changes
}

/** Rows may have fewer cells than the header. Adds the ones that are missing. */
export function fillRow(table: Table, row: number): ChangeSpec[] {
  const target = table.rows[row]!
  const missing = Math.max(0, table.columns - target.cells.length)
  return [...closeRow(target), { from: target.end, insert: '  |'.repeat(missing) }]
}

/**
 * What has to change around a cell before text can be put into it, and where
 * its text starts afterwards.
 */
export function prepareCell(doc: Text, table: Table, at: CellPosition): { changes: ChangeSpec[]; from: number } {
  const row = table.rows[at.row]!
  const cell = row.cells[at.column]!
  const content = cellContent(doc, table, at)!
  const changes: ChangeSpec[] = []
  let { from } = content
  if (!row.leadingPipe) {
    changes.push({ from: row.start, insert: '| ' })
    from += 2
  }
  if (content.from === content.to) {
    if (content.from === cell.from) {
      changes.push({ from: cell.from, insert: '  ' })
      from += 1
    } else if (content.from === cell.to) changes.push({ from: cell.to, insert: ' ' })
  }
  if (!row.trailingPipe) changes.push({ from: row.end, insert: ' |' })
  return { changes, from }
}

export interface TableEdit {
  changes: ChangeSpec[]
  /** Cell to go to afterwards, or `null` when the table is gone. */
  target: CellPosition | null
}

export function addRow(doc: Text, table: Table, { row, column }: CellPosition): TableEdit {
  const after = row === 0 ? table.delimiter : table.rows[row]!
  const indent = doc.sliceString(after.line.from, after.start)
  return {
    changes: [{ from: after.line.to, insert: `\n${indent}|${'  |'.repeat(table.columns)}` }],
    target: { row: row + 1, column },
  }
}

/** The header cannot be removed on its own. */
export function removeRow(table: Table, { row, column }: CellPosition): TableEdit | null {
  const target = table.rows[row]
  if (row === 0 || !target) return null
  return {
    changes: [{ from: target.line.from - 1, to: target.line.to }],
    target: { row: Math.min(row, table.rows.length - 2), column },
  }
}

export function addColumn(table: Table, { row, column }: CellPosition): TableEdit {
  const changes: ChangeSpec[] = []
  for (const r of [table.delimiter, ...table.rows]) {
    const cell = r.cells[column]
    if (!cell) continue
    if (!r.leadingPipe) changes.push({ from: r.start, insert: '| ' })
    changes.push({ from: cell.to, insert: r === table.delimiter ? '| --- ' : '|  ' })
    if (!r.trailingPipe) changes.push({ from: r.end, insert: '|' })
  }
  return { changes, target: { row, column: column + 1 } }
}

export function removeColumn(table: Table, { row, column }: CellPosition): TableEdit {
  if (table.columns === 1) return removeTable(table)
  const changes: ChangeSpec[] = []
  for (const r of [table.delimiter, ...table.rows]) {
    const cell = r.cells[column]
    changes.push(...closeRow(r))
    if (!cell) continue
    const ownsNextPipe = column === 0 && !r.leadingPipe
    if (ownsNextPipe) changes.push({ from: cell.from, to: Math.min(cell.to + 1, r.line.to) })
    else changes.push({ from: cell.from - 1, to: cell.to })
  }
  return { changes, target: { row, column: Math.max(0, Math.min(column, table.columns - 2)) } }
}

export function removeTable(table: Table): TableEdit {
  return { changes: [{ from: table.from, to: table.to }], target: null }
}

export function setAlign(doc: Text, table: Table, at: CellPosition, align: Align): TableEdit {
  const cell = table.delimiter.cells[at.column]!
  const source = doc.sliceString(cell.from, cell.to)
  const text = source.trim()
  const size = Math.max(3, text.length)
  const dashes = {
    '': '-'.repeat(size),
    left: `:${'-'.repeat(size - 1)}`,
    center: `:${'-'.repeat(size - 2)}:`,
    right: `${'-'.repeat(size - 1)}:`,
  }[align]
  const from = cell.from + source.indexOf(text)
  return { changes: [{ from, to: from + text.length, insert: dashes }], target: at }
}
