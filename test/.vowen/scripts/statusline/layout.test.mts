import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  fitStatuslineParts,
  statuslineCellWidth,
  statuslinePlainText,
  truncateStatuslineText,
} from '../../../../.vowen/scripts/statusline/layout.mts'
import type { StatuslinePart } from '../../../../.vowen/scripts/statusline/layout.mts'

describe('statusline/layout', () => {
  it('strips OSC links (BEL and ST), CSI sequences, and control characters', () => {
    const oscBel = '\u001B]8;;https://example.com\u0007docs\u001B]8;;\u0007'
    const oscSt = '\u001B]8;;https://example.com\u001B\\api\u001B]8;;\u001B\\'
    const csiAndCtrl = '\u001B[32mhello\u001B[0m\u0000\u0007\u007F\u009F'
    assert.equal(
      statuslinePlainText(`${oscBel} ${oscSt} ${csiAndCtrl}`),
      'docs api hello',
    )
  })

  it('measures cell width across ASCII, wide chars, combining marks, ZWJ, and flags', () => {
    assert.equal(statuslineCellWidth('abc'), 3)
    assert.equal(statuslineCellWidth('漢한🚀⌚'), 8)
    // Standalone zero-width code points at the start have width 0.
    assert.equal(statuslineCellWidth('\u200B\u0301a'), 1)
    // Combining mark, bidi/joiner/tag zero-width chars, and skin-tone modifiers attach to previous cluster.
    assert.equal(
      statuslineCellWidth('e\u0301\u202A\u2060\u{E0067}👍\u{1F3FD}'),
      3,
    )
    // Variation selector 0xFE0F widens the previous cluster to 2 cells.
    assert.equal(statuslineCellWidth('\u2764\uFE0F'), 2)
    // ZWJ sequences form one cluster of width 2.
    assert.equal(statuslineCellWidth('👩\u200D💻'), 2)
    // Regional indicator pairs merge into a single flag cluster of width 2.
    assert.equal(statuslineCellWidth('🇺🇸'), 2)
  })

  it('truncates text cleanly to terminal column limits', () => {
    assert.equal(truncateStatuslineText('\u001B[31mabc\u001B[0m', 5), 'abc')
    assert.equal(truncateStatuslineText('abcdef', 0), '')
    assert.equal(truncateStatuslineText('abcdef', -4), '')
    assert.equal(truncateStatuslineText('abcdef', 4.9), 'abc…')
    assert.equal(truncateStatuslineText('a漢b', 3), 'a…')
  })

  it('fits parts at full width, compact fallback, truncated single part, and priority subset', () => {
    assert.deepEqual(fitStatuslineParts([]), [])

    const parts: StatuslinePart[] = [
      { compact: 'm', id: 'model', priority: 10, text: 'model-long' },
      { compact: 'c', id: 'ctx', priority: 5, text: 'context-long' },
      { id: 'tail', priority: 10, text: 'tail' },
    ]

    // Fits within default 120 columns (and when columns is non-finite).
    assert.deepEqual(
      fitStatuslineParts(parts).map(part => part.text),
      ['model-long', 'context-long', 'tail'],
    )
    assert.deepEqual(
      fitStatuslineParts(parts, { columns: Number.NaN }).map(part => part.text),
      ['model-long', 'context-long', 'tail'],
    )

    // Exceeds limit at full width, fits compact subset ordered by priority then original index.
    const subset = fitStatuslineParts(parts, { columns: 8 })
    assert.deepEqual(
      subset.map(part => [part.id, part.text]),
      [
        ['model', 'm'],
        ['tail', 'tail'],
      ],
    )

    // Highest priority part alone exceeds limit -> truncated single part returned.
    const single = fitStatuslineParts(
      [
        { id: 'low', priority: 1, text: 'lo' },
        { id: 'high', priority: 20, text: 'abcdefghij' },
      ],
      { columns: 5 },
    )
    assert.deepEqual(
      single.map(part => [part.id, part.text]),
      [['high', 'abcd…']],
    )
  })
})
