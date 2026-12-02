import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { eligibleToneInput } from '../../../../../.vowen/scripts/prose/tone/input.mts'

describe('prose tone input', () => {
  it('rejects private secrets, user-home paths, and tool output', () => {
    const syntheticToken = ['ghp', 'z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4'].join('_')
    assert.deepEqual(eligibleToneInput(`Use ${syntheticToken} here.`), {
      excluded: `Use ${syntheticToken} here.`.length,
      reason: 'private-content',
    })

    for (const pathInput of [
      'Check /Users/alice/project/file.ts',
      'Check /home/bob/project/file.ts',
      'Check C:\\Users\\carol\\project\\file.ts',
    ]) {
      assert.deepEqual(eligibleToneInput(pathInput), {
        excluded: pathInput.length,
        reason: 'private-content',
      })
    }

    for (const transcript of [
      'assistant: Please run this.',
      'Header\n  tool_result: ok',
      '<tool>ls</tool>',
      '<tool_result>done</tool_result>',
    ]) {
      assert.deepEqual(eligibleToneInput(transcript), {
        excluded: transcript.length,
        reason: 'private-content',
      })
    }
  })

  it('rejects unsupported syntax such as HTML, indented code, or unclosed inline code', () => {
    for (const badSyntax of [
      'Look at <div>this</div>.',
      '    const indented = true',
      'Unclosed `inline code',
    ]) {
      assert.deepEqual(eligibleToneInput(badSyntax), {
        excluded: badSyntax.length,
        reason: 'unsupported-syntax',
      })
    }
  })

  it('strips code fences, inline code, and quotations while keeping surrounding prose', () => {
    const source = [
      'Review “quoted text” and `inlineCode()` carefully.',
      '```ts',
      'const x = 1',
      '```',
      'Update the summary.',
    ].join('\n')

    const result = eligibleToneInput(source)
    assert.equal(result.reason, undefined)
    assert.equal(result.text, 'Review  and  carefully.\nUpdate the summary.')
    assert.equal(result.excluded, source.length - result.text.length)
  })

  it('handles multibyte UTF-8 characters when slicing excluded spans', () => {
    const source = 'Café — check `token` soon.'
    const result = eligibleToneInput(source)
    assert.equal(result.text, 'Café — check  soon.')
    assert.equal(result.excluded, source.length - result.text.length)
  })

  it('rejects inputs with no remaining prose after stripping', () => {
    const onlyExcluded = '  `justCode` "just a quote"  '
    assert.deepEqual(eligibleToneInput(onlyExcluded), {
      excluded: onlyExcluded.length,
      reason: 'no-eligible-prose',
    })
    assert.deepEqual(eligibleToneInput('   '), {
      excluded: 3,
      reason: 'no-eligible-prose',
    })
  })

  it('rejects prose exceeding maxBytes using UTF-8 byte length', () => {
    const asciiOversized = 'a'.repeat(8193)
    assert.deepEqual(eligibleToneInput(asciiOversized), {
      excluded: asciiOversized.length - 8192,
      reason: 'oversized',
    })

    const customLimit = 'hello world!'
    assert.deepEqual(eligibleToneInput(customLimit, { maxBytes: 10 }), {
      excluded: customLimit.length - 10,
      reason: 'oversized',
    })

    const multibyte = 'é'.repeat(6)
    assert.equal(multibyte.length, 6)
    assert.equal(Buffer.byteLength(multibyte), 12)
    assert.deepEqual(eligibleToneInput(multibyte, { maxBytes: 10 }), {
      excluded: multibyte.length - 10,
      reason: 'oversized',
    })
  })
})
