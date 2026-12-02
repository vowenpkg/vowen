import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  TONE_CATALOG_VERSION,
  TONE_QUESTIONS,
  validateCustomToneQuestions,
} from '../../../../../.vowen/scripts/prose/tone/catalog.mts'
import type { ToneQuestionCatalog } from '../../../../../.vowen/scripts/prose/tone/catalog.mts'

describe('prose tone catalog', () => {
  it('exports valid default catalog metadata and classifiers', () => {
    assert.equal(TONE_CATALOG_VERSION, '1')
    assert.deepEqual(Object.keys(TONE_QUESTIONS), [
      'clarity',
      'constructiveness',
      'literalness',
      'tension',
    ])
    for (const question of Object.values(TONE_QUESTIONS)) {
      assert.doesNotThrow(() =>
        validateCustomToneQuestions({ sample: question }),
      )
    }
  })

  it('accepts valid custom classifier catalogs at the boundary', () => {
    const valid: Record<string, { labels: string[]; prompt: string }> = {}
    for (let index = 0; index < 12; index += 1) {
      valid[`classifier-${index}`] = {
        labels: ['alpha', 'beta'],
        prompt: 'Classify the wording.',
      }
    }
    assert.doesNotThrow(() => validateCustomToneQuestions(valid))
  })

  it('rejects catalogs with too many classifiers or too many unique labels', () => {
    const tooManyClassifiers: Record<
      string,
      { labels: string[]; prompt: string }
    > = {}
    for (let index = 0; index < 13; index += 1) {
      tooManyClassifiers[`item-${index}`] = {
        labels: ['clear', 'unclear'],
        prompt: 'Classify wording.',
      }
    }
    assert.throws(
      () => validateCustomToneQuestions(tooManyClassifiers),
      /more than 12 classifiers/u,
    )

    const tooManyUniqueLabels: ToneQuestionCatalog = {
      first: {
        labels: ['la', 'lb', 'lc', 'ld', 'le', 'lf', 'lg'],
        prompt: 'Classify first.',
      },
      second: {
        labels: ['lh', 'li', 'lj', 'lk', 'll', 'lm'],
        prompt: 'Classify second.',
      },
    }
    assert.throws(
      () => validateCustomToneQuestions(tooManyUniqueLabels),
      /more than 12 unique labels/u,
    )
  })

  it('rejects invalid or prototype-polluting classifier keys', () => {
    const protoCatalog = JSON.parse(
      '{"__proto__":{"labels":["clear","unclear"],"prompt":"Classify wording."}}',
    ) as ToneQuestionCatalog
    assert.throws(
      () => validateCustomToneQuestions(protoCatalog),
      /classifier key/u,
    )

    for (const badKey of [
      'constructor',
      'prototype',
      'BadKey',
      '1abc',
      '',
      'bad_key',
      'a'.repeat(65),
    ]) {
      assert.throws(
        () =>
          validateCustomToneQuestions({
            [badKey]: { labels: ['clear', 'unclear'], prompt: 'Classify.' },
          }),
        /classifier key/u,
      )
    }
  })

  it('rejects classifiers with unsupported fields', () => {
    const extraField = {
      clarity: {
        extra: true,
        labels: ['clear', 'unclear'],
        prompt: 'Classify wording.',
      },
    } as unknown as ToneQuestionCatalog
    assert.throws(
      () => validateCustomToneQuestions(extraField),
      /unsupported field/u,
    )
  })

  it('rejects invalid classifier label sets', () => {
    const badLabelSets: readonly unknown[] = [
      ['only'],
      [],
      Array.from({ length: 13 }, (_, index) => `label-${index}`),
      ['clear', 'clear'],
      [123, 'clear'],
      ['Bad', 'clear'],
      ['bad_label', 'clear'],
      ['a'.repeat(65), 'clear'],
    ]

    for (const labels of badLabelSets) {
      assert.throws(
        () =>
          validateCustomToneQuestions({
            sample: {
              labels: labels as readonly string[],
              prompt: 'Classify wording.',
            },
          }),
        /invalid label set/u,
      )
    }
  })

  it('rejects invalid or unsafe classifier prompts', () => {
    const badPrompts: readonly unknown[] = [
      123,
      '',
      'a'.repeat(1001),
      'Check <script>alert(1)</script>',
      'Use <tool>run</tool>',
      'Call browser: open',
      'Run shell: ls',
      'Invoke tool: test',
      'Visit http://example.com',
      'Visit https://example.com',
    ]

    for (const prompt of badPrompts) {
      assert.throws(
        () =>
          validateCustomToneQuestions({
            sample: {
              labels: ['clear', 'unclear'],
              prompt: prompt as string,
            },
          }),
        /invalid prompt/u,
      )
    }
  })
})
