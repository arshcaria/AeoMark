import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { dropCursor, EditorView, keymap, placeholder } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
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

const phrases = {
  Find: '查找',
  Replace: '替换为',
  next: '下一个',
  previous: '上一个',
  all: '全选',
  'match case': '区分大小写',
  'by word': '全字匹配',
  regexp: '正则',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行的匹配',
  'on line': '位于第',
  'Go to line': '跳转到行',
  go: '跳转',
}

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
      EditorState.phrases.of(phrases),
      placeholder('开始写作，或按 Ctrl+O 打开文件'),
      EditorView.contentAttributes.of({ spellcheck: 'false', 'aria-label': 'Markdown 编辑区' }),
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

export const setLivePreview = (view: EditorView, live: boolean) =>
  view.dispatch({ effects: previewSlot.reconfigure(live ? preview : []) })
