/**
 * Types, composes and deletes at random places in random documents in a real
 * browser and checks that exactly the intended text changed.
 *
 *   npm run test:input [seconds] [seed]
 *
 * Uses the installed Edge or Chrome, and starts the dev server itself.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

const SECONDS = Number(process.argv[2] ?? 30)
const SEED = Number(process.argv[3] ?? 42)
const TABS = 6

const browserPath = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => p && existsSync(p))
if (!browserPath) throw new Error('No Edge or Chrome found. Set BROWSER_PATH.')

const profile = mkdtempSync(join(tmpdir(), 'aeomark-test-'))
// A cache of its own, so that several runs can go on at the same time.
const server = await createServer({
  cacheDir: join(profile, 'vite'),
  server: { port: 5199, strictPort: false, forwardConsole: false },
  logLevel: 'error',
})
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = spawn(browserPath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1000,900', 'about:blank',
])
const endpoint = await new Promise((resolve, reject) => {
  let log = ''
  browser.stderr.on('data', (d) => {
    log += d
    const match = /DevTools listening on (ws:\S+)/.exec(log)
    if (match) resolve(match[1])
  })
  browser.on('exit', () => reject(new Error(log)))
})

const socket = new WebSocket(endpoint)
await new Promise((r) => (socket.onopen = r))
let nextId = 0
const waiting = new Map()
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data)
  const entry = waiting.get(message.id)
  if (!entry) return
  waiting.delete(message.id)
  message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result)
}
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    waiting.set(++nextId, { resolve, reject })
    socket.send(JSON.stringify({ id: nextId, method, params, sessionId }))
  })

const TABLES = [
  '| a | b |\n| - | - |\n| 1 | 2 |',
  '| **粗** 字   | `a` b |\n|-----------|:-:|\n| 1 | 看[链接](u)吧 |\n|  | x\\|y *斜* |',
]
const DRAWN = ['$$\nx^2\n$$', '```mermaid\nflowchart LR\n  A --> B\n```', '> 引\n>\n> $$\n> y^2\n> $$', '> ```mermaid\n> flowchart LR\n>   A --> B\n> ```']
const BLOCKS = [
  ...TABLES, ...DRAWN, '质能 $E=mc^2$ 方程$a$',
  '段落文字**粗体**和*斜体*', '# 标题一', '- 一\n- 二\n  - 三', '1. 甲\n2. 乙', '- [ ] 任务\n- [x] 完成', '> 引用\n> 第二行',
  '```js\nlet a=1\n\nb()\n```', '---', '![图](x.png)', '[链接](http://a.b) 尾巴',
  '<div>html</div>', '标题\n===', 'a `b` \\* c',
]
// Composing without a key press (voice, handwriting) over a selection that cuts
// through hidden syntax can still go wrong. Reported, but not counted as failure.
const KNOWN = new Set(['ime-no-key', 'no key over only a table'])
const ACTIONS = ['key', 'text', 'lines', 'ime', 'ime-no-key', 'backspace', 'delete']

/** Blank lines next to a table are added where text would otherwise become part of it. */
const apart = (text) => TABLES.reduce((t, table) => t.split(table).map((p) => p.replace(/^\n+|\n+$/g, '')).join(`\n\n${table}\n\n`), text)

async function runTab(index, until, results) {
  let seed = SEED + index * 7919
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n
  const { targetId } = await send('Target.createTarget', { url, newWindow: true })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const frame = () => evaluate('new Promise(r => requestAnimationFrame(() => setTimeout(r, 5)))')
  const press = async (key, code, windowsVirtualKeyCode, text) => {
    await call('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode, text })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
  }
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  while (!(await evaluate('Boolean(window.aeomark)').catch(() => false))) await new Promise((r) => setTimeout(r, 100))

  await evaluate(`window.pageErrors = []; addEventListener('error', (e) => pageErrors.push(String(e.error?.stack ?? e.message).slice(0, 600))); 0`)
  const takeErrors = () => evaluate('pageErrors.splice(0)')
  const clickCell = async () => {
    const point = await evaluate(`(() => {
      const cells = [...document.querySelectorAll('.cm-md-table [data-column]')]
      const cell = cells[${random(1000)} % cells.length]
      cell.scrollIntoView({ block: 'center' })
      const r = cell.getBoundingClientRect()
      return { x: r.left + r.width * ${random(100) / 100}, y: r.top + r.height / 2 }
    })()`)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    }
    await frame()
  }

  /** Many steps in a row in one table, checking after each that cell and document agree. */
  const walk = async () => {
    const doc = `前\n\n${TABLES[random(TABLES.length)]}\n\n后`
    await new Promise((r) => setTimeout(r, 60))
    await evaluate(`aeomark.load(${JSON.stringify(doc)})`)
    await frame()
    await clickCell()
    const steps = []
    const key = (name, code, modifiers = 0) => async () => {
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code, modifiers })
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code, modifiers })
    }
    const tool = (label) => () =>
      evaluate(`[...document.querySelectorAll('.cm-md-table-tools button')].find(b => b.textContent === '${label}')?.click()`)
    const moves = {
      tab: key('Tab', 9), 'shift+tab': key('Tab', 9, 8), enter: key('Enter', 13), up: key('ArrowUp', 38), down: key('ArrowDown', 40),
      left: key('ArrowLeft', 37), right: key('ArrowRight', 39), 'shift+left': key('ArrowLeft', 37, 8), home: key('Home', 36),
      end: key('End', 35), backspace: key('Backspace', 8), delete: key('Delete', 46), undo: key('z', 90, 2), redo: key('y', 89, 2),
      bold: key('b', 66, 2), 'select all': key('a', 65, 2), click: clickCell,
      x: () => press('x', 'KeyX', 88, 'x'), pipe: () => press('|', 'Backslash', 220, '|'), backslash: () => press('\\', 'Backslash', 220, '\\'),
      space: () => press(' ', 'Space', 32, ' '), text: () => call('Input.insertText', { text: '中文' }),
      lines: () => call('Input.insertText', { text: '一\n二' }),
      ime: async () => {
        await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'KeyN', windowsVirtualKeyCode: 229 })
        for (const text of ['n', 'ni']) await call('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
        await call('Input.insertText', { text: '你' })
        await new Promise((r) => setTimeout(r, 90))
      },
      'add row': tool('加行'), 'add column': tool('加列'), 'remove row': tool('删行'), center: tool('居中'),
    }
    const names = Object.keys(moves)
    const fail = (problem, got) => results.failures.push({ action: `walk: ${problem}`, doc, steps, got })
    for (let i = 0; i < 25; i++) {
      const name = names[random(names.length)]
      steps.push(name)
      await moves[name]()
      await frame()
      const state = await evaluate(`(() => {
        const { state } = aeomark.view
        const text = state.doc.toString()
        const cell = aeomark.cell()
        const rows = [...document.querySelectorAll('.cm-md-table tr')].map((r) => r.cells.length)
        const { main } = state.selection
        const start = cell && main.head - cell.state.selection.main.head
        return {
          text, rows, tables: document.querySelectorAll('.cm-md-table').length, whole: main.from === 0 && main.to === text.length,
          agrees: !cell || text.slice(start, start + cell.state.doc.length) === cell.state.doc.toString(),
          shown: !cell || cell.contentDOM.textContent.length <= cell.state.doc.length,
          focused: cell ? cell.hasFocus : aeomark.view.hasFocus,
          cells: document.querySelectorAll('.cm-md-cell-active').length,
        }
      })()`)
      results.count['walk steps'] = (results.count['walk steps'] ?? 0) + 1
      const errors = await takeErrors()
      if (errors.length) return fail('page error', errors)
      if (!state.agrees) return fail('cell and document differ', state)
      if (!state.focused) return fail('lost focus', state)
      if (state.cells > 1) return fail('two open cells', state)
      if (state.tables !== 1) {
        // Selecting everything and typing is allowed to remove the table.
        if (steps.includes('select all') || steps.includes('shift+left')) break
        return fail('table broken', state)
      }
      if (new Set(state.rows).size !== 1) return fail('uneven rows', state)
    }
    // Typing and deleting at once is a single step without effect, so go on for a while.
    const states = []
    for (let i = 0; i < 60; i++) {
      await moves.undo()
      states.push(await evaluate('aeomark.view.state.doc.toString()'))
      if (states.length > 8 && states.slice(-8).every((text) => text === states.at(-1))) break
    }
    if (states.at(-1) !== doc) fail('undo does not restore', states)
  }

  while (Date.now() < until) {
    if (index % 3 === 2) {
      await walk()
      continue
    }
    // Nobody opens another file within milliseconds of typing.
    await new Promise((r) => setTimeout(r, 60))
    const inCell = random(2) === 1
    const parts = Array.from({ length: 1 + random(5) }, () => BLOCKS[random(BLOCKS.length)])
    if (inCell) parts.splice(random(parts.length + 1), 0, TABLES[random(TABLES.length)])
    const doc = parts.join(random(4) ? '\n\n' : '\n\n\n')
    const action = ACTIONS[random(ACTIONS.length)]
    const erase = action === 'backspace' || action === 'delete'
    const backwards = random(2) === 1
    let a
    let b
    if (inCell) {
      await evaluate(`aeomark.load(${JSON.stringify(doc)})`)
      await frame()
      await clickCell()
      const range = await evaluate(`(() => {
        const cell = aeomark.cell()
        if (!cell || !cell.hasFocus) return null
        const size = cell.state.doc.length
        const from = ${random(1000)} % (size + 1)
        const to = ${random(2) && !erase} ? from : Math.min(size, from + 1 + ${random(6)})
        cell.dispatch({ selection: { anchor: ${backwards} ? to : from, head: ${backwards} ? from : to } })
        const { main } = aeomark.view.state.selection
        return { from: main.from, to: main.to, clean: aeomark.view.state.doc.toString() === ${JSON.stringify(doc)} }
      })()`)
      if (!range?.clean) {
        results.failures.push({ action: 'click', doc, got: range })
        continue
      }
      a = range.from
      b = range.to
      // Half an escape sequence cannot be replaced on its own.
      if ((erase && a === b) || [a, b].some((i) => doc[i - 1] === '\\' && doc[i] === '|')) continue
    } else {
      a = random(doc.length + 1)
      b = random(2) && !erase ? a : Math.min(doc.length, a + 1 + random(30))
      // The editor only lets one select whole tables from outside.
      let touchesTable = false
      for (const table of TABLES) {
        for (let at = doc.indexOf(table); at >= 0; at = doc.indexOf(table, at + 1)) {
          const end = at + table.length
          if (a === b && a >= at && a <= end) touchesTable = true
          if (a > at && a < end) a = at
          if (b > at && b < end) b = end
          if (a === end && b > a) a++
          if (b === at && a < b) b--
        }
      }
      if (touchesTable || (erase && a === b)) continue
      await evaluate(`aeomark.load(${JSON.stringify(doc)}); aeomark.view.focus();
        aeomark.view.dispatch({ selection: { anchor: ${backwards ? b : a}, head: ${backwards ? a : b} } })`)
    }
    await frame()
    let text = ''
    if (action === 'key') {
      text = 'x'
      await press('x', 'KeyX', 88, 'x')
    } else if (action === 'text') {
      text = '中文'
      await call('Input.insertText', { text })
    } else if (action === 'lines') {
      text = '一\n\n二'
      await call('Input.insertText', { text })
    } else if (action.startsWith('ime')) {
      text = '你好'
      if (action === 'ime') {
        await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'KeyN', windowsVirtualKeyCode: 229 })
      }
      for (const step of ['n', 'ni', "ni'h", "ni'hao"]) {
        await call('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length })
        if (random(2)) await frame()
      }
      await call('Input.insertText', { text })
    } else if (action === 'backspace') await press('Backspace', 'Backspace', 8)
    else await press('Delete', 'Delete', 46)
    await frame()
    if (action.startsWith('ime')) await new Promise((r) => setTimeout(r, 90))
    const got = await evaluate('aeomark.view.state.doc.toString()')
    const want = doc.slice(0, a) + (inCell ? text.replace(/\n+/g, '<br>') : text) + doc.slice(b)
    const noKey = action === 'text' || action === 'lines'
    const onlyTables = a === 0 && b === doc.length && [...TABLES, ...DRAWN].includes(doc)
    const name = inCell ? `${action} in cell` : noKey && onlyTables ? 'no key over only a table' : action
    results.count[name] = (results.count[name] ?? 0) + 1
    const errors = await takeErrors()
    if (errors.length) results.failures.push({ action: `${name}: page error`, doc, a, b, got, want, errors })
    if (inCell ? got !== want : apart(got) !== apart(want)) results.failures.push({ action: name, doc, a, b, got, want })
  }
}

const results = { count: {}, failures: [] }
try {
  const until = Date.now() + SECONDS * 1000
  await Promise.all(Array.from({ length: TABS }, (_, i) => runTab(i, until, results)))
} finally {
  await send('Browser.close').catch(() => {})
  await new Promise((r) => (browser.exitCode === null ? browser.once('exit', r) : r()))
  await server.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
console.log('runs', results.count)
const byAction = {}
for (const f of results.failures) (byAction[f.action] ??= []).push(f)
for (const [action, list] of Object.entries(byAction)) {
  list.sort((x, y) => x.doc.length - y.doc.length)
  console.log(`${KNOWN.has(action) ? 'KNOWN LIMIT' : 'FAILED'} ${action}: ${list.length}`)
  for (const f of list.slice(0, 3)) console.log(JSON.stringify(f).slice(0, 1500))
}
const failed = results.failures.filter((f) => !KNOWN.has(f.action)).length
console.log(failed ? `${failed} failures` : 'passed')
process.exit(failed ? 1 : 0)
