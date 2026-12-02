import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  formatReviewReport,
  type ReviewReport,
} from '../../../../../../.vowen/scripts/ai/review/jev/reporting.mts'

describe('ai/review/jev/reporting', () => {
  it('formats unavailable and available review reports as pretty JSON', () => {
    const unavailable: ReviewReport = {
      available: false,
      catalogVersion: '1',
      reason: 'not-opted-in',
      rejected: ['description'],
      schemaVersion: '1',
    }
    assert.equal(
      formatReviewReport(unavailable),
      JSON.stringify(unavailable, undefined, 2),
    )

    const available: ReviewReport = {
      available: true,
      catalogVersion: '1',
      decision: {
        notes: ['adds-tests: review lead'],
        verdict: 'nits',
      },
      model: 'mock-model',
      rejected: [],
      schemaVersion: '1',
      usage: { input: 120, output: 30 },
    }
    const formatted = formatReviewReport(available)
    assert.equal(formatted, JSON.stringify(available, undefined, 2))
    assert.deepEqual(JSON.parse(formatted), available)
  })
})
