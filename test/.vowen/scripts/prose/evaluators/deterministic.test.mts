import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'

import { evaluateDeterministicProse } from '../../../../../.vowen/scripts/prose/evaluators/deterministic.mts'

test('evaluateDeterministicProse flags authored em dashes with exact byte offsets and skips protected spans', () => {
  const source = [
    'First line.',
    'Second line — has an em dash.',
    'Quoted "skip — this".',
    '> block — quote.',
    'URL https://example.com/a—b and code `inline — dash`.',
  ].join('\n')

  const result = evaluateDeterministicProse(source, {
    ruleIds: ['ST-08', 'ST-08', 'UNKNOWN-99', 'ST-01'],
  })

  assert.equal(result.words, 24)
  assert.equal(result.results.length, 3)

  const [st08, unknown, st01] = result.results
  assert.ok(st08)
  assert.equal(st08.ruleId, 'ST-08')
  assert.equal(st08.coverage, 'partial')
  assert.equal(st08.status, 'fail')
  assert.equal(st08.findings.length, 1)

  const finding = st08.findings[0]
  assert.ok(finding)
  const expectedStart = Buffer.byteLength('First line.\nSecond line ')
  const expectedEnd = expectedStart + Buffer.byteLength('—')
  assert.deepEqual(finding, {
    detail: 'Replace the authored em dash with a plain hyphen.',
    endByte: expectedEnd,
    location: 'exact',
    ruleId: 'ST-08',
    startByte: expectedStart,
    status: 'fail',
  })

  assert.ok(unknown)
  assert.equal(unknown.ruleId, 'UNKNOWN-99')
  assert.equal(unknown.coverage, 'none')
  assert.equal(unknown.status, 'not-checked')
  assert.deepEqual(unknown.findings, [])

  assert.ok(st01)
  assert.equal(st01.ruleId, 'ST-01')
  assert.equal(st01.coverage, 'none')
  assert.equal(st01.status, 'not-checked')
  assert.deepEqual(st01.findings, [])
})

test('evaluateDeterministicProse skips ST-08 when parser status is not-checked', () => {
  const source = '<div>Contains — html</div>'
  const result = evaluateDeterministicProse(source, {
    ruleIds: ['ST-08'],
  })

  assert.equal(result.results.length, 1)
  assert.deepEqual(result.results[0], {
    __proto__: null,
    coverage: 'none',
    findings: [],
    ruleId: 'ST-08',
    status: 'not-checked',
  })
})

test('evaluateDeterministicProse evaluates agent reply rules for progress, duplicate, and required text', () => {
  const source = 'All checks ran cleanly.'
  const result = evaluateDeterministicProse(source, {
    profile: 'progress',
    reply: {
      previousReply: 'All checks ran cleanly.',
      requiredText: [{ kind: 'exact-identifier', value: 'missingId' }],
    },
    ruleIds: ['AG-02', 'AG-04', 'AG-05', 'AG-11'],
  })

  const byId = new Map(result.results.map(entry => [entry.ruleId, entry]))
  assert.equal(byId.get('AG-02')?.coverage, 'partial')
  assert.equal(byId.get('AG-02')?.status, 'not-checked')

  assert.equal(byId.get('AG-04')?.coverage, 'partial')
  assert.equal(byId.get('AG-04')?.status, 'review-required')
  assert.equal(byId.get('AG-04')?.findings[0]?.location, 'document')
  assert.equal(byId.get('AG-04')?.findings[0]?.startByte, 0)
  assert.equal(
    byId.get('AG-04')?.findings[0]?.endByte,
    Buffer.byteLength(source),
  )

  assert.equal(byId.get('AG-05')?.coverage, 'partial')
  assert.equal(byId.get('AG-05')?.status, 'fail')

  assert.equal(byId.get('AG-11')?.coverage, 'partial')
  assert.equal(byId.get('AG-11')?.status, 'fail')
})

test('evaluateDeterministicProse handles non-progress profiles and empty requiredText', () => {
  const source = 'Done.'
  const result = evaluateDeterministicProse(source, {
    profile: 'final',
    reply: {
      requiredText: [],
    },
    ruleIds: ['AG-02', 'AG-04', 'AG-05', 'AG-11'],
  })

  const byId = new Map(result.results.map(entry => [entry.ruleId, entry]))
  assert.equal(byId.get('AG-02')?.coverage, 'partial')
  assert.equal(byId.get('AG-04')?.coverage, 'none')
  assert.equal(byId.get('AG-05')?.coverage, 'none')
  assert.equal(byId.get('AG-11')?.coverage, 'none')
})
