/**
 * Browsers apply some input to the page themselves and the editor then reads
 * the page back. That is fine inside one line of text, but when a selection
 * with hidden syntax or rendered blocks is replaced, the browser moves and
 * merges the wrong things and text gets lost. Those cases are applied to the
 * document directly instead.
 */
import { EditorView } from '@codemirror/view'

const replaceSelection = (view: EditorView, text: string, userEvent: string) =>
  view.dispatch(view.state.update(view.state.replaceSelection(text), { scrollIntoView: true, userEvent }))

// Keys with which an input method starts composing.
const COMPOSING_KEYS = /^(Key|Digit|Numpad\d|Comma|Period|Slash|Semicolon|Quote|Bracket|Backslash|Backquote|Minus|Equal)/

/** True for the key press just before an input method starts composing. */
export function startsComposing(event: KeyboardEvent): boolean {
  const handledByInputMethod = event.keyCode === 229 || event.key === 'Process'
  if (!handledByInputMethod || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return false
  return COMPOSING_KEYS.test(event.code)
}

/** The composed text replaces the selection, so remove it before composing starts. */
function clearForComposition(view: EditorView) {
  if (!view.state.selection.main.empty && !view.state.readOnly) replaceSelection(view, '', 'delete.selection.compose')
}

/**
 * The editor may move the text node with the cursor to another line that starts
 * the same way. The browser then drops its cursor, but the editor believes that
 * it is in place. What is typed next would end up in the wrong line.
 */
const cursorFollows = EditorView.updateListener.of(({ view, state, selectionSet, docChanged }) => {
  const { main } = state.selection
  if ((!selectionSet && !docChanged) || !main.empty || view.composing || !view.hasFocus) return
  if (main.head < view.viewport.from || main.head > view.viewport.to) return
  const selection = document.getSelection()
  const node = selection?.focusNode
  if (!selection || !node || !view.contentDOM.contains(node)) return
  const line = state.doc.lineAt(main.head)
  const shown = view.posAtDOM(node, selection.focusOffset)
  if (shown >= line.from && shown <= line.to) return
  const place = view.domAtPos(main.head)
  selection.collapse(place.node, place.offset)
})

const handlers = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.isComposing || view.composing || view.state.readOnly) return false
    const { empty } = view.state.selection.main
    const { inputType, data } = event
    if (inputType === 'insertText' && data && (!empty || /[\r\n]/.test(data))) {
      event.preventDefault()
      replaceSelection(view, data, 'input.type')
      return true
    }
    if (/^delete(Content|Word|SoftLine|HardLine)/.test(inputType) && !empty) {
      event.preventDefault()
      replaceSelection(view, '', 'delete.selection')
      return true
    }
    return false
  },
  keydown(event, view) {
    if (startsComposing(event)) clearForComposition(view)
    return false
  },
  // Voice input and handwriting compose without a key press.
  compositionstart(_event, view) {
    clearForComposition(view)
    return false
  },
})

export const nativeInput = [cursorFollows, handlers]
