import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { stripAnsi } from '../../../../../.vowen/scripts/term/ansi/strip.mts'

describe('stripAnsi', () => {
  it('returns plain and empty strings unchanged', () => {
    assert.equal(stripAnsi(''), '')
    assert.equal(stripAnsi('plain text\nline 2\t🚀'), 'plain text\nline 2\t🚀')
  })

  it('strips CSI SGR formatting, 256-color, truecolor, and colon-delimited sequences', () => {
    assert.equal(stripAnsi('\u001B[31mred\u001B[0m'), 'red')
    assert.equal(stripAnsi('\u001B[1;4;38;5;196mbold\u001B[39;22;24m'), 'bold')
    assert.equal(stripAnsi('\u001B[38;2;255;128;0mrgb\u001B[0m'), 'rgb')
    assert.equal(stripAnsi('\u001B[38:2:10:20:30mcolon\u001B[4:m'), 'colon')
  })

  it('strips CSI cursor, erase, private-mode, and C1 CSI sequences', () => {
    assert.equal(stripAnsi('\u001B[2J\u001B[1;5Hhello\u001B[K'), 'hello')
    assert.equal(stripAnsi('\u001B[?25lhidden\u001B[?25h'), 'hidden')
    assert.equal(stripAnsi('\u009B32mc1 csi\u009B0m'), 'c1 csi')
  })

  it('strips OSC sequences terminated by BEL, ST, and C1 ST non-greedily', () => {
    assert.equal(stripAnsi('\u001B]0;Window Title\u0007content'), 'content')
    assert.equal(
      stripAnsi(
        '\u001B]8;;https://example.com\u0007click\u001B]8;;\u0007 here',
      ),
      'click here',
    )
    assert.equal(
      stripAnsi('\u001B]8;;https://example.com\u001B\\link\u001B]8;;\u001B\\'),
      'link',
    )
    assert.equal(stripAnsi('\u001B]0;title\u009Cbody'), 'body')
    assert.equal(
      stripAnsi('\u001B]0;line1\nline2\u0007mid\u001B]0;other\u0007end'),
      'midend',
    )
  })

  it('works consistently across repeated calls and preserves non-matching escapes', () => {
    const sample = '\u001B[36mcyan\u001B[0m'
    assert.equal(stripAnsi(sample), 'cyan')
    assert.equal(stripAnsi(sample), 'cyan')
    assert.equal(stripAnsi('bare \u001B escape'), 'bare \u001B escape')
  })
})
