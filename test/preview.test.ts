import { describe, expect, it } from 'vitest'
import { frontmatterEnd, linePrefix } from '../src/editor/structure'
import { at, visible } from './helpers'

const seen = (marked: string) => visible(at(marked))

describe('inline syntax', () => {
  it('is hidden away from the cursor', () => {
    expect(seen('¦x **粗体** *斜体* ~~删除~~ `代码` [链接](http://a.b "t") \\*')).toBe('x 粗体 斜体 删除 代码 链接 *')
  })
  it('appears when the cursor touches either side', () => {
    expect(seen('x **粗¦体** *斜体*')).toBe('x **粗体** 斜体')
    expect(seen('x ¦**粗体**')).toBe('x **粗体**')
    expect(seen('x **粗体**¦')).toBe('x **粗体**')
    expect(seen('x [链¦接](u)')).toBe('x [链接](u)')
  })
  it('stays hidden inside a larger selection', () => {
    expect(seen('¦x **粗体** y¦')).toBe('x 粗体 y')
  })
  it('handles nesting', () => {
    expect(seen('¦x **a *b* `c`** [**d**](u)')).toBe('x a b c d')
  })
  it('leaves brackets that are not links alone', () => {
    expect(seen('¦x [注] [a][b] []()')).toBe('x [注] [a][b] []()')
  })
  it('leaves code and unsupported syntax alone', () => {
    expect(seen('¦x `**a**` H~2~O x^2^ :smile:')).toBe('x **a** H~2~O x^2^ :smile:')
  })
  it('shows images, also inside links', () => {
    expect(seen('¦x ![a](b.png)')).toBe('x ⟨Image⟩')
    expect(seen('¦x [![a](b.png)](u)')).toBe('x ⟨Image⟩')
    expect(seen('x ![a¦](b.png)')).toBe('x ![a](b.png)')
  })
})

describe('line prefixes', () => {
  it('replaces markers with widgets', () => {
    expect(seen('¦a\n\n# 标题\n\n- b\n  - [ ] c\n\n1. d\n\n> e')).toBe(
      'a\n\n⟨Prefix⟩标题\n\n⟨Prefix⟩b\n⟨Prefix⟩c\n\n⟨Prefix⟩d\n\n⟨Prefix⟩e',
    )
  })
  it('stays replaced while editing the text, opens when the cursor is in front', () => {
    expect(seen('# ¦标题')).toBe('⟨Prefix⟩标题')
    expect(seen('#¦ 标题')).toBe('# 标题')
  })
  it('waits for the space', () => {
    expect(seen('-¦')).toBe('-')
    expect(seen('#¦')).toBe('#')
    expect(seen('- ¦')).toBe('⟨Prefix⟩')
    expect(seen('#标签¦')).toBe('#标签')
  })
  it('reports depth', () => {
    const state = at('> - a\n>   - b\n>     more')
    const depth = (n: number) => {
      const p = linePrefix(state, state.doc.line(n))
      return [p.quoteDepth, p.listDepth, p.to - p.from]
    }
    expect([depth(1), depth(2), depth(3)]).toEqual([[1, 1, 4], [1, 2, 6], [1, 2, 6]])
  })
  it('does not touch code blocks or indented code in lists', () => {
    expect(seen('¦x\n\n- a\n\n  ```\n  # b\n    c\n  ```')).toContain('  # b\n    c')
  })
})

describe('blocks', () => {
  it('hides fences away from the cursor', () => {
    expect(seen('¦x\n\n```js\n**a**\n```\n')).toBe('x\n\n⟨Language⟩\n**a**\n\n')
    expect(seen('x\n\n```js\n**a¦**\n```\n')).toBe('x\n\n```js\n**a**\n```\n')
  })
  it('draws rules', () => {
    expect(seen('¦x\n\n---\n\ny')).toBe('x\n\n⟨Rule⟩\n\ny')
    expect(seen('x\n\n--¦-\n\ny')).toBe('x\n\n---\n\ny')
  })
  it('recognises front matter and leaves it as it is', () => {
    const text = '---\ntitle: *a*\n# b\n---\n\n*c*'
    expect(seen(`${text}\n\n¦x`)).toBe('---\ntitle: *a*\n# b\n---\n\nc\n\nx')
    expect(frontmatterEnd(at('---\n\na\n\n---').doc)).toBe(0)
    expect(frontmatterEnd(at('---\na: 1\nno end').doc)).toBe(0)
  })
  it('never fails on odd input', () => {
    const parts = ['#', ' ', '-', '>', '`', '```', '\n', '\n\n', '*', '**', '[', '](', ')', '!', '|', '---', '1.', '\t', '    ', '中', '<a>', '\\', '[ ]', '~~', 'http://a.b', '<!--']
    let seed = 11
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 1500; i++) {
      const text = Array.from({ length: random(24) }, () => parts[random(parts.length)]).join('')
      const cut = random(text.length + 1)
      expect(() => seen(`${text.slice(0, cut)}¦${text.slice(cut)}`), JSON.stringify([text, cut])).not.toThrow()
    }
  })
})
