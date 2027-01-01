/** Questions about the block structure of a Markdown document. */
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Line, Text } from '@codemirror/state'
import { IterMode, type SyntaxNode } from '@lezer/common'

export type MarkerKind = 'quote' | 'bullet' | 'number' | 'task' | 'heading'

export interface Marker {
  kind: MarkerKind
  /** The marker itself, without surrounding white space. */
  from: number
  to: number
  /** End of the marker including the white space that belongs to it. */
  end: number
  text: string
}

/** The Markdown syntax at the start of a line that decides what kind of line it is. */
export interface LinePrefix {
  from: number
  /** Where the text of the line starts. Equals `from` when there is no prefix. */
  to: number
  markers: Marker[]
  quoteDepth: number
  listDepth: number
  /** Innermost leaf block this line belongs to. */
  block: SyntaxNode | null
}

const LEAF_BLOCKS =
  /^(ATXHeading\d|SetextHeading\d|FencedCode|CodeBlock|HTMLBlock|CommentBlock|ProcessingInstructionBlock|HorizontalRule|Table|LinkReference|Paragraph|Task|BlockMath)$/
const CODE_BLOCKS = /^(FencedCode|CodeBlock|HTMLBlock|CommentBlock|ProcessingInstructionBlock|Table|BlockMath)$/

const spacesAt = (text: string, at: number) => /^[ \t]*/.exec(text.slice(at))![0].length

export function linePrefix(state: EditorState, line: Line): LinePrefix {
  const tree = syntaxTree(state)
  const { text, from } = line
  const markers: Marker[] = []
  let pos = 0
  let open = line.to > from && from >= frontmatterEnd(state.doc)

  if (open) {
    tree.iterate({
      from,
      to: line.to,
      mode: IterMode.IgnoreMounts,
      enter(node) {
        if (!open) return false
        if (node.from < from) return
        const kind = markerKind(node.name, node.node)
        if (!kind) return
        const start = node.from - from
        const after = node.to - from
        if (start < pos || text.slice(pos, start).trim()) {
          open = false
          return false
        }
        const gap = spacesAt(text, after)
        // "-" or "#" without a following space is still being typed.
        if (kind !== 'quote' && gap === 0) {
          open = false
          return false
        }
        const own = kind === 'quote' ? Math.min(gap, 1) : gap > 4 ? 1 : gap
        pos = after + own
        markers.push({ kind, from: node.from, to: node.to, end: from + pos, text: text.slice(start, after) })
        if (kind === 'heading') open = false
        return
      },
    })
  }

  const contentAt = pos + spacesAt(text, pos)
  const last = markers[markers.length - 1]
  const probe = contentAt < text.length ? from + contentAt : last ? last.from : from
  let quoteDepth = 0
  let listDepth = 0
  let block: SyntaxNode | null = null
  for (let n: SyntaxNode | null = tree.resolve(probe, 1); n; n = n.parent) {
    if (n.name === 'Blockquote') quoteDepth++
    else if (n.name === 'BulletList' || n.name === 'OrderedList') listDepth++
    else if (!block && LEAF_BLOCKS.test(n.name)) block = n
  }

  // Indentation that only says "still the same list item".
  const inCode = block !== null && CODE_BLOCKS.test(block.name)
  if (listDepth > 0 && !inCode && contentAt < text.length && !markers.some((m) => m.kind !== 'quote')) {
    pos = contentAt
  }
  return { from, to: from + pos, markers, quoteDepth, listDepth, block }
}

function markerKind(name: string, node: SyntaxNode): MarkerKind | null {
  switch (name) {
    case 'QuoteMark':
      return 'quote'
    case 'ListMark':
      return node.parent?.parent?.name === 'OrderedList' ? 'number' : 'bullet'
    case 'TaskMarker':
      return 'task'
    case 'HeaderMark':
      return node.parent?.name.startsWith('ATXHeading') && node.parent.from === node.from ? 'heading' : null
    default:
      return null
  }
}

/** Heading level of a block, or 0. */
export function headingLevel(state: EditorState, block: SyntaxNode | null): number {
  const match = block && /^(ATX|Setext)Heading(\d)$/.exec(block.name)
  if (!match) return 0
  if (match[1] === 'Setext') {
    // A single "-" under a paragraph is nearly always a list being started.
    const mark = block!.lastChild
    if (mark && state.sliceDoc(mark.from, mark.to) === '-') return 0
  }
  return Number(match[2])
}

const frontmatterCache = new WeakMap<Text, number>()

/** End of a leading YAML block, or 0 when there is none. */
export function frontmatterEnd(doc: Text): number {
  let end = frontmatterCache.get(doc)
  if (end === undefined) {
    end = 0
    if (doc.lines > 2 && doc.line(1).text.trimEnd() === '---' && doc.line(2).text.trim()) {
      for (let n = 2; n <= Math.min(doc.lines, 300); n++) {
        const line = doc.line(n)
        if (/^(---|\.\.\.)\s*$/.test(line.text)) {
          end = line.to
          break
        }
      }
    }
    frontmatterCache.set(doc, end)
  }
  return end
}

export function childrenNamed(node: SyntaxNode, name: string): SyntaxNode[] {
  return node.getChildren(name)
}

/** Destination of an inline link or image, with brackets and escapes removed. */
export function linkTarget(state: EditorState, node: SyntaxNode): string | null {
  const url = node.name === 'URL' ? node : node.getChild('URL')
  if (!url) return null
  let text = state.sliceDoc(url.from, url.to)
  if (text.startsWith('<') && text.endsWith('>')) text = text.slice(1, -1)
  text = text.replace(/\\([!-/:-@[-`{-~])/g, '$1')
  if (node.name === 'URL' && !/^[a-z][a-z\d+.-]*:/i.test(text)) {
    return text.includes('@') ? `mailto:${text}` : `http://${text}`
  }
  return text
}
