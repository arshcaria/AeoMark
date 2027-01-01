import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('starts with an empty document', async () => {
  const html = readFileSync('index.html', 'utf8')
  document.body.innerHTML = /<body>([\s\S]*?)<script/.exec(html)![1]!
  await import('../src/main')
  expect(document.title).toBe('未命名 - AeoMark')
  expect(document.querySelector('.cm-live .cm-placeholder')).not.toBeNull()
  expect(document.getElementById('format')!.textContent).toBe('UTF-8 · LF')
  expect(document.querySelectorAll('#menu button').length).toBeGreaterThan(10)
})
