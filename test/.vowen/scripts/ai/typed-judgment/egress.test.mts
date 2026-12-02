import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  assertJudgmentEgress,
  assertJudgmentProvenance,
  explicitJudgmentEgressAccepted,
  normalizeJudgmentToolName,
} from '../../../../../.vowen/scripts/ai/typed-judgment/egress.mts'
import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'

describe('typed-judgment egress', () => {
  it('validates explicit --send CLI flag acceptance', () => {
    assert.equal(explicitJudgmentEgressAccepted([]), false)
    assert.equal(explicitJudgmentEgressAccepted(['--verbose']), false)
    assert.equal(explicitJudgmentEgressAccepted(['--send']), true)
    assert.equal(explicitJudgmentEgressAccepted(['--a', '--send', '--b']), true)

    assert.throws(() => explicitJudgmentEgressAccepted(['--send', '--send']), {
      message: /repeated --send/,
      name: 'TypeError',
    })
  })

  it('validates allowed judgment provenance values', () => {
    for (const provenance of ['compaction', 'explicit', 'hook', 'routing']) {
      assert.doesNotThrow(() => assertJudgmentProvenance(provenance))
    }
    for (const bad of ['', 'unknown', 'explicit-v1']) {
      assert.throws(
        () => assertJudgmentProvenance(bad),
        error =>
          error instanceof JudgmentError && error.code === 'invalid_request',
      )
    }
  })

  it('allows benign JSON payloads and safe placeholders in egress checks', () => {
    assert.doesNotThrow(() =>
      assertJudgmentEgress(
        JSON.stringify({
          arr: ['ok', 42, true, null, {}],
          empty: '',
          nested: { note: 'safe text' },
          placeholder: ['ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join(
            '',
          ),
        }),
      ),
    )
  })

  it('rejects malformed JSON and direct or split secret patterns in egress', () => {
    assert.throws(
      () => assertJudgmentEgress('{invalid'),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    const syntheticSecret = ['ghp_', 'ZxQpWmKn'.repeat(5)].join('')
    assert.throws(
      () => assertJudgmentEgress(JSON.stringify({ token: syntheticSecret })),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    assert.throws(
      () =>
        assertJudgmentEgress(
          JSON.stringify({
            parts: ['ghp_', 'ZxQpWmKn'.repeat(3), 'ZxQpWmKn'.repeat(2)],
          }),
        ),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )
  })

  it('normalizes tool names to canonical categories', () => {
    assert.equal(normalizeJudgmentToolName('cat'), 'read')
    assert.equal(normalizeJudgmentToolName('ReadFile'), 'read')
    assert.equal(normalizeJudgmentToolName('view_diff'), 'read')

    assert.equal(normalizeJudgmentToolName('edit_file'), 'write')
    assert.equal(normalizeJudgmentToolName('apply_patch'), 'write')
    assert.equal(normalizeJudgmentToolName('Write'), 'write')

    assert.equal(normalizeJudgmentToolName('find_files'), 'search')
    assert.equal(normalizeJudgmentToolName('grep'), 'search')
    assert.equal(normalizeJudgmentToolName('rg'), 'search')
    assert.equal(normalizeJudgmentToolName('web_search'), 'search')

    assert.equal(normalizeJudgmentToolName('Bash'), 'command')
    assert.equal(normalizeJudgmentToolName('run_command'), 'command')
    assert.equal(normalizeJudgmentToolName('exec'), 'command')
    assert.equal(normalizeJudgmentToolName('shell'), 'command')

    assert.equal(normalizeJudgmentToolName('browser'), 'browser')
    assert.equal(normalizeJudgmentToolName('chrome'), 'browser')
    assert.equal(normalizeJudgmentToolName('Playwright'), 'browser')

    assert.equal(normalizeJudgmentToolName('custom_tool'), 'other')
    assert.equal(normalizeJudgmentToolName(''), 'other')
  })
})
