/** Draws Mermaid diagrams. The library is large, so it is only loaded when needed. */
import type { Mermaid } from 'mermaid'
import { locale, t } from '../i18n'
import { isDark } from '../settings'

export type Drawing = { svg: string } | { problem: string }

function settings(dark: boolean) {
  const c = dark
    ? { bg: '#1d1f22', node: '#2c3035', line: '#5d636b', text: '#d9d8d4', muted: '#969a9f', panel: '#26292d', accent: '#e8a13a', soft: '#3a3122' }
    : { bg: '#fdfcfa', node: '#ffffff', line: '#a9a498', text: '#2a2d31', muted: '#6d7076', panel: '#f4f2ed', accent: '#a35f00', soft: '#fbf1df' }
  return {
    startOnLoad: false,
    // Documents are untrusted: no scripts, no click handlers.
    securityLevel: 'strict' as const,
    suppressErrorRendering: true,
    theme: 'base' as const,
    fontFamily: 'MiSans, ui-sans-serif, system-ui, sans-serif',
    themeVariables: {
      darkMode: dark,
      fontSize: '14px',
      fontFamily: 'MiSans, ui-sans-serif, system-ui, sans-serif',
      background: c.bg,
      mainBkg: c.node,
      primaryColor: c.node,
      primaryBorderColor: c.line,
      primaryTextColor: c.text,
      secondaryColor: c.soft,
      secondaryBorderColor: c.accent,
      secondaryTextColor: c.text,
      tertiaryColor: c.panel,
      tertiaryBorderColor: c.line,
      tertiaryTextColor: c.text,
      textColor: c.text,
      lineColor: c.muted,
      edgeLabelBackground: c.bg,
      noteBkgColor: c.soft,
      noteBorderColor: c.accent,
      noteTextColor: c.text,
      clusterBkg: c.panel,
      clusterBorder: c.line,
    },
  }
}

let library: Promise<Mermaid> | null = null
let preparedFor: boolean | null = null
const drawn = new Map<string, Drawing>()
let queue: Promise<unknown> = Promise.resolve()
let serial = 0

const keyOf = (source: string) => `${isDark()} ${locale()}\n${source}`

/** A diagram that was drawn before, so that it appears at once. */
export const drawnBefore = (source: string) => drawn.get(keyOf(source))

/** Mermaid can only draw one diagram at a time. */
export function drawDiagram(source: string): Promise<Drawing> {
  const result = queue.then(() => draw(source))
  queue = result.catch(() => {})
  return result
}

async function draw(source: string): Promise<Drawing> {
  const dark = isDark()
  const key = keyOf(source)
  const known = drawn.get(key)
  if (known) return known
  let result: Drawing
  // Needs a place on the page for measuring text.
  const room = document.body.appendChild(document.createElement('div'))
  room.className = 'diagram-room'
  try {
    library ??= import('mermaid').then((module) => module.default)
    const mermaid = await library
    if (preparedFor !== dark) {
      mermaid.initialize(settings(dark))
      preparedFor = dark
    }
    await mermaid.parse(source)
    result = { svg: (await mermaid.render(`diagram-${++serial}`, source, room)).svg }
  } catch (error) {
    if (!(await library?.catch(() => null))) {
      library = null
      return { problem: t('diagram.loadFailed') }
    }
    result = { problem: explain(error) }
  } finally {
    room.remove()
  }
  if (drawn.size > 200) drawn.delete(drawn.keys().next().value!)
  drawn.set(key, result)
  return result
}

function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String((error as { str?: string })?.str ?? error)
  const line = /(?:error on line|at line|line:)\s*(\d+)/i.exec(message)?.[1]
  if (line) return t('diagram.wrongLine', { line })
  if (/No diagram type detected/i.test(message)) return t('diagram.noType')
  return t('diagram.wrong', { reason: message.replace(/\s+/g, ' ').slice(0, 120) })
}
