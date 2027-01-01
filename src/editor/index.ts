import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { dropCursor, EditorView, keymap, placeholder } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { searchPhrases, t } from '../i18n'
import { settings } from '../settings'
import { blocks } from './blocks'
import { markdownKeys } from './commands'
import { type EditorContext, editorContext } from './context'
import { type LineEnding, lineEndings } from './lineEndings'
import { livePreview } from './livePreview'
import { blockMath, inlineMath } from './math'
import { nativeInput } from './nativeInput'
import { linePrefix } from './structure'
import { tables } from './tableEditing'

const preview = [livePreview, tables, blocks]

const contextSlot = new Compartment()
const previewSlot = new Compartment()

const preferenceSlot = new Compartment()

/** What depends on the language and the settings. */
const preferences = (): Extension => [
  EditorState.phrases.of(searchPhrases()),
  placeholder(t('editor.placeholder')),
  EditorView.contentAttributes.of({ spellcheck: String(settings.spell), 'aria-label': t('editor.label') }),
]

export interface EditorOptions {
  context: EditorContext
  live: boolean
  newLine?: LineEnding
  extra?: Extension
}

export function createState(text: string, options: EditorOptions): EditorState {
  const state = EditorState.create({
    doc: text,
    extensions: [
      lineEndings(text, options.newLine),
      // Before the preview: what is hidden must be up to date when composing starts.
      nativeInput,
      contextSlot.of(editorContext.of(options.context)),
      previewSlot.of(options.live ? preview : []),
      history(),
      markdown({
        base: markdownLanguage,
        codeLanguages: languages,
        addKeymap: false,
        // Not part of GitHub Flavored Markdown.
        extensions: [{ remove: ['Subscript', 'Superscript', 'Emoji'] }, inlineMath, blockMath],
      }),
      syntaxHighlighting(classHighlighter),
      search({ top: true }),
      highlightSelectionMatches({ minSelectionLength: 2 }),
      dropCursor(),
      EditorView.lineWrapping,
      EditorState.tabSize.of(4),
      preferenceSlot.of(preferences()),
      keymap.of([...markdownKeys, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      options.extra ?? [],
    ],
  })
  // Start in front of the text rather than in front of a hidden "# ".
  const start = linePrefix(state, state.doc.line(1)).to
  return start ? state.update({ selection: { anchor: start } }).state : state
}

export const setContext = (view: EditorView, context: EditorContext) =>
  view.dispatch({ effects: contextSlot.reconfigure(editorContext.of(context)) })

/** After a change of language or settings. */
export const updatePreferences = (view: EditorView) =>
  view.dispatch({ effects: preferenceSlot.reconfigure(preferences()) })

export const setLivePreview = (view: EditorView, live: boolean) =>
  view.dispatch({ effects: previewSlot.reconfigure(live ? preview : []) })
