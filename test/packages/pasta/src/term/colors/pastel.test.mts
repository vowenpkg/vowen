import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  formatPastelRank,
  PASTEL_RANK_HEX,
  pastelColorizer,
  pastelRankHex,
} from '../../../../../../packages/pasta/src/term/colors/palette/pastel.mts'

describe('pastel rank palette', () => {
  it('maps ranks from fastest mint green to slowest coral rose', () => {
    assert.equal(pastelRankHex(0, 1), PASTEL_RANK_HEX[0])
    assert.equal(pastelRankHex(0, 8), '#6ee7b7')
    assert.equal(pastelRankHex(7, 8), '#fda4af')
  })

  it('wraps text in 24-bit ANSI foreground escapes and respects noColor', () => {
    const colorize = pastelColorizer('#6ee7b7')
    assert.equal(colorize('fast'), '\x1b[38;2;110;231;183mfast\x1b[39m')
    assert.equal(
      formatPastelRank('Acorn AG', 0, 4, { dot: true, noColor: false }),
      '\x1b[38;2;110;231;183m● Acorn AG\x1b[39m',
    )
    assert.equal(
      formatPastelRank('Acorn AG', 0, 4, { dot: true, noColor: true }),
      '● Acorn AG',
    )
    assert.equal(
      formatPastelRank('Acorn AG', 0, 4, { noColor: true }),
      'Acorn AG',
    )
  })
})
