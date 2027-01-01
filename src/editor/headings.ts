/** Lists the headings of a document for the outline. */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { IterMode, type SyntaxNode } from '@lezer/common'
import { frontmatterEnd, headingLevel } from './structure'

export interface Heading {
  level: number
  text: string
  from: number
}

const HIDDEN = /^(HeaderMark|EmphasisMark|StrikethroughMark|CodeMark|LinkMark|LinkTitle|URL|InlineMathMark|HTMLTag|Comment)$/

/** The text a reader sees, without Markdown syntax. */
function plainText(state: EditorState, node: SyntaxNode): string {
  let out = ''
  let pos = node.from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    out += state.sliceDoc(pos, child.from)
    pos = child.to
    const bare = child.name === 'URL' && !/^(Link|Image)$/.test(node.name)
    if (bare) out += state.sliceDoc(child.from, child.to)
    else if (child.name === 'Escape') out += state.sliceDoc(child.from + 1, child.to)
    else if (!HIDDEN.test(child.name)) out += plainText(state, child)
  }
  return out + state.sliceDoc(pos, node.to)
}

/** `complete` is false when a long document is not fully parsed yet. Ask again then. */
export function findHeadings(state: EditorState, timeout = 30): { headings: Heading[]; complete: boolean } {
  const full = ensureSyntaxTree(state, state.doc.length, timeout)
  const headings: Heading[] = []
  const start = frontmatterEnd(state.doc)
  ;(full ?? syntaxTree(state)).iterate({
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === 'Document') return
      const level = node.from >= start ? headingLevel(state, node.node) : 0
      if (level) {
        const text = plainText(state, node.node).replace(/\s+/g, ' ').trim()
        if (text) headings.push({ level, text, from: node.from })
      }
      // Headings inside quotes and lists are not part of the structure.
      return false
    },
  })
  return { headings, complete: full !== null }
}
