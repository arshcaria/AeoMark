/**
 * Formula blocks and Mermaid diagrams. They are drawn in place of their source.
 * With the cursor inside, the source is shown with the drawing below it.
 */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, Prec, type Range, StateField, type Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view'
import { IterMode, type SyntaxNode } from '@lezer/common'
import { t } from '../i18n'
import { onThemeChange } from '../settings'
import { showZoom } from '../zoom'
import { refreshPreview } from './context'
import { drawDiagram, drawnBefore, type Drawing } from './diagram'
import { drawMath } from './math'
import { frontmatterEnd } from './structure'

type Kind = 'math' | 'mermaid'

export interface Block {
  kind: Kind
  /** Whole lines. */
  from: number
  to: number
  /** Where the cursor goes to edit it. */
  inside: number
  source: string
  /** How many quotes it is in. */
  depth: number
}

const SKIP = /^(Paragraph|CodeBlock|HTMLBlock|CommentBlock|ATXHeading\d|SetextHeading\d|LinkReference|Task|Table)$/

function readBlock(state: EditorState, node: SyntaxNode): Block | null {
  const kind: Kind = node.name === 'BlockMath' ? 'math' : 'mermaid'
  const { doc } = state
  const first = doc.lineAt(node.from)
  const indent = state.sliceDoc(first.from, node.from)
  const [open, close] = node.getChildren(kind === 'math' ? 'BlockMathMark' : 'CodeMark')
  // Behind a list marker, or not closed yet.
  if (!open || !close || /[^\s>]/.test(indent)) return null
  const depth = indent.split('>').length - 1
  const unquoted = (text: string) => {
    for (let i = 0; i < depth; i++) text = text.replace(/^ {0,3}>[ \t]?/, '')
    return text
  }
  const last = doc.lineAt(close.from)
  if (kind === 'math') {
    const closesAlone = !unquoted(doc.sliceString(last.from, close.from)).trim()
    const inside = closesAlone && last.number > first.number + 1 ? doc.line(last.number - 1).to : closesAlone ? open.to : close.from
    const [start, ...rest] = doc.sliceString(open.to, close.from).split('\n')
    const source = [start, ...rest.map(unquoted)].join('\n').trim()
    return { kind, from: first.from, to: last.to, inside, source, depth }
  }
  const info = node.getChild('CodeInfo')
  if (!info || !/^mermaid$/i.test(state.sliceDoc(info.from, info.to).split(/\s/)[0]!)) return null
  const lines: string[] = []
  const pad = unquoted(indent)
  for (let n = first.number + 1; n < last.number; n++) {
    const text = unquoted(doc.line(n).text)
    lines.push(text.startsWith(pad) ? text.slice(pad.length) : text.trimStart())
  }
  const inside = last.number > first.number + 1 ? doc.line(last.number - 1).to : first.to
  return { kind, from: first.from, to: last.to, inside, source: lines.join('\n'), depth }
}

function findBlocks(state: EditorState): Block[] {
  const blocks: Block[] = []
  const start = frontmatterEnd(state.doc)
  syntaxTree(state).iterate({
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (SKIP.test(node.name)) return false
      if (node.name !== 'BlockMath' && node.name !== 'FencedCode') return
      const block = node.from >= start ? readBlock(state, node.node) : null
      if (block) blocks.push(block)
      return false
    },
  })
  return blocks
}

/** Heights of drawings that were on the page, so that scrolling stays steady. */
const heights = new Map<string, number>()

interface BlockElement extends HTMLElement {
  widget: BlockWidget
}

class BlockWidget extends WidgetType {
  constructor(
    readonly kind: Kind,
    readonly source: string,
    /** Below the source instead of in place of it. */
    readonly editing: boolean,
    readonly depth: number,
  ) {
    super()
  }

  override eq(other: BlockWidget) {
    return other.kind === this.kind && other.source === this.source && other.editing === this.editing && other.depth === this.depth
  }

  override get estimatedHeight() {
    return heights.get(this.source) ?? (this.kind === 'math' ? 90 : 220)
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div') as unknown as BlockElement
    wrapper.className = `cm-md-block cm-md-block-${this.kind}${this.editing ? ' cm-md-block-editing' : ''}`
    if (this.depth) {
      wrapper.classList.add('cm-md-block-quoted')
      wrapper.style.setProperty('--q', String(this.depth))
    }
    const drawing = wrapper.appendChild(document.createElement('div'))
    drawing.className = 'cm-md-drawing'
    const problem = wrapper.appendChild(document.createElement('div'))
    problem.className = 'cm-md-problem'
    problem.hidden = true
    if (!this.editing) {
      if (this.kind === 'math') drawing.title = t('block.editHint')
      const tools = wrapper.appendChild(document.createElement('div'))
      tools.className = 'cm-md-block-tools'
      const button = (label: string, run: () => void) => {
        const el = tools.appendChild(document.createElement('button'))
        el.type = 'button'
        el.tabIndex = -1
        el.textContent = label
        el.addEventListener('mousedown', (event) => {
          event.preventDefault()
          event.stopPropagation()
        })
        el.addEventListener('click', run)
      }
      button(t('block.edit'), () => edit(view, wrapper))
      if (this.kind === 'mermaid') {
        button(t('block.zoom'), () => {
          const svg = drawing.querySelector('svg')
          if (svg) showZoom(svg)
        })
      }
    }
    wrapper.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      // Diagrams are only edited with their button, so that they can be looked at.
      const { kind, editing } = wrapper.widget
      if (kind === 'math' && !editing) edit(view, wrapper)
    })
    wrapper.widget = this
    this.draw(wrapper, view)
    return wrapper
  }

  /** Keeps the last good drawing while the source is being changed. */
  override updateDOM(dom: HTMLElement, view: EditorView, from: this): boolean {
    if (from.kind !== this.kind || from.editing !== this.editing || from.depth !== this.depth) return false
    const wrapper = dom as BlockElement
    wrapper.widget = this
    this.draw(wrapper, view)
    return true
  }

  draw(wrapper: BlockElement, view: EditorView) {
    const drawing = wrapper.querySelector<HTMLElement>('.cm-md-drawing')!
    const finish = (problem: string | null) => {
      wrapper.classList.toggle('cm-md-block-wrong', problem !== null)
      const line = wrapper.querySelector<HTMLElement>('.cm-md-problem')!
      line.hidden = problem === null
      line.textContent = problem
      view.requestMeasure({
        read: () => {
          if (wrapper.isConnected && !this.editing) heights.set(this.source, wrapper.offsetHeight)
        },
      })
    }
    if (!this.source.trim()) {
      drawing.textContent = t(this.kind === 'math' ? 'block.emptyMath' : 'block.emptyDiagram')
      return finish(null)
    }
    if (this.kind === 'math') return finish(drawMath(this.source, drawing, true))

    const show = (result: Drawing) => {
      if ('svg' in result) drawing.innerHTML = result.svg
      finish('svg' in result ? null : result.problem)
    }
    const known = drawnBefore(this.source)
    if (known) return show(known)
    // Typing goes on while a diagram is drawn, so skip the ones in between.
    setTimeout(
      () => {
        if (wrapper.widget !== this) return
        void drawDiagram(this.source).then((result) => {
          if (wrapper.widget === this) show(result)
        })
      },
      this.editing && drawing.hasChildNodes() ? 150 : 0,
    )
  }

  override ignoreEvent() {
    return true
  }
}

function edit(view: EditorView, wrapper: HTMLElement) {
  const block = drawnBlockAt(view.state, view.posAtDOM(wrapper))
  if (block) view.dispatch({ selection: { anchor: block.inside }, scrollIntoView: true, userEvent: 'select' })
  view.focus()
}

/** Diagrams have the colours of the theme built in. */
onThemeChange(() => {
  for (const wrapper of document.querySelectorAll<BlockElement>('.cm-md-block-mermaid')) {
    const dom = wrapper.closest<HTMLElement>('.cm-editor')
    const view = dom && EditorView.findFromDOM(dom)
    if (view) wrapper.widget.draw(wrapper, view)
  }
})

interface BlockState {
  blocks: Block[]
  /** Starts of the blocks that are shown as source. */
  open: readonly number[]
  decorations: DecorationSet
}

function openBlocks(state: EditorState, blocks: Block[]): number[] {
  const { empty, from, to } = state.selection.main
  return blocks
    .filter((b) =>
      empty ? from >= b.from && from <= b.to : (from > b.from && from < b.to) || (to > b.from && to < b.to),
    )
    .map((b) => b.from)
}

function decorate(blocks: Block[], open: readonly number[]): DecorationSet {
  const ranges: Range<Decoration>[] = blocks.map((block) => {
    const editing = open.includes(block.from)
    const widget = new BlockWidget(block.kind, block.source, editing, block.depth)
    return editing
      ? Decoration.widget({ widget, side: 1, block: true }).range(block.to)
      : Decoration.replace({ widget, block: true }).range(block.from, block.to)
  })
  return Decoration.set(ranges, true)
}

const sameNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((n, i) => n === b[i])

function nextState(value: BlockState, tr: Transaction): BlockState {
  const redraw = tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)
  const asked = tr.effects.some((e) => e.is(refreshPreview))
  if (!redraw && !tr.selection && !asked) return value
  const blocks = redraw ? findBlocks(tr.state) : value.blocks
  // Nothing may move under the pointer while the mouse button is down. The
  // preview asks for a refresh when it is released.
  const open = !redraw && tr.isUserEvent('select.pointer') ? value.open : openBlocks(tr.state, blocks)
  if (!redraw && sameNumbers(open, value.open)) return value
  return { blocks, open, decorations: decorate(blocks, open) }
}

export const blockField = StateField.define<BlockState>({
  create(state) {
    const blocks = findBlocks(state)
    const open = openBlocks(state, blocks)
    return { blocks, open, decorations: decorate(blocks, open) }
  },
  update: nextState,
  provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
})

/** The drawn block around a position, including both of its ends. */
export function drawnBlockAt(state: EditorState, pos: number): Block | null {
  const field = state.field(blockField, false)
  return field?.blocks.find((b) => pos >= b.from && pos <= b.to && !field.open.includes(b.from)) ?? null
}

/** Whether the source at this position has its drawing right below. */
export function isOpenBlock(state: EditorState, pos: number): boolean {
  const field = state.field(blockField, false)
  return field?.blocks.some((b) => pos >= b.from && pos <= b.to && field.open.includes(b.from)) ?? false
}

/** Arrow keys walk into a block instead of jumping over it. */
const enterWithArrow = (down: boolean) => (view: EditorView) => {
  const { state } = view
  const range = state.selection.main
  if (!range.empty) return false
  const line = state.doc.lineAt(range.head)
  const block = drawnBlockAt(state, down ? line.to + 1 : line.from - 1)
  if (!block || (down ? line.to === state.doc.length : line.from === 0)) return false
  const next = view.moveVertically(range, down)
  if (next.head !== range.head && next.head >= line.from && next.head <= line.to) return false
  view.dispatch({ selection: { anchor: down ? block.from : block.to }, scrollIntoView: true, userEvent: 'select' })
  return true
}

/** Deleting towards a block opens it instead of adding text to its last line. */
const deleteTowards = (forward: boolean) => (view: EditorView) => {
  const { state } = view
  const range = state.selection.main
  const line = state.doc.lineAt(range.head)
  if (!range.empty || !line.text || range.head !== (forward ? line.to : line.from)) return false
  const edge = forward ? line.to + 1 : line.from - 1
  const block = edge >= 0 && edge <= state.doc.length ? drawnBlockAt(state, edge) : null
  if (!block) return false
  view.dispatch({ selection: { anchor: forward ? block.from : block.to }, scrollIntoView: true, userEvent: 'select' })
  return true
}

/** Escape leaves the block, adding a line when the document ends with it. */
const leaveBlock = (view: EditorView) => {
  const { state } = view
  const { main } = state.selection
  const field = state.field(blockField)
  const block = main.empty && field.blocks.find((b) => main.head >= b.from && main.head <= b.to)
  if (!block) return false
  const last = block.to === state.doc.length
  view.dispatch({
    changes: last ? { from: block.to, insert: '\n' } : undefined,
    selection: { anchor: block.to + 1 },
    scrollIntoView: true,
    userEvent: last ? 'input' : 'select',
  })
  return true
}

export const blocks: Extension = [
  blockField,
  Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: enterWithArrow(true) },
      { key: 'ArrowUp', run: enterWithArrow(false) },
      { key: 'Backspace', run: deleteTowards(false) },
      { key: 'Delete', run: deleteTowards(true) },
      { key: 'Escape', run: leaveBlock },
    ]),
  ),
]
