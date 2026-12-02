import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import {
  normalizeKeyframes,
  terminalSize,
  contentRows,
  captureFrame,
  frameSvg,
  staticSvg,
  animatedSvg,
  systemFontAnimation,
} from '../../../../scripts/testing/terminal/capture.mts'

test('terminal dimensions use the actual terminal, then environment, then CI defaults', () => {
  assert.deepEqual(
    terminalSize({ columns: 123, rows: 41 }, { COLUMNS: '80', LINES: '24' }),
    { cols: 123, rows: 41 },
  )
  assert.deepEqual(
    terminalSize(
      { columns: undefined, rows: undefined } as NodeJS.WriteStream,
      { COLUMNS: '90', LINES: '28' },
    ),
    { cols: 90, rows: 28 },
  )
  assert.deepEqual(
    terminalSize({ columns: 0, rows: -1 }, { COLUMNS: 'NaN', LINES: '99999' }),
    { cols: 100, rows: 30 },
  )
})

test('static SVG trims only trailing empty rows without resizing or reflowing the terminal', async () => {
  const term = createTerminal({
    backend: createXtermBackend(),
    cols: 80,
    rows: 24,
  })
  try {
    term.feed('\x1b[?25lhello\r\n界🐸')
    const frame = captureFrame(term)
    assert.equal(frame.usedRows, 2)
    assert.match(staticSvg(frame), /viewBox="0 0 804 116"/)
    assert.equal(term.rows, 24)
    assert.equal(term.cell(1, 0).char, '界')
    term.feed('\x1b[10;1H\x1b[44m    \x1b[0m')
    assert.equal(
      captureFrame(term).usedRows,
      10,
      'colored empty cells are visible content',
    )
    term.feed('\x1b[14;1H\x1b[?25h')
    assert.equal(captureFrame(term).usedRows, 14, 'visible cursor is preserved')
  } finally {
    await term.close()
  }
})

test('animated SVG uses one shared cropped height and retains frame timing after SVGO', async () => {
  const term = createTerminal({
    backend: createXtermBackend(),
    cols: 80,
    rows: 24,
  })
  try {
    term.feed('\x1b[?25lfirst')
    const first = captureFrame(term, 300)
    term.feed('\x1b[5;1Hlast')
    const second = captureFrame(term, 700)
    assert.equal(first.usedRows, 1)
    assert.equal(second.usedRows, 5)
    const svg = animatedSvg([first, second])
    assert.match(svg, /(?:height="176"|viewBox="0 0 804 176")/)
    assert.match(svg, /@keyframes/)
    assert.match(svg, /first/)
    assert.match(svg, /last/)
    assert.match(svg, /1s/)
    assert.throws(() => animatedSvg([]), /at least one/)
    assert.throws(
      () => animatedSvg([first, { ...second, cols: 100 }]),
      /separate animation/,
    )
  } finally {
    await term.close()
  }
})

test('Termless keyframe separators remain valid browser CSS', () => {
  assert.equal(
    normalizeKeyframes(
      '@keyframes f { 0% { opacity: 0 }; 100% { opacity: 1 } }',
    ),
    '@keyframes f { 0% { opacity: 0 } 100% { opacity: 1 } }',
  )
})

test('content rows preserve colored, inverse, underlined, and cursor rows with padding', () => {
  const plain = { char: ' ', bg: { r: 1, g: 2, b: 3 } }
  const rows = [
    [plain],
    [{ ...plain, bg: { r: 4, g: 2, b: 3 } }],
    [{ ...plain, inverse: true }],
    [{ ...plain, underline: 'single' }],
    [plain],
  ]
  const hidden = { visible: false, row: 0, col: 0 }
  assert.equal(contentRows(rows as never, hidden as never), 4)
  assert.equal(contentRows(rows as never, hidden as never, 2), 5)
  assert.equal(contentRows([[plain], [plain]] as never, hidden as never), 1)
  assert.equal(
    contentRows(
      [[plain], [plain]] as never,
      { ...hidden, visible: true, row: 1 } as never,
    ),
    2,
  )
})

test('frame SVG crops a captured grid without changing the saved frame', async () => {
  const term = createTerminal({
    backend: createXtermBackend(),
    cols: 80,
    rows: 24,
  })
  try {
    term.feed('\x1b[?25lfirst\x1b[5;1Hfooter')
    const frame = captureFrame(term)
    const originalRows = frame.lines.length
    const svg = frameSvg(frame, 2)
    assert.match(svg, /viewBox="0 0 804 116"/)
    assert.equal(frame.lines.length, originalRows)
    assert.equal(frame.usedRows, 5)
  } finally {
    await term.close()
  }
})

test('animation plugin removes embedded fonts and normalizes keyframe separators', () => {
  const plugin = systemFontAnimation()
  const visitor = plugin.fn?.(null as never)?.element?.enter
  assert.ok(visitor)
  const font = {
    name: 'style',
    children: [{ type: 'text', value: '@font-face { font-family: embedded }' }],
  }
  const css = {
    name: 'style',
    children: [
      {
        type: 'text',
        value: '@keyframes fade { 0% { opacity: 0 }; 100% { opacity: 1 } }',
      },
    ],
  }
  const other = { name: 'g', children: [] as unknown[] }
  const parent = { children: [font, css, other] }
  visitor(font as never, parent as never)
  visitor(css as never, parent as never)
  assert.deepEqual(parent.children, [css, other])
  assert.equal(
    (css.children[0] as { value: string }).value,
    '@keyframes fade { 0% { opacity: 0 } 100% { opacity: 1 } }',
  )
})
