import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { createState } from '../src/editor'

let view: EditorView
afterEach(() => view?.destroy())

/**
 * Changes the page the way browsers do when several lines are inserted or
 * replaced at once. Everything between the changes is read back from the page.
 */
async function changeFirstAndLast(doc: string) {
  const state = createState(doc, { context: { resolveImage: (s) => s, openLink: () => {} }, live: true })
  view = new EditorView({ state, parent: document.body })
  view.dispatch({ selection: { anchor: doc.length } })
  view.contentDOM.firstElementChild!.prepend('x')
  view.contentDOM.lastElementChild!.append('y')
  await new Promise((r) => setTimeout(r, 50))
  return view.state.doc.toString()
}

const TABLE = '| a | b |\n| - | - |\n| 1 | 2 |'

// @codemirror/view 6.44.0 to 6.44.5 lose the line break after a rendered table
// here, which silently deletes text. That is why package.json pins 6.43.15.
describe('text inserted by the browser', () => {
  for (const doc of ['a\n\nb', `a\n\n${TABLE}\n\nb`, `a\n\n${TABLE}\n\n\n\nb`, `a\n\n${TABLE}\n\n${TABLE}\n\nb`, `a\n${TABLE}\n\n- c\n\nb`]) {
    it(`keeps every line of ${JSON.stringify(doc)}`, async () => {
      expect(await changeFirstAndLast(doc)).toBe(`x${doc}y`)
    })
  }
})
