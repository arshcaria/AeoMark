import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { type ChangeSpec, EditorSelection, type EditorState, type Line, type StateCommand } from '@codemirror/state'
import type { KeyBinding } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { t } from '../i18n'
import { linePrefix, type Marker } from './structure'
import { readRow } from './tableModel'

type InlineKind = 'StrongEmphasis' | 'Emphasis' | 'Strikethrough' | 'InlineCode'
const INLINE_SYNTAX: Record<InlineKind, string> = {
  StrongEmphasis: '**',
  Emphasis: '*',
  Strikethrough: '~~',
  InlineCode: '`',
}

function enclosing(state: EditorState, from: number, to: number, name: string): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(from, side); n; n = n.parent) {
      if (n.name === name && n.from <= from && n.to >= to) return n
    }
  }
  return null
}

/** Adds or removes emphasis, strikethrough or code around the selection. */
export const toggleInline =
  (kind: InlineKind): StateCommand =>
  ({ state, dispatch }) => {
    const syntax = INLINE_SYNTAX[kind]
    const size = syntax.length
    const spec = state.changeByRange((range) => {
      const node = enclosing(state, range.from, range.to, kind)
      if (node?.firstChild && node.lastChild) {
        const changes = [
          { from: node.firstChild.from, to: node.firstChild.to },
          { from: node.lastChild.from, to: node.lastChild.to },
        ]
        const set = state.changes(changes)
        return { changes, range: EditorSelection.range(set.mapPos(range.anchor), set.mapPos(range.head)) }
      }
      if (range.empty) {
        return { changes: { from: range.from, insert: syntax + syntax }, range: EditorSelection.cursor(range.from + size) }
      }
      const changes: ChangeSpec[] = []
      let first = -1
      let last = -1
      const lastLine = state.doc.lineAt(range.to).number
      const multiline = state.doc.lineAt(range.from).number !== lastLine
      for (let n = state.doc.lineAt(range.from).number; n <= lastLine; n++) {
        const line = state.doc.line(n)
        if (multiline && inTable(state, line)) continue
        let from = Math.max(range.from, linePrefix(state, line).to)
        let to = Math.min(range.to, line.to)
        const text = state.sliceDoc(from, Math.max(from, to))
        if (!text.trim()) continue
        from += text.length - text.trimStart().length
        to -= text.length - text.trimEnd().length
        changes.push({ from, insert: syntax }, { from: to, insert: syntax })
        if (first < 0) first = from
        last = to
      }
      if (!changes.length) return { range }
      const set = state.changes(changes)
      return { changes, range: EditorSelection.range(set.mapPos(first, 1), set.mapPos(last, -1)) }
    })
    dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input.format' }))
    return true
  }

export const insertLink: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  const text = state.sliceDoc(range.from, range.to)
  if (text.includes('\n')) return false
  const isUrl = /^(https?:\/\/|mailto:)\S+$/.test(text)
  const insert = isUrl ? `[](${text})` : `[${text}]()`
  const cursor = range.from + (isUrl || !text ? 1 : insert.length - 1)
  dispatch(
    state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: { anchor: cursor },
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  )
  return true
}

const inTable = (state: EditorState, line: Line) => linePrefix(state, line).block?.name === 'Table'

/** Lines of tables are left out: changing their start would break the table. */
function selectedLines(state: EditorState): Line[] {
  const lines: Line[] = []
  for (const range of state.selection.ranges) {
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) {
      const line = state.doc.line(n)
      if (lines[lines.length - 1]?.number !== n && !inTable(state, line)) lines.push(line)
    }
  }
  return lines
}

function applyChanges(state: EditorState, changes: ChangeSpec[]) {
  const set = state.changes(changes)
  return state.update({ changes: set, selection: state.selection.map(set, 1), scrollIntoView: true, userEvent: 'input.format' })
}

/** Level 0 turns headings back into normal text. */
export const setHeading =
  (level: number): StateCommand =>
  ({ state, dispatch }) => {
    const changes: ChangeSpec[] = []
    const lines = selectedLines(state)
    for (const line of lines) {
      if (!line.text.trim() && lines.length > 1) continue
      const prefix = linePrefix(state, line)
      const old = prefix.markers.find((m) => m.kind === 'heading')
      const insert = level ? `${'#'.repeat(level)} ` : ''
      changes.push({ from: old ? old.from : prefix.to, to: prefix.to, insert })
    }
    dispatch(applyChanges(state, changes))
    return true
  }

export const toggleLines =
  (kind: 'quote' | 'bullet' | 'number' | 'task'): StateCommand =>
  ({ state, dispatch }) => {
    const lines = selectedLines(state)
    const filled = lines.length > 1 ? lines.filter((l) => l.text.trim()) : lines
    const prefixes = filled.map((line) => linePrefix(state, line))
    const isList = (m: Marker) => m.kind !== 'quote' && m.kind !== 'heading'
    const matches = (markers: Marker[]) => {
      const last = markers.filter((m) => m.kind !== 'heading').pop()
      return last?.kind === kind
    }
    const remove = prefixes.length > 0 && prefixes.every((p) => matches(p.markers))
    const changes = prefixes.map((prefix, i) => {
      if (kind === 'quote') {
        const quote = prefix.markers.find((m) => m.kind === 'quote')
        return remove && quote ? { from: quote.from, to: quote.end } : { from: prefix.from, insert: '> ' }
      }
      const old = prefix.markers.filter(isList)
      const text = remove ? '' : { bullet: '- ', number: `${i + 1}. `, task: '- [ ] ' }[kind]
      return old.length
        ? { from: old[0]!.from, to: old[old.length - 1]!.end, insert: text }
        : { from: prefix.to, insert: text }
    })
    dispatch(applyChanges(state, changes))
    return true
  }

/** The quotes a line is in, written as they are continued below it. */
const quotesOf = (line: Line) => {
  const text = /^(?:\s{0,3}>\s?)*/.exec(line.text)![0]
  return { text, next: text && `${text.trimEnd()} `, rest: line.text.slice(text.length).trim() }
}

function insertBlock(build: (before: string) => { text: string; cursor: number; select?: number }): StateCommand {
  return ({ state, dispatch }) => {
    let line = state.doc.lineAt(state.selection.main.head)
    // From inside a table, go below it.
    while (line.number < state.doc.lines && inTable(state, line)) {
      const next = state.doc.line(line.number + 1)
      if (!inTable(state, next)) break
      line = next
    }
    const quotes = quotesOf(line)
    const blank = !quotes.rest
    const from = blank ? line.from : line.to
    const previous = line.number > 1 ? quotesOf(state.doc.line(line.number - 1)).rest : ''
    const before = blank ? (previous ? '\n' : '') : '\n\n'
    const { text, cursor, select = 0 } = build(before)
    const next = line.number < state.doc.lines ? quotesOf(state.doc.line(line.number + 1)).rest : ''
    const quoted = (part: string) => (blank ? quotes.next : '') + part.replaceAll('\n', `\n${quotes.next}`)
    const at = from + quoted((before + text).slice(0, cursor)).length
    dispatch(
      state.update({
        changes: { from, to: blank ? line.to : from, insert: quoted(before + text + (next ? '\n' : '')) },
        selection: { anchor: at, head: at + select },
        scrollIntoView: true,
        userEvent: 'input.format',
      }),
    )
    return true
  }
}

export const insertTable = insertBlock((before) => ({
  text: `| ${[1, 2, 3].map((n) => `${t('table.column')} ${n}`).join(' | ')} |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |`,
  cursor: before.length + 2,
  select: t('table.column').length + 2,
}))

export const insertCodeBlock = insertBlock((before) => ({
  text: '```\n\n```',
  cursor: before.length + 3,
}))

const insertMathBlock = insertBlock((before) => ({ text: '$$\n\n$$', cursor: before.length + 3 }))

/** A formula block on an empty line, otherwise a formula within the text. */
export const insertMath: StateCommand = (target) => {
  const { state, dispatch } = target
  const { from, to, empty } = state.selection.main
  const line = state.doc.lineAt(from)
  if (empty && !quotesOf(line).rest) return insertMathBlock(target)
  if (to > line.to) return false
  dispatch(
    state.update({
      changes: [{ from, insert: '$' }, { from: to, insert: '$' }],
      selection: { anchor: from + 1, head: to + 1 },
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  )
  return true
}

export const insertDiagram = insertBlock((before) => ({
  text: `\`\`\`mermaid\n${t('diagram.sample')}\n\`\`\``,
  cursor: before.length + '```mermaid\n'.length + t('diagram.sample').length,
}))

/** Typing $$ and Enter completes the formula block. */
const closeMath: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  const line = state.doc.lineAt(range.head)
  const indent = /^(\s*(?:>\s?)*)\$\$$/.exec(line.text)?.[1]
  if (!range.empty || range.head !== line.to || indent === undefined) return false
  const node = enclosing(state, line.to, line.to, 'BlockMath')
  if (!node || node.getChildren('BlockMathMark').length !== 1 || state.doc.lineAt(node.from).number !== line.number) return false
  dispatch(
    state.update({
      changes: { from: line.to, insert: `\n${indent}\n${indent}$$` },
      selection: { anchor: line.to + 1 + indent.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** Typing ``` and Enter completes the code block. */
const closeFence: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  const line = state.doc.lineAt(range.head)
  if (!range.empty || range.head !== line.to || state.readOnly) return false
  const fence = /^(\s*(?:>\s?|[-*+]\s+|\d+[.)]\s+)*)(`{3,}|~{3,})[^`]*$/.exec(line.text)
  const node = fence && enclosing(state, line.to, line.to, 'FencedCode')
  if (!fence || !node || node.getChildren('CodeMark').length !== 1) return false
  if (state.doc.lineAt(node.from).number !== line.number) return false
  // Continuation lines keep quotes and indent below list markers.
  const indent = fence[1]!.replace(/[-*+]|\d+[.)]/g, (m) => ' '.repeat(m.length))
  // Text below would otherwise be swallowed by the unfinished block.
  dispatch(
    state.update({
      changes: { from: line.to, insert: `\n${indent}\n${indent}${fence[2]}` },
      selection: { anchor: line.to + 1 + indent.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** Typing "| a | b |" and Enter makes a table. */
const startTable: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  const line = state.doc.lineAt(range.head)
  if (!range.empty || range.head !== line.to || inTable(state, line)) return false
  const row = readRow(line)
  const block = linePrefix(state, line).block?.name
  if (!row.leadingPipe || !row.trailingPipe || row.cells.length < 2 || block !== 'Paragraph') return false
  const indent = state.sliceDoc(line.from, row.start)
  const start = `\n${indent}|${' --- |'.repeat(row.cells.length)}\n${indent}|`
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1).text.trim() : ''
  dispatch(
    state.update({
      changes: { from: line.to, insert: `${start}${'  |'.repeat(row.cells.length)}${next ? '\n' : ''}` },
      selection: { anchor: line.to + start.length + 1 },
      scrollIntoView: true,
      userEvent: 'input.table',
    }),
  )
  return true
}

/** A new line of code in a quote belongs to the quote as well. */
const continueQuotedCode: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  const line = state.doc.lineAt(range.from)
  const quotes = quotesOf(line)
  const node = quotes.text && range.from >= line.from + quotes.text.length && enclosing(state, range.from, range.to, 'FencedCode')
  // Not behind the end of it.
  if (!node || (node.getChildren('CodeMark').length > 1 && range.to > node.lastChild!.from)) return false
  const indent = /^\s*/.exec(state.sliceDoc(line.from + quotes.text.length, range.from))![0]
  dispatch(
    state.update(state.replaceSelection(`\n${quotes.next}${indent}`), { scrollIntoView: true, userEvent: 'input' }),
  )
  return true
}

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false })

/** Backspace at the start of the text removes what the prefix stands for. */
const deletePrefix: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main
  if (!range.empty || state.selection.ranges.length > 1) return false
  const prefix = linePrefix(state, state.doc.lineAt(range.head))
  if (prefix.to === prefix.from || range.head !== prefix.to) return false
  const last = prefix.markers[prefix.markers.length - 1]
  if (last && (last.kind === 'bullet' || last.kind === 'number') && outdent({ state, dispatch })) return true
  const from = last && last.end === prefix.to ? last.from : last ? last.end : prefix.from
  dispatch(state.update({ changes: { from, to: prefix.to }, scrollIntoView: true, userEvent: 'delete.backward' }))
  return true
}

function listItems(state: EditorState): SyntaxNode[] {
  const items: SyntaxNode[] = []
  for (const line of selectedLines(state)) {
    const marker = linePrefix(state, line).markers.filter((m) => m.kind === 'bullet' || m.kind === 'number').pop()
    const item = marker && syntaxTree(state).resolve(marker.from, 1).parent
    if (item?.name !== 'ListItem') continue
    // Children move together with their parent.
    if (!items.some((other) => other.from <= item.from && other.to >= item.to)) items.push(item)
  }
  return items
}

const contentWidth = (state: EditorState, item: SyntaxNode) => {
  const mark = item.getChild('ListMark')!
  const gap = /^ */.exec(state.sliceDoc(mark.to, mark.to + 4))![0].length
  return mark.to - mark.from + Math.max(1, gap)
}

function* itemLines(state: EditorState, item: SyntaxNode) {
  const last = state.doc.lineAt(item.to).number
  for (let n = state.doc.lineAt(item.from).number; n <= last; n++) {
    const line = state.doc.line(n)
    const quotes = /^(?:\s{0,3}>\s?)*/.exec(line.text)![0]
    const rest = line.text.slice(quotes.length)
    if (rest.trim()) yield { from: line.from + quotes.length, spaces: /^ */.exec(rest)![0].length }
  }
}

export const indent: StateCommand = ({ state, dispatch }) => {
  const changes: ChangeSpec[] = []
  const items = listItems(state)
  if (!items.length) return false
  for (const item of items) {
    // Only an item with one before it can become a child.
    let previous = item.prevSibling
    while (previous && previous.name !== 'ListItem') previous = previous.prevSibling
    if (!previous) continue
    const insert = ' '.repeat(contentWidth(state, previous))
    for (const { from } of itemLines(state, item)) changes.push({ from, insert })
  }
  if (changes.length) dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input.indent' }))
  return true
}

const outdent: StateCommand = ({ state, dispatch }) => {
  const changes: ChangeSpec[] = []
  for (const item of listItems(state)) {
    const parent = item.parent?.parent
    if (parent?.name !== 'ListItem') continue
    const width = contentWidth(state, parent)
    for (const { from, spaces } of itemLines(state, item)) {
      if (spaces) changes.push({ from, to: from + Math.min(width, spaces) })
    }
  }
  if (!changes.length) return false
  dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'delete.dedent' }))
  return true
}

const insertTab: StateCommand = ({ state, dispatch }) => {
  dispatch(state.update(state.replaceSelection('\t'), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

export const markdownKeys: KeyBinding[] = [
  { key: 'Mod-b', run: toggleInline('StrongEmphasis') },
  { key: 'Mod-i', run: toggleInline('Emphasis') },
  { key: 'Alt-Shift-5', run: toggleInline('Strikethrough') },
  { key: 'Mod-Shift-`', run: toggleInline('InlineCode') },
  { key: 'Mod-k', run: insertLink },
  ...[0, 1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-${n}`, run: setHeading(n) })),
  { key: 'Mod-Shift-q', run: toggleLines('quote') },
  { key: 'Mod-Shift-]', run: toggleLines('bullet') },
  { key: 'Mod-Shift-[', run: toggleLines('number') },
  { key: 'Mod-Shift-x', run: toggleLines('task') },
  { key: 'Mod-Shift-k', run: insertCodeBlock },
  { key: 'Mod-t', run: insertTable },
  { key: 'Mod-Shift-m', run: insertMath },
  { key: 'Enter', run: startTable },
  { key: 'Enter', run: closeFence },
  { key: 'Enter', run: closeMath },
  { key: 'Enter', run: continueQuotedCode },
  { key: 'Enter', run: continueMarkup },
  { key: 'Backspace', run: deletePrefix },
  { key: 'Tab', run: indent, shift: (target) => outdent(target) || true },
  { key: 'Tab', run: insertTab },
]
