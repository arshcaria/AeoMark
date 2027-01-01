/**
 * Live preview: the document stays plain Markdown, this only changes how it is
 * drawn. Syntax is hidden until the cursor comes next to it.
 */
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, type Extension, Prec, type Range } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { IterMode, type SyntaxNode } from '@lezer/common'
import { t } from '../i18n'
import { isOpenBlock } from './blocks'
import { editorContext, refreshPreview } from './context'
import { inlineSource, mathPeek, MathWidget } from './math'
import { childrenNamed, frontmatterEnd, headingLevel, type LinePrefix, linePrefix, linkTarget } from './structure'

const BULLETS = ['•', '◦', '▪']

/** Stands in for the quote, list, task and heading markers of a line. */
class PrefixWidget extends WidgetType {
  private readonly key: string

  constructor(readonly prefix: LinePrefix) {
    super()
    this.key = prefix.markers.map((m) => `${m.kind}${m.text}@${m.from - prefix.from}`).join() + prefix.listDepth
  }

  override eq(other: PrefixWidget) {
    return other.key === this.key
  }

  override toDOM(view: EditorView) {
    const { prefix } = this
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-md-prefix'
    const lists = prefix.markers.filter((m) => m.kind === 'bullet' || m.kind === 'number')
    const task = prefix.markers.find((m) => m.kind === 'task')
    lists.forEach((marker, i) => {
      const slot = wrapper.appendChild(document.createElement('span'))
      slot.className = `cm-md-${marker.kind}`
      if (task && i === lists.length - 1) {
        const box = slot.appendChild(document.createElement('input'))
        box.type = 'checkbox'
        box.checked = /x/i.test(task.text)
        box.tabIndex = -1
        box.addEventListener('mousedown', (event) => {
          event.preventDefault()
          const from = view.posAtDOM(wrapper) + task.from - prefix.from
          view.dispatch({
            changes: { from: from + 1, to: from + 2, insert: box.checked ? ' ' : 'x' },
            userEvent: 'input.toggleTask',
          })
        })
        box.addEventListener('click', (event) => event.preventDefault())
      } else if (marker.kind === 'number') {
        slot.textContent = marker.text
      } else {
        const depth = prefix.listDepth - lists.length + i
        slot.textContent = BULLETS[Math.max(0, depth) % BULLETS.length]!
      }
    })
    return wrapper
  }

  override ignoreEvent(event: Event) {
    return (event.target as HTMLElement).tagName === 'INPUT'
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly title: string,
  ) {
    super()
  }

  override eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.title === this.title
  }

  override toDOM(view: EditorView) {
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-md-image'
    const img = wrapper.appendChild(document.createElement('img'))
    img.alt = this.alt
    if (this.title) img.title = this.title
    img.addEventListener('load', () => view.requestMeasure())
    img.addEventListener('error', () => {
      wrapper.classList.add('cm-md-image-missing')
      wrapper.textContent = t('image.missing', { name: this.alt || this.title || this.src })
      view.requestMeasure()
    })
    img.src = this.src
    return wrapper
  }

  override ignoreEvent() {
    return false
  }
}

class RuleWidget extends WidgetType {
  override eq() {
    return true
  }
  override toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-rule'
    return el
  }
  override ignoreEvent() {
    return false
  }
}

class LanguageWidget extends WidgetType {
  constructor(readonly language: string) {
    super()
  }
  override eq(other: LanguageWidget) {
    return other.language === this.language
  }
  override toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-language'
    el.textContent = this.language
    return el
  }
  override ignoreEvent() {
    return false
  }
}

const hidden = Decoration.replace({})
const marks = {
  syntax: Decoration.mark({ class: 'cm-md-syntax' }),
  strong: Decoration.mark({ class: 'cm-md-strong' }),
  em: Decoration.mark({ class: 'cm-md-em' }),
  strike: Decoration.mark({ class: 'cm-md-strike' }),
  code: Decoration.mark({ class: 'cm-md-code' }),
  html: Decoration.mark({ class: 'cm-md-html' }),
}

const INLINE: Record<string, { mark: Decoration; syntax: string }> = {
  StrongEmphasis: { mark: marks.strong, syntax: 'EmphasisMark' },
  Emphasis: { mark: marks.em, syntax: 'EmphasisMark' },
  Strikethrough: { mark: marks.strike, syntax: 'StrikethroughMark' },
  InlineCode: { mark: marks.code, syntax: 'CodeMark' },
}

/** True when either end of a selection is inside or right next to the range. */
function cursorTouches(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some(
    (r) => (r.anchor >= from && r.anchor <= to) || (r.head >= from && r.head <= to),
  )
}

/** The prefix is shown as source only while the cursor is inside of it. */
function prefixIsOpen(state: EditorState, prefix: LinePrefix) {
  return state.selection.ranges.some((r) => r.empty && r.head >= prefix.from && r.head < prefix.to)
}

export function buildPreview(
  state: EditorState,
  visible: readonly { from: number; to: number }[] = [{ from: 0, to: state.doc.length }],
): DecorationSet {
  const out: Range<Decoration>[] = []
  const { doc } = state
  const yamlEnd = frontmatterEnd(doc)
  const context = state.facet(editorContext)

  const hide = (from: number, to: number) => {
    if (to > from) out.push(hidden.range(from, to))
  }

  let nextLine = 1
  for (const range of visible) {
    const firstLine = Math.max(nextLine, doc.lineAt(range.from).number)
    const lastLine = doc.lineAt(range.to).number
    if (firstLine > lastLine) continue
    nextLine = lastLine + 1
    for (let n = firstLine; n <= lastLine; n++) decorateLine(n)
    decorateInline(doc.line(firstLine).from, doc.line(lastLine).to)
  }
  return Decoration.set(out, true)

  function decorateLine(number: number) {
    const line = doc.line(number)
    if (line.from < yamlEnd) {
      out.push(Decoration.line({ class: 'cm-md-yaml' }).range(line.from))
      return
    }
    const prefix = linePrefix(state, line)
    const { block, markers } = prefix
    const classes: string[] = []
    const attributes: Record<string, string> = {}

    const level = headingLevel(state, block)
    if (level) {
      classes.push('cm-md-heading', `cm-md-h${level}`)
      const head = state.selection.main.head
      if (head >= line.from && head <= line.to) attributes['data-level'] = `H${level}`
    } else if (block && /^(FencedCode|CodeBlock|BlockMath)$/.test(block.name)) {
      classes.push('cm-md-codeblock')
      if (doc.lineAt(block.from).number === number) classes.push('cm-md-codeblock-first')
      if (doc.lineAt(block.to).number === number && !isOpenBlock(state, line.from)) classes.push('cm-md-codeblock-last')
    } else if (block && /^(HTMLBlock|CommentBlock|ProcessingInstructionBlock)$/.test(block.name)) {
      classes.push('cm-md-htmlblock')
    } else if (block?.name === 'Table') {
      classes.push('cm-md-tablesource')
    } else if (block?.name === 'LinkReference') {
      classes.push('cm-md-reference')
    }
    if (markers.some((m) => m.kind === 'task' && /x/i.test(m.text))) classes.push('cm-md-done')

    const lists = markers.filter((m) => m.kind === 'bullet' || m.kind === 'number').length
    if (prefix.quoteDepth) classes.push('cm-md-quote')
    if (prefix.listDepth) classes.push('cm-md-list')
    if (prefix.quoteDepth || prefix.listDepth) {
      attributes.style = `--q:${prefix.quoteDepth};--l:${prefix.listDepth};--m:${lists}`
    }
    if (classes.length) {
      out.push(Decoration.line({ class: classes.join(' '), attributes }).range(line.from))
    }
    if (prefix.to > prefix.from) {
      const deco = prefixIsOpen(state, prefix)
        ? Decoration.mark({ class: 'cm-md-syntax cm-md-openprefix' })
        : Decoration.replace({ widget: new PrefixWidget(prefix) })
      out.push(deco.range(prefix.from, prefix.to))
    }
  }

  function decorateInline(from: number, to: number) {
    syntaxTree(state).iterate({
      from,
      to,
      mode: IterMode.IgnoreMounts,
      enter(ref) {
        const { name } = ref
        if (name === 'Document') return
        if (ref.to <= yamlEnd) return false
        const style = INLINE[name]
        if (style) {
          out.push(style.mark.range(ref.from, ref.to))
          const open = cursorTouches(state, ref.from, ref.to)
          for (const mark of childrenNamed(ref.node, style.syntax)) {
            if (open) out.push(marks.syntax.range(mark.from, mark.to))
            else hide(mark.from, mark.to)
          }
          return
        }
        switch (name) {
          case 'Escape':
            if (!cursorTouches(state, ref.from, ref.to)) hide(ref.from, ref.from + 1)
            return
          case 'Link':
          case 'Autolink':
            decorateLink(ref.node)
            return
          case 'URL':
            if (!/^(Link|Image|Autolink|LinkReference)$/.test(ref.node.parent?.name ?? '')) {
              out.push(linkMark(linkTarget(state, ref.node)!).range(ref.from, ref.to))
            }
            return
          case 'Image':
            return decorateImage(ref.node)
          case 'HorizontalRule':
            if (!cursorTouches(state, ref.from, doc.lineAt(ref.from).to)) {
              out.push(Decoration.replace({ widget: new RuleWidget() }).range(ref.from, ref.to))
            } else out.push(marks.syntax.range(ref.from, ref.to))
            return
          case 'HeaderMark':
            // Underlines and closing "##"; opening marks belong to the prefix.
            if (ref.node.prevSibling) out.push(marks.syntax.range(ref.from, ref.to))
            return
          case 'HTMLTag':
          case 'Comment':
            out.push(marks.html.range(ref.from, ref.to))
            return
          case 'InlineMath':
            decorateMath(ref.node)
            return false
          case 'BlockMath':
            for (const mark of childrenNamed(ref.node, 'BlockMathMark')) out.push(marks.syntax.range(mark.from, mark.to))
            return false
          case 'FencedCode':
            decorateFence(ref.node)
            return false
          case 'Table':
          case 'LinkReference':
            return false
        }
        return
      },
    })
  }

  function linkMark(url: string) {
    return Decoration.mark({ class: 'cm-md-link', attributes: { title: t('link.title', { url }) } })
  }

  function decorateLink(node: SyntaxNode) {
    const url = linkTarget(state, node)
    const brackets = childrenNamed(node, 'LinkMark')
    const textFrom = brackets[0]?.to
    const textTo = brackets[1]?.from
    // Without a destination, "[x]" is either a reference link or plain text.
    if (url === null || textFrom === undefined || textTo === undefined) return
    if (textTo > textFrom) out.push(linkMark(url).range(textFrom, textTo))
    const multiline = state.sliceDoc(textTo, node.to).includes('\n')
    if (textTo === textFrom || multiline || cursorTouches(state, node.from, node.to)) {
      out.push(marks.syntax.range(node.from, textFrom), marks.syntax.range(textTo, node.to))
    } else {
      hide(node.from, textFrom)
      hide(textTo, node.to)
    }
  }

  function decorateImage(node: SyntaxNode) {
    const target = linkTarget(state, node)
    const source = state.sliceDoc(node.from, node.to)
    if (target === null || source.includes('\n')) return
    const alt = /^!\[((?:\\.|[^\\\]])*)\]/.exec(source)?.[1] ?? ''
    const title = node.getChild('LinkTitle')
    const widget = new ImageWidget(
      context.resolveImage(target),
      alt,
      title ? state.sliceDoc(title.from + 1, title.to - 1) : '',
    )
    if (cursorTouches(state, node.from, node.to)) {
      out.push(marks.syntax.range(node.from, node.to))
      out.push(Decoration.widget({ widget, side: 1 }).range(node.to))
    } else {
      out.push(Decoration.replace({ widget }).range(node.from, node.to))
    }
    return false
  }

  function decorateMath(node: SyntaxNode) {
    if (cursorTouches(state, node.from, node.to)) {
      out.push(marks.code.range(node.from, node.to))
      for (const mark of childrenNamed(node, 'InlineMathMark')) out.push(marks.syntax.range(mark.from, mark.to))
    } else {
      const { source, display } = inlineSource(state, node)
      out.push(Decoration.replace({ widget: new MathWidget(source, display) }).range(node.from, node.to))
    }
  }

  function decorateFence(node: SyntaxNode) {
    const open = cursorTouches(state, doc.lineAt(node.from).from, node.to)
    const fences = childrenNamed(node, 'CodeMark')
    fences.forEach((fence, i) => {
      const end = doc.lineAt(fence.from).to
      if (open) {
        out.push(marks.syntax.range(fence.from, end))
      } else if (i === 0) {
        const info = node.getChild('CodeInfo')
        const widget = new LanguageWidget(info ? state.sliceDoc(info.from, info.to) : '')
        out.push(Decoration.replace({ widget }).range(fence.from, end))
      } else {
        hide(fence.from, end)
      }
    })
  }
}

/** Hides inline syntax and line prefixes. Also used inside table cells. */
export const previewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    private composing = false
    private selecting = false
    private readonly onMouseUp: () => void

    constructor(private readonly view: EditorView) {
      this.decorations = buildPreview(view.state, view.visibleRanges)
      this.onMouseUp = () => {
        if (!this.selecting) return
        this.selecting = false
        this.refresh()
      }
      window.addEventListener('mouseup', this.onMouseUp)
    }

    destroy() {
      window.removeEventListener('mouseup', this.onMouseUp)
    }

    /** Dispatching is not allowed inside event or update handlers, so wait a moment. */
    refresh(delay = 0) {
      setTimeout(() => {
        if (this.view.dom.isConnected) this.view.dispatch({ effects: refreshPreview.of(null) })
      }, delay)
    }

    startSelecting() {
      this.selecting = true
    }

    setComposing(on: boolean) {
      this.composing = on
      if (!on) this.refresh(60)
    }

    update(update: ViewUpdate) {
      // An input method owns the text around the cursor while it is composing.
      // Redrawing there would drop characters or cancel the composition.
      if (this.composing) {
        this.decorations = this.decorations.map(update.changes)
        return
      }
      const asked = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
      const changed =
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        update.state.facet(editorContext) !== update.startState.facet(editorContext)
      // Text must not move under the pointer while the mouse button is down.
      if (asked || changed || (update.selectionSet && !this.selecting)) {
        this.decorations = buildPreview(update.state, update.view.visibleRanges)
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(event, view) {
        if (event.button !== 0) return false
        if (event.ctrlKey || event.metaKey) {
          const url = linkAt(view, event)
          if (url !== null) {
            event.preventDefault()
            view.state.facet(editorContext).openLink(url)
            return true
          }
        }
        this.startSelecting()
        return false
      },
      compositionstart() {
        this.setComposing(true)
      },
      compositionend() {
        this.setComposing(false)
      },
    },
  },
)

function linkAt(view: EditorView, event: MouseEvent): string | null {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos === null) return null
  for (let n: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
    if (/^(Link|Autolink|URL)$/.test(n.name)) {
      const target = linkTarget(view.state, n)
      if (target !== null && n.parent?.name !== 'Image') return target
    }
  }
  return null
}

/**
 * Moving the cursor to the hidden start of a line puts it in front of the text
 * instead. Only going left from there opens the prefix.
 */
const skipHiddenPrefix = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent('select')) return tr
  const { main, ranges } = tr.newSelection
  if (ranges.length > 1 || !main.empty) return tr
  const state = tr.startState
  const prefix = linePrefix(state, state.doc.lineAt(main.head))
  if (main.head >= prefix.to) return tr
  const before = state.selection.main
  if (before.empty && before.head >= prefix.from && before.head <= prefix.to) return tr
  return [tr, { selection: EditorSelection.cursor(prefix.to), sequential: true }]
})

/** Home goes to the start of the text, pressing it again to the start of the line. */
const home = (extend: boolean) => (view: EditorView) => {
  const { state } = view
  const range = state.selection.main
  const line = state.doc.lineAt(range.head)
  const prefix = linePrefix(state, line)
  if (prefix.to === line.from || range.head <= prefix.to) return false
  const visual = view.moveToLineBoundary(range, false)
  if (visual.head > prefix.to) return false
  view.dispatch({
    selection: extend ? EditorSelection.range(range.anchor, prefix.to) : EditorSelection.cursor(prefix.to),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

export const livePreview: Extension = [
  previewPlugin,
  mathPeek,
  skipHiddenPrefix,
  Prec.high(keymap.of([{ key: 'Home', run: home(false), shift: home(true) }])),
  EditorView.editorAttributes.of({ class: 'cm-live' }),
]
