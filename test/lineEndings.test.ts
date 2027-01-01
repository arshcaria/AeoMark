import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { lineEndings, mainLineEnding, serialize } from '../src/editor/lineEndings'

const open = (text: string) => EditorState.create({ doc: text, extensions: [lineEndings(text), history()] })

describe('line endings', () => {
  it('gives back unedited files exactly', () => {
    for (const text of ['', 'a', 'a\n', 'a\r\nb\r\n', 'a\rb\r', 'a\r\nb\nc\rd\r\n\r\n\n', '\n\r', '\r\r\n\n', '  a  \t\r\n']) {
      expect(serialize(open(text))).toBe(text)
    }
  })

  it('gives back random mixtures exactly', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 300; i++) {
      const text = Array.from({ length: random(30) }, () => ['a', '中', '\n', '\r\n', '\r', '😀'][random(6)]).join('')
      expect(serialize(open(text))).toBe(text)
    }
  })

  it('uses the prevailing ending for new lines and keeps the others', () => {
    const state = open('a\r\nb\r\nc\nd')
    expect(mainLineEnding(state)).toBe('\r\n')
    const next = state.update({ changes: { from: 1, insert: '1\n2' } }).state
    expect(serialize(next)).toBe('a1\r\n2\r\nb\r\nc\nd')
  })

  it('restores the ending when a deletion is undone, redone and undone', () => {
    const text = 'a\r\nb\r\nc\nd'
    let state = open(text)
    const dispatch = (tr: { state: EditorState }) => (state = tr.state)
    state = state.update({ changes: { from: 5, to: 6 } }).state
    expect(serialize(state)).toBe('a\r\nb\r\ncd')
    undo({ state, dispatch })
    expect(serialize(state)).toBe(text)
    redo({ state, dispatch })
    undo({ state, dispatch })
    expect(serialize(state)).toBe(text)
  })
})
