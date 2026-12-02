import assert from 'node:assert/strict'
import test from 'node:test'

import { parseProseReplyEnvelope } from '../../../../../.vowen/scripts/prose/engine/envelope.mts'

test('parseProseReplyEnvelope parses minimal and fully populated envelopes', () => {
  assert.deepEqual(
    parseProseReplyEnvelope(
      JSON.stringify({
        content: 'Done.',
        profile: 'final',
      }),
    ),
    {
      content: 'Done.',
      destination: undefined,
      options: undefined,
      profile: 'final',
      repositoryRevision: undefined,
    },
  )

  const full = parseProseReplyEnvelope(
    JSON.stringify({
      content: 'Tests passed.',
      destination: 'github-comment',
      options: {
        budgetException: {
          detail: 'Includes full stack details.',
          reason: 'material-facts',
        },
        detailedAnswerRequested: true,
        newStatusRequest: false,
        previousReply: 'Running tests.',
        progressEvidence: {
          kind: 'result',
          text: 'Tests passed.',
        },
        requiredText: [
          { kind: 'exact-identifier', value: 'Tests' },
          { kind: 'material-fact', value: 'passed' },
        ],
      },
      profile: 'progress',
      repositoryRevision: 'abc1234',
    }),
  )
  assert.deepEqual(full, {
    content: 'Tests passed.',
    destination: 'github-comment',
    options: {
      budgetException: {
        detail: 'Includes full stack details.',
        reason: 'material-facts',
      },
      detailedAnswerRequested: true,
      newStatusRequest: false,
      previousReply: 'Running tests.',
      progressEvidence: {
        kind: 'result',
        text: 'Tests passed.',
      },
      requiredText: [
        { kind: 'exact-identifier', value: 'Tests' },
        { kind: 'material-fact', value: 'passed' },
      ],
    },
    profile: 'progress',
    repositoryRevision: 'abc1234',
  })

  const emptyOptions = parseProseReplyEnvelope(
    JSON.stringify({
      content: 'Status ok.',
      options: {},
      profile: 'status',
    }),
  )
  assert.deepEqual(emptyOptions.options, {
    budgetException: undefined,
    detailedAnswerRequested: undefined,
    newStatusRequest: undefined,
    previousReply: undefined,
    progressEvidence: undefined,
    requiredText: undefined,
  })
})

test('parseProseReplyEnvelope rejects invalid envelope structures and field types', () => {
  assert.throws(() => parseProseReplyEnvelope('not-json'), SyntaxError)

  const cases: Array<[unknown, RegExp]> = [
    [[], /the JSON envelope must be an object/],
    [null, /the JSON envelope must be an object/],
    [
      { content: 'ok', extra: 1, profile: 'final' },
      /the JSON envelope has unknown key extra/,
    ],
    [
      { content: 123, profile: 'final' },
      /the JSON envelope requires string content and a valid profile/,
    ],
    [
      { content: 'ok', profile: 'unknown' },
      /the JSON envelope requires string content and a valid profile/,
    ],
    [
      { content: 'ok', destination: 42, profile: 'final' },
      /destination must be a string/,
    ],
    [
      { content: 'ok', profile: 'final', repositoryRevision: false },
      /repositoryRevision must be a string/,
    ],
    [
      { content: 'ok', options: 'bad', profile: 'final' },
      /options must be an object/,
    ],
    [
      { content: 'ok', options: { nope: true }, profile: 'final' },
      /options has unknown key nope/,
    ],
    [
      {
        content: 'ok',
        options: { detailedAnswerRequested: 'yes' },
        profile: 'final',
      },
      /options\.detailedAnswerRequested must be a boolean/,
    ],
    [
      {
        content: 'ok',
        options: { newStatusRequest: 1 },
        profile: 'final',
      },
      /options\.newStatusRequest must be a boolean/,
    ],
    [
      {
        content: 'ok',
        options: { previousReply: 99 },
        profile: 'final',
      },
      /options\.previousReply must be a string/,
    ],
    [
      {
        content: 'ok',
        options: { budgetException: 'bad' },
        profile: 'final',
      },
      /options\.budgetException must be an object/,
    ],
    [
      {
        content: 'ok',
        options: {
          budgetException: { detail: 'x', extra: 1, reason: 'material-facts' },
        },
        profile: 'final',
      },
      /options\.budgetException has unknown key extra/,
    ],
    [
      {
        content: 'ok',
        options: {
          budgetException: { detail: '   ', reason: 'material-facts' },
        },
        profile: 'final',
      },
      /options\.budgetException requires string detail and reason material-facts/,
    ],
    [
      {
        content: 'ok',
        options: { budgetException: { detail: 'x', reason: 'other' } },
        profile: 'final',
      },
      /options\.budgetException requires string detail and reason material-facts/,
    ],
    [
      {
        content: 'ok',
        options: { progressEvidence: [] },
        profile: 'progress',
      },
      /options\.progressEvidence must be an object/,
    ],
    [
      {
        content: 'ok',
        options: { progressEvidence: { extra: 1, kind: 'result', text: 'ok' } },
        profile: 'progress',
      },
      /options\.progressEvidence has unknown key extra/,
    ],
    [
      {
        content: 'ok',
        options: { progressEvidence: { kind: 'invalid', text: 'ok' } },
        profile: 'progress',
      },
      /options\.progressEvidence requires a registered kind and string text/,
    ],
    [
      {
        content: 'ok',
        options: { progressEvidence: { kind: 'blocker', text: 123 } },
        profile: 'progress',
      },
      /options\.progressEvidence requires a registered kind and string text/,
    ],
    [
      {
        content: 'ok',
        options: { requiredText: 'not-array' },
        profile: 'final',
      },
      /options\.requiredText must be an array/,
    ],
    [
      {
        content: 'ok',
        options: { requiredText: ['bad'] },
        profile: 'final',
      },
      /options\.requiredText\[0\] must be an object/,
    ],
    [
      {
        content: 'ok',
        options: {
          requiredText: [{ extra: 1, kind: 'qualification', value: 'v' }],
        },
        profile: 'final',
      },
      /options\.requiredText\[0\] has unknown key extra/,
    ],
    [
      {
        content: 'ok',
        options: { requiredText: [{ kind: 'bogus', value: 'v' }] },
        profile: 'final',
      },
      /options\.requiredText\[0\] requires a registered kind and string value/,
    ],
    [
      {
        content: 'ok',
        options: { requiredText: [{ kind: 'material-fact', value: '  ' }] },
        profile: 'final',
      },
      /options\.requiredText\[0\] requires a registered kind and string value/,
    ],
  ]

  for (const [payload, expected] of cases) {
    assert.throws(
      () => parseProseReplyEnvelope(JSON.stringify(payload)),
      expected,
    )
  }
})
