import { describe, expect, it } from 'vitest'
import { indent, insertCodeBlock, insertLink, insertTable, markdownKeys, setHeading, toggleInline, toggleLines } from '../src/editor/commands'
import { run } from './helpers'
import type { StateCommand } from '@codemirror/state'

const press = (key: string, marked: string, shift = false) => {
  for (const binding of markdownKeys.filter((b) => b.key === key)) {
    const command = (shift ? binding.shift : binding.run) as unknown as StateCommand | undefined
    const result = command && run(marked, command)
    if (result) return result
  }
  return false
}

describe('formatting', () => {
  const bold = toggleInline('StrongEmphasis')
  it('adds and removes emphasis', () => {
    expect(run('a ¦b¦ c', bold)).toBe('a **¦b¦** c')
    expect(run('a **¦b¦** c', bold)).toBe('a ¦b¦ c')
    expect(run('a **b¦c** d', bold)).toBe('a b¦c d')
    expect(run('a ¦', bold)).toBe('a **¦**')
  })
  it('keeps spaces outside and skips prefixes', () => {
    expect(run('a¦ b ¦c', bold)).toBe('a **¦b¦** c')
    expect(run('¦- a\n- b¦', bold)).toBe('- **¦a**\n- **b¦**')
  })
  it('sets and clears headings', () => {
    expect(run('标¦题', setHeading(2))).toBe('## 标¦题')
    expect(run('# 标¦题', setHeading(3))).toBe('### 标¦题')
    expect(run('# 标¦题', setHeading(0))).toBe('标¦题')
  })
  it('toggles lists and quotes', () => {
    expect(run('¦a\nb¦', toggleLines('number'))).toContain('1. ')
    expect(run('- a¦', toggleLines('task'))).toBe('- [ ] a¦')
    expect(run('- [ ] a¦', toggleLines('bullet'))).toBe('- a¦')
    expect(run('- a¦', toggleLines('bullet'))).toBe('a¦')
    expect(run('a¦', toggleLines('quote'))).toBe('> a¦')
    expect(run('> a¦', toggleLines('quote'))).toBe('a¦')
  })
  it('inserts links and blocks', () => {
    expect(run('¦文字¦', insertLink)).toBe('[文字](¦)')
    expect(run('¦https://a.b¦', insertLink)).toBe('[¦](https://a.b)')
    expect(run('a¦\nb', insertCodeBlock)).toBe('a\n\n```¦\n\n```\n\nb')
    expect(run('¦', insertTable)).toMatch(/^\| ¦列 1/)
  })
})

describe('keys', () => {
  it('Enter continues and ends lists', () => {
    expect(press('Enter', '- a¦')).toBe('- a\n- ¦')
    expect(press('Enter', '1. a¦')).toBe('1. a\n2. ¦')
    expect(press('Enter', '- [x] a¦')).toBe('- [x] a\n- [ ] ¦')
    expect(press('Enter', '- a\n- ¦')).toBe('- a\n¦')
  })
  it('Enter completes a code block', () => {
    expect(press('Enter', '```js¦')).toBe('```js\n¦\n```')
    expect(press('Enter', '- ```js¦')).toBe('- ```js\n  ¦\n  ```')
    expect(press('Enter', '```js\na\n```¦')).toBe(false)
  })
  it('Backspace removes the prefix', () => {
    expect(press('Backspace', '## ¦a')).toBe('¦a')
    expect(press('Backspace', '- ¦a')).toBe('¦a')
    expect(press('Backspace', '- [ ] ¦a')).toBe('- ¦a')
    expect(press('Backspace', '> ¦a')).toBe('¦a')
    expect(press('Backspace', '- a\n  - ¦b')).toBe('- a\n- ¦b')
    expect(press('Backspace', 'x¦a')).toBe(false)
  })
  it('Tab nests list items with their children', () => {
    expect(press('Tab', '- a\n- b¦\n  - c')).toBe('- a\n  - b¦\n    - c')
    expect(press('Tab', '1. a\n2. b¦')).toBe('1. a\n   2. b¦')
    expect(press('Tab', '- a\n  - b¦', true)).toBe('- a\n- b¦')
    expect(run('- a¦', indent)).toBe('- a¦')
    expect(press('Tab', 'a¦')).toBe('a\t¦')
  })
})
