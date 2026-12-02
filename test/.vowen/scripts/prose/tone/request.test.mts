import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  TONE_CATALOG_VERSION,
  TONE_QUESTIONS,
} from '../../../../../.vowen/scripts/prose/tone/catalog.mts'
import {
  buildToneRequest,
  toneWireLabel,
} from '../../../../../.vowen/scripts/prose/tone/request.mts'

describe('prose tone request', () => {
  it('converts hyphenated catalog labels into wire labels', () => {
    assert.equal(toneWireLabel('clear'), 'clear')
    assert.equal(toneWireLabel('missing-context'), 'missing_context')
    assert.equal(toneWireLabel('personally-hostile'), 'personally_hostile')
  })

  it('builds explicit-v1 requests for manual mode and hook-v1 for hook modes', () => {
    const manual = buildToneRequest(
      'Check this prose.',
      'documentation',
      'manual',
    )
    assert.equal(Object.getPrototypeOf(manual), null)
    assert.equal(manual.profile, 'explicit-v1')
    assert.equal(manual.provenance, 'explicit')
    assert.equal(manual.revision, `vowen_tone_${TONE_CATALOG_VERSION}`)
    assert.deepEqual(manual.state, {
      surface: 'documentation',
      text: 'Check this prose.',
    })
    assert.deepEqual(Object.keys(manual.questions), Object.keys(TONE_QUESTIONS))

    const clarityQuestion = manual.questions['clarity']!
    assert.equal(clarityQuestion.type, 'choice')
    assert.deepEqual(clarityQuestion.statePaths, ['surface', 'text'])
    assert.equal(
      clarityQuestion.instructions,
      'Classify clarity for state.text on the state.surface writing surface.',
    )
    assert.deepEqual(
      { ...clarityQuestion.criteria },
      {
        ambiguous: 'The selected wording matches ambiguous.',
        clear: 'The selected wording matches clear.',
        missing_context: 'The selected wording matches missing-context.',
      },
    )

    const advisory = buildToneRequest('Hook text.', 'agent-reply', 'advisory')
    assert.equal(advisory.profile, 'hook-v1')
    assert.equal(advisory.provenance, 'hook')
    assert.deepEqual(advisory.state, {
      surface: 'agent-reply',
      text: 'Hook text.',
    })
  })
})
