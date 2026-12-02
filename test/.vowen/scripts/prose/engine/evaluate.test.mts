import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROSE_CHECKER_VERSION,
  evaluateProseReply,
} from '../../../../../.vowen/scripts/prose/engine/evaluate.mts'
import type { ProseReceipt } from '../../../../../.vowen/scripts/prose/receipt/contract.mts'

function parseReceipt(serialized: string): ProseReceipt {
  return JSON.parse(serialized) as ProseReceipt
}

test('evaluateProseReply handles final, status, progress, and detailed-answer profiles', () => {
  assert.equal(PROSE_CHECKER_VERSION, '1.0.0')

  const finalRes = evaluateProseReply({
    content: 'All checks passed cleanly.',
    profile: 'final',
  })
  assert.equal(finalRes.exitCode, 0)
  const finalReceipt = parseReceipt(finalRes.serializedReceipt)
  assert.equal(finalReceipt.scope.destination, 'agent-reply')
  assert.equal(finalReceipt.scope.profile, 'final')
  assert.equal(finalReceipt.versions.checker, PROSE_CHECKER_VERSION)
  const st08 = finalReceipt.results.find(r => r.ruleId === 'ST-08')
  assert.equal(st08?.status, 'not-checked')
  assert.match(st08?.finding ?? '', /active detector covers part of this rule/)
  const nonDet = finalReceipt.results.find(r => r.ruleId === 'EV-01')
  assert.equal(nonDet?.status, 'not-checked')
  assert.match(
    nonDet?.finding ?? '',
    /no active evaluator in this checker version/,
  )

  const statusRes = evaluateProseReply({
    content: 'Build is green.',
    destination: 'pr-comment',
    profile: 'status',
    repositoryRevision: 'deadbeef',
  })
  assert.equal(statusRes.exitCode, 0)
  const statusReceipt = parseReceipt(statusRes.serializedReceipt)
  assert.equal(statusReceipt.scope.destination, 'pr-comment')
  assert.equal(statusReceipt.scope.repositoryRevision, 'deadbeef')

  const progressRes = evaluateProseReply({
    content: 'Still waiting on CI.',
    profile: 'progress',
  })
  assert.equal(progressRes.exitCode, 0)
  const progressReceipt = parseReceipt(progressRes.serializedReceipt)
  const ag04 = progressReceipt.results.find(r => r.ruleId === 'AG-04')
  assert.equal(ag04?.status, 'review-required')
  assert.match(ag04?.finding ?? '', /caller-supplied evidence/)

  const detailedRes = evaluateProseReply({
    content: Array.from({ length: 200 }, () => 'word').join(' '),
    options: { detailedAnswerRequested: true },
    profile: 'final',
  })
  assert.equal(detailedRes.exitCode, 0)
})

test('evaluateProseReply returns exitCode 1 on deterministic failure and marks unsupported syntax not-checked', () => {
  const emDashRes = evaluateProseReply({
    content: 'Found an issue — fixing now.',
    profile: 'final',
  })
  assert.equal(emDashRes.exitCode, 1)
  const emDashReceipt = parseReceipt(emDashRes.serializedReceipt)
  assert.equal(emDashReceipt.stageStatus, 'fail')
  const st08 = emDashReceipt.results.find(r => r.ruleId === 'ST-08')
  assert.equal(st08?.status, 'fail')
  assert.match(st08?.finding ?? '', /em dash/)

  const unsupportedRes = evaluateProseReply({
    content: '<div>unsupported</div>',
    profile: 'final',
  })
  assert.equal(unsupportedRes.exitCode, 0)
  const unsupportedReceipt = parseReceipt(unsupportedRes.serializedReceipt)
  assert.equal(
    unsupportedReceipt.limits.limitations.some(
      item => item.code === 'parser-html-or-mdx',
    ),
    true,
  )
  assert.equal(
    unsupportedReceipt.results.every(
      item =>
        item.status === 'not-checked' &&
        item.finding ===
          'Unsupported syntax prevents a complete deterministic check.',
    ),
    true,
  )
})
