import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EM_DASH,
  EM_DASH_ALLOW_FILE,
  EM_DASH_ALLOW_LINE,
  EM_DASH_FIX,
  fixEmDashes,
  fixLine,
  proseEmDashColumns,
  renderFinding,
  scanEmDashes,
  toProse,
  windowLine,
} from '../../../../.vowen/scripts/prose/em-dash.mts'

test('toProse strips code spans, HTML comments to a fixed point, and empty table cells', () => {
  assert.equal(EM_DASH, '—')
  const nested = 'a <!-<!-- z -->- b — c --> d — e'
  const nestedProse = toProse(nested)
  assert.equal(nestedProse.text, 'a  d — e')
  const dashIndex = nestedProse.text.indexOf(EM_DASH)
  assert.equal(nested[nestedProse.columns[dashIndex]!], EM_DASH)

  const codeAndTable = 'lead `code — span` | — | tail — end | —'
  assert.deepEqual(proseEmDashColumns(codeAndTable), [
    codeAndTable.lastIndexOf('tail —') + 5,
  ])

  const nonEmptyCell = '| hello — world |'
  assert.deepEqual(proseEmDashColumns(nonEmptyCell), [
    nonEmptyCell.indexOf(EM_DASH),
  ])
})

test('scanEmDashes respects allow-file, allow-line, and backtick/tilde fences', () => {
  assert.deepEqual(
    scanEmDashes(`Intro — dash\n${EM_DASH_ALLOW_FILE}\nOutro — dash`),
    [],
  )

  const content = [
    'First — prose — line',
    `Allowed — line ${EM_DASH_ALLOW_LINE}`,
    '```md',
    'Inside backtick — fence',
    '```',
    '  ~~~txt',
    'Inside tilde — fence',
    '  ~~~',
    'After — fence',
  ].join('\r\n')

  const findings = scanEmDashes(content)
  assert.deepEqual(findings, [
    { column: 7, line: 1, text: 'First — prose — line' },
    { column: 15, line: 1, text: 'First — prose — line' },
    { column: 7, line: 9, text: 'After — fence' },
  ])
})

test('windowLine and renderFinding format short and long windowed lines accurately', () => {
  const short = windowLine('abc — def', 5)
  assert.deepEqual(short, {
    caret: '    ^',
    text: 'abc — def',
  })

  const headLine = `start — ${'a'.repeat(120)}`
  const headWin = windowLine(headLine, 7)
  assert.equal(headWin.text.startsWith('start — '), true)
  assert.equal(headWin.text.endsWith('…'), true)
  assert.equal(headWin.caret, '      ^')

  const midLine = `${'a'.repeat(80)} — ${'b'.repeat(80)}`
  const midWin = windowLine(midLine, 82)
  assert.equal(midWin.text.startsWith('…'), true)
  assert.equal(midWin.text.endsWith('…'), true)
  assert.equal(midWin.text[midWin.caret.length - 1], EM_DASH)

  const tailLine = `${'a'.repeat(120)} — end`
  const tailWin = windowLine(tailLine, 122)
  assert.equal(tailWin.text.startsWith('…'), true)
  assert.equal(tailWin.text.endsWith(' — end'), true)
  assert.equal(tailWin.text[tailWin.caret.length - 1], EM_DASH)

  assert.deepEqual(
    renderFinding('docs/a.md', { column: 5, line: 3, text: 'abc — def' }),
    [
      '  ✗ docs/a.md:3:5',
      '      abc — def',
      '          ^',
      `      Fix: ${EM_DASH_FIX}.`,
    ],
  )
})

test('fixLine and fixEmDashes replace only prose em-dashes and preserve UTF-16 offsets', () => {
  const unchanged = 'plain `—` <!-- — --> | — |'
  assert.equal(fixLine(unchanged), unchanged)

  const astral = '🚨 alert — check `keep — this` — done'
  assert.equal(fixLine(astral), '🚨 alert - check `keep — this` - done')

  const cleanDoc = 'no dashes\n```ts\nconst x = "—"\n```'
  assert.deepEqual(fixEmDashes(cleanDoc), {
    changed: 0,
    content: cleanDoc,
  })

  const dirtyDoc = [
    'Line — one',
    `Keep — two ${EM_DASH_ALLOW_LINE}`,
    '```',
    'Fence — three',
    '```',
    '~~~',
    'Fence — four',
    '~~~',
    'Line — five',
  ].join('\r\n')

  assert.deepEqual(fixEmDashes(dirtyDoc), {
    changed: 2,
    content: [
      'Line - one',
      `Keep — two ${EM_DASH_ALLOW_LINE}`,
      '```',
      'Fence — three',
      '```',
      '~~~',
      'Fence — four',
      '~~~',
      'Line - five',
    ].join('\n'),
  })
})
