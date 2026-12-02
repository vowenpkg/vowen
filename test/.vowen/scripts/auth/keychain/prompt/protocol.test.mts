import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CREDENTIAL_PROMPT_FAILURE,
  CREDENTIAL_PROMPT_MAX_CLIENTS,
  CREDENTIAL_PROMPT_MAX_FRAME_BYTES,
  decodeCredentialPromptFrame,
  encodeCredentialPromptFrame,
} from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'
import type { CredentialPromptMessage } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'

test('protocol constants have expected values', () => {
  assert.equal(CREDENTIAL_PROMPT_MAX_FRAME_BYTES, 1_048_576)
  assert.equal(CREDENTIAL_PROMPT_MAX_CLIENTS, 128)
  assert.match(CREDENTIAL_PROMPT_FAILURE, /Keychain request could not complete/)
})

test('encodeCredentialPromptFrame serializes valid messages and enforces size and JSON constraints', () => {
  const encoded = encodeCredentialPromptFrame({
    type: 'request',
    id: 'req-1',
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- wire sentinel.
    key: null,
  })
  assert.equal(encoded, '{"type":"request","id":"req-1","key":null}\n')

  assert.throws(
    () =>
      encodeCredentialPromptFrame({
        type: 'result',
        id: 'req-2',
        ok: true,
        value: 1n,
      }),
    new Error(CREDENTIAL_PROMPT_FAILURE),
  )

  assert.throws(
    () =>
      encodeCredentialPromptFrame(
        undefined as unknown as CredentialPromptMessage,
      ),
    new Error(CREDENTIAL_PROMPT_FAILURE),
  )

  const prefix = '{"type":"result","id":"req-3","ok":true,"value":"'
  const suffix = '"}'
  const maxContentLen =
    CREDENTIAL_PROMPT_MAX_FRAME_BYTES - 1 - prefix.length - suffix.length
  const boundaryFrame = encodeCredentialPromptFrame({
    type: 'result',
    id: 'req-3',
    ok: true,
    value: 'a'.repeat(maxContentLen),
  })
  assert.equal(
    Buffer.byteLength(boundaryFrame, 'utf8'),
    CREDENTIAL_PROMPT_MAX_FRAME_BYTES,
  )

  assert.throws(
    () =>
      encodeCredentialPromptFrame({
        type: 'result',
        id: 'req-3',
        ok: true,
        value: 'a'.repeat(maxContentLen + 1),
      }),
    new Error(CREDENTIAL_PROMPT_FAILURE),
  )
})

test('decodeCredentialPromptFrame parses all valid message shapes and rejects malformed frames', () => {
  assert.deepEqual(
    decodeCredentialPromptFrame('{"type":"request","id":"id-1","key":"k"}'),
    { type: 'request', id: 'id-1', key: 'k' },
  )
  assert.deepEqual(
    decodeCredentialPromptFrame('{"type":"request","id":"id-2","key":null}'),
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- wire sentinel.
    { type: 'request', id: 'id-2', key: null },
  )
  assert.deepEqual(
    decodeCredentialPromptFrame('{"type":"accepted","id":"id-3"}'),
    { type: 'accepted', id: 'id-3' },
  )
  assert.deepEqual(
    decodeCredentialPromptFrame('{"type":"grant","id":"id-4"}'),
    {
      type: 'grant',
      id: 'id-4',
    },
  )
  assert.deepEqual(
    decodeCredentialPromptFrame('{"type":"complete","id":"id-5","ok":false}'),
    { type: 'complete', id: 'id-5', ok: false },
  )
  assert.deepEqual(
    decodeCredentialPromptFrame(
      '{"type":"result","id":"id-6","ok":true,"value":{"secret":1}}',
    ),
    { type: 'result', id: 'id-6', ok: true, value: { secret: 1 } },
  )

  const invalidFrames = [
    '{bad-json',
    'null',
    '[]',
    '"string"',
    '{"type":"grant"}',
    '{"type":"grant","id":123}',
    '{"type":"request","id":"id-1","key":123}',
    '{"type":"complete","id":"id-1","ok":"yes"}',
    '{"type":"result","id":"id-1"}',
    '{"type":"unknown","id":"id-1"}',
  ]
  for (const frame of invalidFrames) {
    assert.throws(
      () => decodeCredentialPromptFrame(frame),
      new Error(CREDENTIAL_PROMPT_FAILURE),
    )
  }
})
