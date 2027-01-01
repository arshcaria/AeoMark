import { ensureSyntaxTree } from '@codemirror/language'
import type { EditorState, StateCommand } from '@codemirror/state'
import { createState } from '../src/editor'
import { buildPreview } from '../src/editor/livePreview'

/** Creates a state from text in which "¦" marks the cursor or both ends of the selection. */
export function at(marked: string): EditorState {
  const parts = marked.split('¦')
  const state = createState(parts.join(''), {
    context: { resolveImage: (s) => `resolved:${s}`, openLink: () => {} },
    live: true,
  })
  ensureSyntaxTree(state, state.doc.length, 5000)
  if (parts.length === 1) return state
  const anchor = parts[0]!.length
  const head = parts.length > 2 ? anchor + parts[1]!.length : anchor
  const next = state.update({ selection: { anchor, head } }).state
  ensureSyntaxTree(next, next.doc.length, 5000)
  return next
}

export function show(state: EditorState): string {
  const { anchor, head } = state.selection.main
  const text = state.doc.toString()
  const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)]
  return from === to
    ? `${text.slice(0, from)}¦${text.slice(from)}`
    : `${text.slice(0, from)}¦${text.slice(from, to)}¦${text.slice(to)}`
}

export function run(marked: string, command: StateCommand): string | false {
  const state = at(marked)
  let result: EditorState | null = null
  const handled = command({ state, dispatch: (tr) => (result = tr.state) })
  return handled ? show(result ?? state) : false
}

/** The text a reader sees: hidden syntax removed, widgets as "⟨name⟩". */
export function visible(state: EditorState): string {
  let out = ''
  let pos = 0
  const text = state.doc.toString()
  buildPreview(state).between(0, text.length, (from, to, deco) => {
    const { widget } = deco.spec as { widget?: { constructor: { name: string } } }
    const replaces = to > from && !deco.spec.class
    if (!replaces) return
    out += text.slice(pos, from) + (widget ? `⟨${widget.constructor.name.replace('Widget', '')}⟩` : '')
    pos = to
  })
  return out + text.slice(pos)
}
