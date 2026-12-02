import assert from 'node:assert/strict'
import test from 'node:test'

import {
  generateBrowserJevText,
  type BrowserJevTextPolicy,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/text-handoff.mts'
import type { BrowserJevNode } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

const TARGET: BrowserJevNode = {
  enabled: true,
  frameId: 'main',
  geometry: { height: 32, width: 200, x: 0, y: 0 },
  id: 'input-1',
  name: 'Note',
  occluded: false,
  options: [],
  role: 'textbox',
  scrollable: false,
}

const POLICY: BrowserJevTextPolicy = {
  allowDestructivePhrase: false,
  deadlineMs: 500,
  maxCharacters: 40,
}

// Synthetic secret-shaped token without safe-placeholder markers or runs.
const SYNTHETIC_SECRET = ['sk', 'tsec_', 'zy'.repeat(12)].join('')

test('generateBrowserJevText returns validated JSON text and truncates instruction to 240 chars', async () => {
  let seenInstruction = ''
  let seenTarget: unknown
  const longInstruction = 'a'.repeat(300)

  const result = await generateBrowserJevText(
    async (request, { signal }) => {
      assert.equal(signal.aborted, false)
      seenInstruction = request.instruction
      seenTarget = request.target
      return JSON.stringify({ text: 'Hello world' })
    },
    longInstruction,
    TARGET,
    POLICY,
  )

  assert.equal(result, 'Hello world')
  assert.equal(seenInstruction.length, 240)
  assert.deepEqual(seenTarget, {
    id: TARGET.id,
    name: TARGET.name,
    role: TARGET.role,
  })
})

test('generateBrowserJevText rejects invalid policies', async () => {
  const badPolicies: BrowserJevTextPolicy[] = [
    { allowDestructivePhrase: false, deadlineMs: 0, maxCharacters: 10 },
    { allowDestructivePhrase: false, deadlineMs: 1.5, maxCharacters: 10 },
    { allowDestructivePhrase: false, deadlineMs: 100, maxCharacters: 0 },
    { allowDestructivePhrase: false, deadlineMs: 100, maxCharacters: 2.5 },
  ]

  for (const policy of badPolicies) {
    await assert.rejects(
      () =>
        generateBrowserJevText(
          async () => '{"text":"ok"}',
          'Fill note',
          TARGET,
          policy,
        ),
      /Browser text handoff is invalid\./,
    )
  }
})

test('generateBrowserJevText rejects secret values in instruction or target metadata', async () => {
  await assert.rejects(
    () =>
      generateBrowserJevText(
        async () => '{"text":"ok"}',
        `Enter ${SYNTHETIC_SECRET}`,
        TARGET,
        POLICY,
      ),
    /Browser text handoff is unsafe\./,
  )

  await assert.rejects(
    () =>
      generateBrowserJevText(
        async () => '{"text":"ok"}',
        'Enter note',
        { ...TARGET, name: `Field ${SYNTHETIC_SECRET}` },
        POLICY,
      ),
    /Browser text handoff is unsafe\./,
  )
})

test('generateBrowserJevText handles pre-aborted signal, in-flight abort, deadline timeout, and generator errors', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(
    () =>
      generateBrowserJevText(
        async () => '{"text":"ok"}',
        'Fill note',
        TARGET,
        POLICY,
        { signal: preAborted.signal },
      ),
    /Browser text handoff is unavailable\./,
  )

  const inFlight = new AbortController()
  await assert.rejects(
    () =>
      generateBrowserJevText(
        () =>
          new Promise(() => {
            queueMicrotask(() => inFlight.abort())
          }),
        'Fill note',
        TARGET,
        { ...POLICY, deadlineMs: 5000 },
        { signal: inFlight.signal },
      ),
    /Browser text handoff is unavailable\./,
  )

  await assert.rejects(
    () =>
      generateBrowserJevText(() => new Promise(() => {}), 'Fill note', TARGET, {
        ...POLICY,
        deadlineMs: 10,
      }),
    /Browser text handoff is unavailable\./,
  )

  await assert.rejects(
    () =>
      generateBrowserJevText(
        async () => {
          throw new Error('boom')
        },
        'Fill note',
        TARGET,
        POLICY,
      ),
    /Browser text handoff is unavailable\./,
  )
})

test('generateBrowserJevText rejects immediately when controller aborts before operation awaits', async t => {
  t.mock.method(globalThis, 'setTimeout', ((fn: () => void) => {
    fn()
    return { unref: () => {} } as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout)

  await assert.rejects(
    () =>
      generateBrowserJevText(
        async () => '{"text":"ok"}',
        'Fill note',
        TARGET,
        POLICY,
      ),
    /Browser text handoff is unavailable\./,
  )
})

test('generateBrowserJevText rejects invalid, oversized, secret-bearing, and destructive outputs', async () => {
  const unsafeRawCases: unknown[] = [
    123,
    JSON.stringify({ text: 'x'.repeat(500) }),
    JSON.stringify({ text: SYNTHETIC_SECRET }),
    '{"text":""}',
    JSON.stringify({ text: 'x'.repeat(41) }),
    // Escaped underscore bypasses raw secret check and triggers decoded text secret check.
    `{"text":"${SYNTHETIC_SECRET.replace('_', '\\u005f')}"}`,
    JSON.stringify({ text: 'Please delete my account' }),
  ]

  for (const raw of unsafeRawCases) {
    await assert.rejects(
      () =>
        generateBrowserJevText(async () => raw, 'Fill note', TARGET, POLICY),
      /Browser text handoff is unsafe\./,
    )
  }

  const invalidRawCases = [
    'not-json',
    '"just a string"',
    'null',
    '{}',
    '{"text":"ok","extra":1}',
    '{"text":123}',
  ]

  for (const raw of invalidRawCases) {
    await assert.rejects(
      () =>
        generateBrowserJevText(async () => raw, 'Fill note', TARGET, POLICY),
      /Browser text handoff is invalid\./,
    )
  }

  const allowedDestructive = await generateBrowserJevText(
    async () => JSON.stringify({ text: 'delete draft' }),
    'Confirm',
    TARGET,
    { ...POLICY, allowDestructivePhrase: true },
  )
  assert.equal(allowedDestructive, 'delete draft')
})
