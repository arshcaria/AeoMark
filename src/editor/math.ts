/** Formulas between "$" and "$$": how they are parsed and drawn. */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, StateField } from '@codemirror/state'
import { showTooltip, type Tooltip, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { BlockContext, Element, Line, MarkdownConfig } from '@lezer/markdown'
import temml from 'temml'
import { t } from '../i18n'

const DOLLAR = 36
const isSpace = (code: number) => code < 0 || code === 32 || code === 9 || code === 10

/**
 * Inline formulas. As in Pandoc, a "$" next to a space does not count, and
 * neither does a closing one in front of a digit, so "$5 and $10" stays text.
 */
export const inlineMath: MarkdownConfig = {
  defineNodes: ['InlineMath', 'InlineMathMark'],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'Emphasis',
      parse(cx, next, start) {
        if (next !== DOLLAR) return -1
        const size = cx.char(start + 1) === DOLLAR ? 2 : 1
        const from = start + size
        if (isSpace(cx.char(from)) || cx.char(from) === DOLLAR) return -1
        for (let pos = from; pos < cx.end; pos++) {
          const code = cx.char(pos)
          if (code === 10) return -1
          if (code === 92) pos++
          else if (code === DOLLAR) {
            const after = cx.char(pos + size)
            const closes = size === 1 || cx.char(pos + 1) === DOLLAR
            if (!closes || isSpace(cx.char(pos - 1)) || (after >= 48 && after <= 57)) return -1
            return cx.addElement(
              cx.elt('InlineMath', start, pos + size, [
                cx.elt('InlineMathMark', start, from),
                cx.elt('InlineMathMark', pos, pos + size),
              ]),
            )
          }
        }
        return -1
      },
    },
  ],
}

const opensBlock = (line: Line) => line.indent < line.baseIndent + 4 && /^\$\$\s*$/.test(line.text.slice(line.pos))

/** Formulas with "$$" on lines of their own, or as a whole paragraph. */
export const blockMath: MarkdownConfig = {
  defineNodes: [{ name: 'BlockMath', block: true }, 'BlockMathMark'],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'FencedCode',
      endLeaf: (_cx, line) => opensBlock(line),
      parse(cx: BlockContext, line: Line) {
        if (!opensBlock(line)) return false
        const from = cx.lineStart + line.pos
        const children: Element[] = [cx.elt('BlockMathMark', from, from + 2)]
        let to = from + 2
        // Lines of the surrounding quote or list have fewer parents than this block.
        while (cx.nextLine() && (line as Line & { depth: number }).depth >= cx.depth) {
          children.push(...line.markers)
          const close = /\$\$\s*$/.exec(line.text)
          if (close && close.index >= line.basePos) {
            const at = cx.lineStart + close.index
            children.push(cx.elt('BlockMathMark', at, at + 2))
            to = at + 2
            cx.nextLine()
            break
          }
          to = cx.lineStart + line.text.length
        }
        cx.addElement(cx.elt('BlockMath', from, to, children))
        return true
      },
      leaf: (_cx, leaf) =>
        /^\$\$\s*[^\s$]/.test(leaf.content)
          ? {
              nextLine: () => false,
              finish(cx, leaf) {
                const text = leaf.content.trimEnd()
                const inner = text.slice(2, -2)
                if (text.length < 5 || !text.endsWith('$$') || inner.includes('$$') || inner.endsWith('\\')) return false
                const to = leaf.start + text.length
                cx.addLeafElement(
                  leaf,
                  cx.elt('BlockMath', leaf.start, to, [
                    cx.elt('BlockMathMark', leaf.start, leaf.start + 2),
                    cx.elt('BlockMathMark', to - 2, to),
                  ]),
                )
                return true
              },
            }
          : null,
    },
  ],
}

/** The usual mistakes in the user's language, everything else as Temml puts it. */
function explain(message: string): string {
  const text = message.replace(/^.*?parse error:?\s*/i, '').replace(/\s+/g, ' ')
  const unknown = /(?:Undefined control sequence|Unsupported function name): ?(\\?[a-z@]+|\S)/i.exec(text)
  if (unknown) return t('math.unknown', { name: unknown[1]! })
  const environment = /No such environment: ?(\S+)/i.exec(text)
  if (environment) return t('math.unknownEnvironment', { name: environment[1]! })
  const extra = /Expected 'EOF', got '([^']+)'/i.exec(text)
  if (extra) return t('math.extra', { name: extra[1]! })
  const missing = /expected '([^']+)'/i.exec(text)
  if (missing) return t('math.missing', { name: missing[1] === 'EOF' ? t('math.end') : missing[1]! })
  if (/Double superscript/i.test(text)) return t('math.superscripts')
  if (/Double subscript/i.test(text)) return t('math.subscripts')
  return text.slice(0, 160)
}

/** Draws a formula. Returns what is wrong with it, or `null`. */
export function drawMath(source: string, out: HTMLElement, display: boolean): string | null {
  const target = document.createElement('span')
  try {
    temml.render(source, target, { displayMode: display, throwOnError: true, trust: false })
  } catch (error) {
    return t('math.wrong', { reason: explain(error instanceof Error ? error.message : String(error)) })
  }
  out.replaceChildren(...target.childNodes)
  return null
}

/** The LaTeX inside an inline formula, and whether it is written with "$$". */
export function inlineSource(state: EditorState, node: SyntaxNode): { source: string; display: boolean } {
  const [open, close] = node.getChildren('InlineMathMark')
  return { source: state.sliceDoc(open!.to, close!.from), display: open!.to - open!.from === 2 }
}

export class MathWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly display: boolean,
  ) {
    super()
  }

  override eq(other: MathWidget) {
    return other.source === this.source && other.display === this.display
  }

  override toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-math'
    const problem = drawMath(this.source, el, this.display)
    if (problem) {
      el.classList.add('cm-md-math-wrong')
      el.textContent = this.source
      el.title = problem
    }
    return el
  }

  override ignoreEvent() {
    return false
  }
}

/** The inline formula with the cursor, drawn below its source. */
function formulaAtCursor(state: EditorState): Tooltip | null {
  const { main } = state.selection
  if (!main.empty) return null
  const tree = syntaxTree(state)
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(main.head, side); node; node = node.parent) {
      if (node.name !== 'InlineMath') continue
      const { source, display } = inlineSource(state, node)
      return {
        pos: node.from,
        above: false,
        create() {
          const dom = document.createElement('div')
          dom.className = 'cm-md-mathpeek'
          const problem = drawMath(source, dom, display)
          if (problem) {
            dom.classList.add('cm-md-problem')
            dom.textContent = problem
          }
          return { dom }
        },
      }
    }
  }
  return null
}

export const mathPeek = StateField.define<Tooltip | null>({
  create: formulaAtCursor,
  update: (value, tr) =>
    tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? formulaAtCursor(tr.state) : value,
  provide: (field) => showTooltip.from(field),
})

