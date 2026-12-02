import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  guardModelOutput,
  needsPlainLanguageDirective,
  NON_LATIN_SCRIPTS,
  OUTPUT_SAMPLE_CHARS,
  PADDING_TELLS,
  PLAIN_LANGUAGE_DIRECTIVE,
  resetTrainingWarnings,
  SCRIPT_DRIFT_RATIO,
  warnedTrainingRungs,
  warnOnTrainingRung,
} from '../../../../../.vowen/scripts/ai/balancer/training-warning.mts'

test('warnOnTrainingRung discloses once per provider/model and resets cleanly', t => {
  resetTrainingWarnings()
  t.after(resetTrainingWarnings)

  const stderrLines: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrLines.push(String(chunk))
    return true
  })

  // Paid / non-training model is silent.
  assert.equal(
    warnOnTrainingRung({ model: 'claude-sonnet-4-6', provider: 'anthropic' }),
    false,
  )
  assert.equal(stderrLines.length, 0)
  assert.deepEqual(warnedTrainingRungs(), [])

  // First switch onto a training model (without `from`) warns once.
  assert.equal(
    warnOnTrainingRung({ model: 'big-pickle', provider: 'opencode' }),
    true,
  )
  assert.equal(stderrLines.length, 1)
  assert.match(
    stderrLines[0]!,
    /^ai-balancer: switching to big-pickle via opencode, a free rung that TRAINS ON PROMPTS\./,
  )
  assert.deepEqual(warnedTrainingRungs(), ['opencode/big-pickle'])

  // Repeating the same provider/model is suppressed.
  assert.equal(
    warnOnTrainingRung({
      from: 'anthropic/claude-opus-4-6',
      model: 'big-pickle',
      provider: 'opencode',
    }),
    false,
  )
  assert.equal(stderrLines.length, 1)

  // Another provider serving the same model gets its own disclosure with `from`.
  assert.equal(
    warnOnTrainingRung({
      from: 'anthropic/claude-opus-4-6',
      model: 'big-pickle',
      provider: 'synthetic',
    }),
    true,
  )
  assert.equal(stderrLines.length, 2)
  assert.match(
    stderrLines[1]!,
    /^ai-balancer: switching from anthropic\/claude-opus-4-6 to big-pickle via synthetic,/,
  )
  assert.deepEqual(warnedTrainingRungs(), [
    'opencode/big-pickle',
    'synthetic/big-pickle',
  ])

  // Reset forgets prior disclosures.
  resetTrainingWarnings()
  assert.deepEqual(warnedTrainingRungs(), [])
  assert.equal(
    warnOnTrainingRung({ model: 'big-pickle', provider: 'opencode' }),
    true,
  )
  assert.equal(stderrLines.length, 3)
})

test('guardModelOutput accepts empty text, clean Latin prose, and minor stray non-Latin text', () => {
  assert.deepEqual(guardModelOutput({ text: '' }), {
    reasons: [],
    script: undefined,
    usable: true,
  })

  assert.deepEqual(
    guardModelOutput({
      text: 'Update src/index.ts to handle missing headers cleanly.',
    }),
    {
      reasons: [],
      script: undefined,
      usable: true,
    },
  )

  // 1 non-Latin char in 100 chars (0.01 < SCRIPT_DRIFT_RATIO 0.05) passes.
  const minorQuote = `Check symbol 你 ${'a'.repeat(85)}`
  assert.ok(1 / minorQuote.length < SCRIPT_DRIFT_RATIO)
  assert.deepEqual(guardModelOutput({ text: minorQuote }), {
    reasons: [],
    script: undefined,
    usable: true,
  })
})

test('guardModelOutput detects script drift for every configured non-Latin script when expectLatin is true', () => {
  const samplesByScript: Record<string, string> = {
    Arabic: 'هذا نص عربي كامل للإجابة على السؤال المطروح هنا.',
    Cyrillic: 'Это полный ответ на русском языке вместо ожидаемого текста.',
    Han: '这是一段完全使用中文编写的模型输出内容用于测试脚本漂移检测。',
    Hangul:
      '이것은 한국어로 작성된 응답 텍스트이며 스크립트 감지를 테스트합니다.',
    'Hiragana or Katakana':
      'これはひらがなとカタカナだけのてすとぶんしょうです。',
  }

  for (const entry of NON_LATIN_SCRIPTS) {
    const sample = samplesByScript[entry.name]
    assert.ok(sample, `missing sample for ${entry.name}`)
    const verdict = guardModelOutput({ text: sample })
    assert.equal(verdict.usable, false)
    assert.equal(verdict.script, entry.name)
    assert.equal(verdict.reasons.length, 1)
    assert.match(verdict.reasons[0]!, new RegExp(entry.name))
  }

  // When prompt was not Latin, non-Latin output is allowed.
  assert.deepEqual(
    guardModelOutput({
      expectLatin: false,
      text: samplesByScript.Han!,
    }),
    {
      reasons: [],
      script: undefined,
      usable: true,
    },
  )
})

test('guardModelOutput caps inspection at OUTPUT_SAMPLE_CHARS and flags padding tells', () => {
  // Drift occurring strictly after OUTPUT_SAMPLE_CHARS is not sampled.
  const cleanPrefix = 'a'.repeat(OUTPUT_SAMPLE_CHARS)
  const lateDrift = `${cleanPrefix}${'中文'.repeat(200)}`
  assert.deepEqual(guardModelOutput({ text: lateDrift }), {
    reasons: [],
    script: undefined,
    usable: true,
  })

  // Padding tell matched case-insensitively.
  assert.ok(PADDING_TELLS.length > 0)
  const padded = guardModelOutput({
    text: "Great Question! I'd Be Happy To Help with that.",
  })
  assert.equal(padded.usable, false)
  assert.equal(padded.script, undefined)
  assert.equal(padded.reasons.length, 1)
  assert.match(padded.reasons[0]!, /opens with padding \("great question"\)/)

  // Both script drift and padding tell produce two reasons.
  const both = guardModelOutput({
    text: `As an AI language model, ${'这是中文回答内容'.repeat(10)}`,
  })
  assert.equal(both.usable, false)
  assert.equal(both.script, 'Han')
  assert.equal(both.reasons.length, 2)
  assert.match(both.reasons[0]!, /written in Han/)
  assert.match(both.reasons[1]!, /as an ai language model/)
})

test('needsPlainLanguageDirective and PLAIN_LANGUAGE_DIRECTIVE match training policy', () => {
  assert.match(PLAIN_LANGUAGE_DIRECTIVE, /Answer in the same language/)
  assert.equal(needsPlainLanguageDirective('big-pickle'), true)
  assert.equal(needsPlainLanguageDirective('deepseek-v4-flash-free'), true)
  assert.equal(needsPlainLanguageDirective('claude-sonnet-4-6'), false)
})
