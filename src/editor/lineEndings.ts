/**
 * CodeMirror treats every line ending as "\n". This remembers the original ones
 * so that saving gives back exactly what was there.
 */
import { invertedEffects } from '@codemirror/commands'
import { type EditorState, type Extension, RangeSet, RangeValue, StateEffect, StateField } from '@codemirror/state'

export type LineEnding = '\n' | '\r\n' | '\r'

class EndingValue extends RangeValue {
  constructor(readonly ending: LineEnding) {
    super()
  }
  // Disappears together with the line break it describes.
  override startSide = 1
  override endSide = -1
  override eq(other: EndingValue) {
    return other.ending === this.ending
  }
}

interface Endings {
  main: LineEnding
  /** Line breaks that differ from `main`, by position. */
  others: RangeSet<EndingValue>
}

const restore = StateEffect.define<{ pos: number; ending: LineEnding }>({
  map: ({ pos, ending }, changes) => ({ pos: changes.mapPos(pos, 1), ending }),
})

/** The line endings of a text that replaces the document. */
const replaceEndings = StateEffect.define<Endings>({
  map: ({ main, others }, changes) => ({ main, others: others.map(changes) }),
})

const endingsField = StateField.define<Endings>({
  create: () => ({ main: '\n', others: RangeSet.empty }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(replaceEndings)) return e.value
    let { others } = value
    if (tr.docChanged) others = others.map(tr.changes)
    const add = tr.effects.filter((e) => e.is(restore)).map((e) => e.value as { pos: number; ending: LineEnding })
    if (add.length) {
      const ranges = add
        .filter(({ pos }) => tr.newDoc.sliceString(pos, pos + 1) === '\n')
        .map(({ pos, ending }) => new EndingValue(ending).range(pos, pos + 1))
      others = others.update({ add: ranges, sort: true })
    }
    return others === value.others ? value : { main: value.main, others }
  },
})

/** Undoing a deletion also brings back the original line endings. */
const undoSupport = invertedEffects.of((tr) => {
  const lost: StateEffect<unknown>[] = []
  const before = tr.startState.field(endingsField)
  if (tr.effects.some((e) => e.is(replaceEndings))) return [replaceEndings.of(before)]
  const { others } = before
  if (!tr.docChanged || others.size === 0) return lost
  tr.changes.iterChangedRanges((from, to) => {
    others.between(from, to, (pos, end, value) => {
      if (pos >= from && end <= to) lost.push(restore.of({ pos, ending: value.ending }))
    })
  })
  return lost
})

function endingsOf(text: string, fallback: LineEnding): Endings {
  const found: { pos: number; ending: LineEnding }[] = []
  const count = { '\n': 0, '\r\n': 0, '\r': 0 }
  let shrunk = 0
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    const ending = match[0] as LineEnding
    count[ending]++
    found.push({ pos: match.index - shrunk, ending })
    shrunk += ending.length - 1
  }
  let main = fallback
  if (found.length) {
    main = (Object.keys(count) as LineEnding[]).reduce((a, b) => (count[b] > count[a] ? b : a))
  }
  const others = RangeSet.of(
    found.filter((f) => f.ending !== main).map((f) => new EndingValue(f.ending).range(f.pos, f.pos + 1)),
  )
  return { main, others }
}

export const lineEndings = (text: string, fallback: LineEnding = '\n'): Extension => [
  endingsField.init(() => endingsOf(text, fallback)),
  undoSupport,
]

/** Goes with the changes that turn the document into `text`. */
export const newEndings = (state: EditorState, text: string) =>
  replaceEndings.of(endingsOf(text, state.field(endingsField).main))

export const mainLineEnding = (state: EditorState) => state.field(endingsField).main

/** The document as it should be written to disk. */
export function serialize(state: EditorState): string {
  const { main, others } = state.field(endingsField)
  const { doc } = state
  if (others.size === 0) return doc.sliceString(0, doc.length, main)
  let out = ''
  let pos = 0
  others.between(0, doc.length, (from, _to, value) => {
    out += doc.sliceString(pos, from, main) + value.ending
    pos = from + 1
  })
  return out + doc.sliceString(pos, doc.length, main)
}
