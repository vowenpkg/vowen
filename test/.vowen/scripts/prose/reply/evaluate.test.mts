import assert from 'node:assert/strict'
import test from 'node:test'

import { AGENT_REPLY_WORD_LIMITS } from '../../../../../.vowen/scripts/prose/profiles.mts'
import {
  AGENT_REPLY_LIST_ITEM_LIMIT,
  AGENT_REPLY_PROGRESS_SENTENCE_LIMIT,
  countAgentReplyListItems,
  countAgentReplySentences,
  countAgentReplyWords,
  evaluateAgentReply,
} from '../../../../../.vowen/scripts/prose/reply/evaluate.mts'

function repeatWords(count: number, word = 'token'): string {
  return Array.from({ length: count }, () => word).join(' ')
}

test('countAgentReplyListItems counts bullet and numbered items with up to three leading spaces', () => {
  assert.equal(countAgentReplyListItems(''), 0)
  assert.equal(countAgentReplyListItems('Plain prose without lists.'), 0)

  const sample = [
    '- Dash item',
    ' * Asterisk item',
    '  + Plus item',
    '   1. Numbered dot item',
    '2) Numbered paren item',
    '    - Four leading spaces are code block, not a list item',
    '-NoSpaceAfterDash',
  ].join('\n')

  assert.equal(countAgentReplyListItems(sample), 5)
})

test('countAgentReplySentences handles empty prose, missing terminal punctuation, and boundaries', () => {
  assert.equal(countAgentReplySentences(''), 0)
  assert.equal(countAgentReplySentences('   \n\t  '), 0)
  assert.equal(countAgentReplySentences('No trailing punctuation'), 1)
  assert.equal(countAgentReplySentences('Version v1.2 shipped'), 1)
  assert.equal(
    countAgentReplySentences('First done. Second ready! Third next?'),
    3,
  )
  assert.equal(countAgentReplySentences('Wait... really?! Yes.'), 3)
})

test('countAgentReplyWords strips list markers before counting words', () => {
  assert.equal(countAgentReplyWords('   '), 0)
  assert.equal(countAgentReplyWords('One two three.'), 3)
  assert.equal(
    countAgentReplyWords('- First item\n1. Second item\n   + Third item'),
    6,
  )
  assert.equal(countAgentReplyWords('    - Indented marker stays a word'), 6)
})

test('evaluateAgentReply passes within profile limits and freezes returned objects', () => {
  const reply = 'Build passed. Ready for review.'
  const result = evaluateAgentReply(reply, 'final')

  assert.equal(result.profile, 'final')
  assert.equal(result.budget, AGENT_REPLY_WORD_LIMITS.final)
  assert.equal(result.budgetException, undefined)
  assert.equal(result.status, 'pass')
  assert.deepEqual(result.findings, [])
  assert.deepEqual(result.metrics, {
    listItems: 0,
    sentences: 2,
    words: 5,
  })
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.findings), true)
  assert.equal(Object.isFrozen(result.metrics), true)
})

test('evaluateAgentReply enforces word, progress sentence, and list-item budgets', () => {
  const overProgressWords = evaluateAgentReply(
    repeatWords(AGENT_REPLY_WORD_LIMITS.progress + 1),
    'progress',
    {
      progressEvidence: { kind: 'result', text: 'token' },
    },
  )
  assert.equal(overProgressWords.status, 'fail')
  assert.deepEqual(overProgressWords.findings, [
    {
      detail: `The progress reply has ${AGENT_REPLY_WORD_LIMITS.progress + 1} words; its limit is ${AGENT_REPLY_WORD_LIMITS.progress}.`,
      id: 'AG-02',
      status: 'fail',
    },
  ])

  const overProgressSentences = evaluateAgentReply(
    'One. Two. Three. Four.',
    'progress',
    {
      progressEvidence: { kind: 'decision', text: 'Four.' },
    },
  )
  assert.equal(overProgressSentences.status, 'fail')
  assert.deepEqual(overProgressSentences.findings, [
    {
      detail: `The progress reply has 4 sentences; its limit is ${AGENT_REPLY_PROGRESS_SENTENCE_LIMIT}.`,
      id: 'AG-02',
      status: 'fail',
    },
  ])

  const statusManySentences = evaluateAgentReply(
    'One. Two. Three. Four.',
    'status',
  )
  assert.equal(statusManySentences.status, 'pass')

  const sixListItems = Array.from(
    { length: AGENT_REPLY_LIST_ITEM_LIMIT + 1 },
    (_, index) => `- Item ${index + 1}`,
  ).join('\n')
  const overListLimit = evaluateAgentReply(sixListItems, 'status')
  assert.equal(overListLimit.status, 'fail')
  assert.deepEqual(overListLimit.findings, [
    {
      detail: `The reply has ${AGENT_REPLY_LIST_ITEM_LIMIT + 1} list items; its limit is ${AGENT_REPLY_LIST_ITEM_LIMIT}.`,
      id: 'AG-02',
      status: 'fail',
    },
  ])
})

test('evaluateAgentReply honors budgetException and detailedAnswerRequested overrides', () => {
  const exception = {
    detail: 'All listed facts are required for release signoff.',
    reason: 'material-facts' as const,
  }
  const longText = repeatWords(AGENT_REPLY_WORD_LIMITS.status + 25)

  const withException = evaluateAgentReply(longText, 'status', {
    budgetException: exception,
  })
  assert.equal(withException.status, 'pass')
  assert.equal(withException.budget, AGENT_REPLY_WORD_LIMITS.status)
  assert.deepEqual(withException.budgetException, exception)
  assert.deepEqual(withException.findings, [])

  const withDetailedRequest = evaluateAgentReply(
    repeatWords(AGENT_REPLY_WORD_LIMITS.final + 40),
    'final',
    { detailedAnswerRequested: true },
  )
  assert.equal(withDetailedRequest.status, 'pass')
  assert.equal(withDetailedRequest.budget, undefined)
  assert.deepEqual(withDetailedRequest.findings, [])
})

test('evaluateAgentReply checks requiredText omissions with null-prototype findings', () => {
  const result = evaluateAgentReply(
    'Updated helperFoo and kept latency low.',
    'final',
    {
      requiredText: [
        { kind: 'exact-identifier', value: 'helperFoo' },
        { kind: 'material-fact', value: '3/3 tests passed' },
        { kind: 'qualification', value: 'sandbox only' },
      ],
    },
  )

  assert.equal(result.status, 'fail')
  assert.equal(result.findings.length, 2)
  assert.equal(Object.getPrototypeOf(result.findings[0]), null)
  assert.equal(result.findings[0]?.id, 'AG-11')
  assert.equal(result.findings[0]?.status, 'fail')
  assert.equal(
    result.findings[0]?.detail,
    'The reply omits required material-fact: 3/3 tests passed',
  )
  assert.equal(
    result.findings[1]?.detail,
    'The reply omits required qualification: sandbox only',
  )
})

test('evaluateAgentReply validates progressEvidence for progress profile', () => {
  const missingEvidence = evaluateAgentReply('Still running tests.', 'progress')
  assert.equal(missingEvidence.status, 'review-required')
  assert.deepEqual(missingEvidence.findings, [
    {
      detail:
        'Progress needs caller-supplied evidence for a result, decision, blocker, or elapsed wait.',
      id: 'AG-04',
      status: 'review-required',
    },
  ])

  const blankEvidence = evaluateAgentReply('Still running tests.', 'progress', {
    progressEvidence: { kind: 'elapsed-wait', text: '   ' },
  })
  assert.equal(blankEvidence.status, 'fail')
  assert.deepEqual(blankEvidence.findings, [
    {
      detail: 'The progress reply does not contain its elapsed-wait evidence.',
      id: 'AG-04',
      status: 'fail',
    },
  ])

  const omittedEvidence = evaluateAgentReply('Waiting on build.', 'progress', {
    progressEvidence: { kind: 'blocker', text: 'Waiting for CI lock' },
  })
  assert.equal(omittedEvidence.status, 'fail')
  assert.deepEqual(omittedEvidence.findings, [
    {
      detail: 'The progress reply does not contain its blocker evidence.',
      id: 'AG-04',
      status: 'fail',
    },
  ])

  const matchedEvidence = evaluateAgentReply(
    'Blocked: Waiting for CI lock.',
    'progress',
    {
      progressEvidence: { kind: 'blocker', text: 'Waiting for CI lock' },
    },
  )
  assert.equal(matchedEvidence.status, 'pass')
  assert.deepEqual(matchedEvidence.findings, [])
})

test('evaluateAgentReply flags duplicate updates unless context changed or newStatusRequest is true', () => {
  const repeated = evaluateAgentReply('  Still   waiting.\n', 'status', {
    previousReply: 'Still waiting.',
  })
  assert.equal(repeated.status, 'fail')
  assert.deepEqual(repeated.findings, [
    {
      detail:
        'The reply repeats the previous update without a new status request.',
      id: 'AG-05',
      status: 'fail',
    },
  ])

  const allowedOnNewRequest = evaluateAgentReply('Still waiting.', 'status', {
    newStatusRequest: true,
    previousReply: 'Still waiting.',
  })
  assert.equal(allowedOnNewRequest.status, 'pass')
  assert.deepEqual(allowedOnNewRequest.findings, [])

  const differentUpdate = evaluateAgentReply('Tests finished.', 'status', {
    previousReply: 'Still waiting.',
  })
  assert.equal(differentUpdate.status, 'pass')
  assert.deepEqual(differentUpdate.findings, [])
})
