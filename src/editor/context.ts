import { Facet, StateEffect } from '@codemirror/state'

export interface EditorContext {
  /** Turns an image path from the document into something an <img> can load. */
  resolveImage(src: string): string
  openLink(url: string): void
}

export const editorContext = Facet.define<EditorContext, EditorContext>({
  combine: (values) => values[0] ?? { resolveImage: (s) => s, openLink: () => {} },
})

/** Asks the live preview to recompute what is hidden. */
export const refreshPreview = StateEffect.define<null>()
