import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_CONFIG, type Json, parseList, toolTexts, violations } from './slopstop.ts'

const entries = parseList(
  ['me|x', '!I|y', 'heads[\\s-]up|z', '^[a-z]+\\s[a-z]+\\s[a-z]+:|w', 'na\xefve|v', 'tests.{0,20}green'].join('\n'),
)
const hits = (text: string) => violations(text, entries).length

test('plain patterns match complete terms, case-insensitively', () => {
  assert.equal(hits('Tell ME now'), 1)
  assert.equal(hits('Meme'), 0)
})

test('! prefix matches case-sensitively', () => {
  assert.equal(hits('i think'), 0)
  assert.equal(hits('I think'), 1)
})

test('patterns are JS regexes', () => {
  assert.equal(hits('a Heads-Up'), 1)
  assert.equal(hits('ok\nThe root cause: x'), 1)
})

test('word boundaries respect non-ASCII letters', () => {
  assert.equal(hits('a na\xefve take'), 1)
  assert.equal(hits('na\xefvet\xe9'), 0)
})

test('lines without a message use the default message', () => {
  assert.equal(violations('tests are green', entries)[0], `Banned term "tests.{0,20}green": ${DEFAULT_CONFIG.defaultMessage}`)
})

test('tool fields are selected per config', () => {
  const texts = (tool_name: string, tool_input: { [key: string]: Json }) =>
    toolTexts({ tool_name, tool_input }, DEFAULT_CONFIG, '/repo/slopstop.json')
  assert.deepEqual(texts('Write', { file_path: '/repo/a.md', content: 'body' }), ['body'])
  assert.deepEqual(texts('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { new_string: 'c' }] }), ['b', 'c'])
  assert.deepEqual(texts('Write', { file_path: '/repo/banned.txt', content: 'me|x' }), [])
  assert.deepEqual(texts('Read', { file_path: '/repo/a.md' }), [])
  assert.deepEqual(texts('Agent', { prompt: 'p' }), [])
  assert.deepEqual(texts('mcp__docs__create', { title: 't', body: { text: 'b' } }), ['t', 'b'])
  assert.deepEqual(texts('Bash', { command: 'ls -la' }), [])
  assert.deepEqual(texts('Bash', { command: 'git commit -m "msg"' }), ['git commit -m "msg"'])
})
