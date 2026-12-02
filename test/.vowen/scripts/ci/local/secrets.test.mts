import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  createLocalCiSecretMasker,
  localCiSecretMasker,
  validateLocalCiJobGenerator,
} from '../../../../../.vowen/scripts/ci/local/secrets.mts'

const EXPECTED_GENERATOR_DIGEST =
  'f06be7430ce56a8712efa81a16b4a3fa122e6f0e00bed0f7171c1924dd877b00'

function makeJobResponseBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    Variables: {
      'system.github.token': { Value: 'placeholder', IsSecret: false },
      CUSTOM_SECRET: { Value: 'my-secret-value' },
      PLAIN_VAR: { Value: 'hello' },
      NOT_STRING: { Value: 42 },
      INVALID_SHAPE: 'ignored',
    },
    MaskHints: [],
    ContextData: {
      github: {
        t: 2,
        d: [{ k: 'token', v: { t: 0, s: 'placeholder' } }],
      },
    },
    ...overrides,
  })
}

test('validateLocalCiJobGenerator accepts matching digest and rejects unknown source', t => {
  assert.throws(
    () => validateLocalCiJobGenerator('unknown-generator-source'),
    /Local CI secret masking is unavailable\. Where: job handoff\. Saw: an unknown job generator digest/,
  )

  const originalCreateHash = crypto.createHash
  t.mock.method(crypto, 'createHash', (algorithm: string) => {
    const hash = originalCreateHash(algorithm)
    t.mock.method(hash, 'digest', () => EXPECTED_GENERATOR_DIGEST)
    return hash
  })

  assert.doesNotThrow(() => validateLocalCiJobGenerator('stubbed-source'))
})

test('captureLocalCiSecrets returns steps unchanged for empty steps, non-plain secrets, or no matched secrets', () => {
  const masker = createLocalCiSecretMasker()
  const steps = [{ id: 's1', run: 'echo hello' }]

  assert.equal(masker.captureLocalCiSecrets([], { A: 'secret-val' }).length, 0)
  assert.equal(masker.captureLocalCiSecrets(steps, null), steps)
  assert.equal(masker.captureLocalCiSecrets(steps, ['not-plain']), steps)
  assert.equal(
    masker.captureLocalCiSecrets(steps, {
      SHORT: 'abc',
      NUM: 12_345,
      UNUSED: 'unused-secret-value',
      GITHUB_TOKEN: '  x ',
    }),
    steps,
  )
})

test('captureLocalCiSecrets rejects preexisting provenance, oversized sets, and full cache', () => {
  const masker = createLocalCiSecretMasker({ limit: 1 })

  assert.throws(
    () =>
      masker.captureLocalCiSecrets([{ VowenSecretRef: 'existing' }], {
        A: 'abcd',
      }),
    /preexisting secret provenance/,
  )
  assert.throws(
    () =>
      masker.captureLocalCiSecrets([{ VowenSecretMaskingRequired: true }], {
        A: 'abcd',
      }),
    /preexisting secret provenance/,
  )

  // More than 256 matched secret values
  const manySecrets: Record<string, string> = {}
  const manyText: string[] = []
  for (let i = 0; i < 257; i += 1) {
    const val = `secret_${String(i).padStart(4, '0')}`
    manySecrets[`K_${i}`] = val
    manyText.push(val)
  }
  assert.throws(
    () =>
      masker.captureLocalCiSecrets([{ run: manyText.join(' ') }], manySecrets),
    /an oversized secret set/,
  )

  // Total byte length > 262_144
  const hugeSecret = 'x'.repeat(262_145)
  assert.throws(
    () =>
      masker.captureLocalCiSecrets([{ run: hugeSecret }], { BIG: hugeSecret }),
    /an oversized secret set/,
  )

  // Cache limit reached
  const first = masker.captureLocalCiSecrets([{ run: 'val-one' }], {
    ONE: 'val-one',
  })
  assert.equal(first[0]?.['VowenSecretMaskingRequired'], true)
  assert.throws(
    () =>
      masker.captureLocalCiSecrets([{ run: 'val-two' }], { TWO: 'val-two' }),
    /a full secret reference cache/,
  )
})

test('maskLocalCiJobResponse masks variables, updates GitHub token, adds regex-escaped MaskHints, and touches lifetime', () => {
  let now = 1000
  const masker = createLocalCiSecretMasker({
    clock: () => now,
    lifetimeMs: 500,
  })
  const multiline = 'line-one\nline-two[.*+?]'
  const steps = masker.captureLocalCiSecrets(
    [
      {
        run: `echo "${multiline}" && echo "  spaced-secret  "`,
      },
    ],
    {
      GITHUB_TOKEN: 'ghs_test_token_1234',
      MULTI: multiline,
      SPACED: '  spaced-secret  ',
      SHORT_LINE_MATCH: 'ab\nline-one',
    },
  )

  const ref = steps[0]!['VowenSecretRef']
  assert.equal(typeof ref, 'string')
  assert.equal(Object.getPrototypeOf(steps[0]), null)

  // Advance partway and resolve once to verify touchedAt is refreshed.
  now = 1300
  const response = {
    Status: 200,
    Body: makeJobResponseBody({
      Variables: {
        'system.github.token': { Value: 'placeholder', IsSecret: false },
        MATCHED: { Value: `prefix ${multiline}` },
        SHORT_MULTILINE: { Value: 'ab\nline-one' },
        UNMATCHED: { Value: 'public-value' },
        NON_STR: { Value: 123 },
        NOT_OBJ: 'skip-me',
      },
    }),
  }

  const masked = masker.maskLocalCiJobResponse(
    { steps: ['non-object-step', { id: 'plain' }, ...steps] },
    response,
  )
  assert.equal(Object.getPrototypeOf(masked), null)
  const parsed = JSON.parse(masked.Body) as {
    Variables: Record<string, Record<string, unknown>>
    MaskHints: Array<{ Type: number; Value: string }>
    ContextData: { github: { d: Array<{ k: string; v: { s: string } }> } }
  }
  assert.equal(
    parsed.Variables['system.github.token']!['Value'],
    'ghs_test_token_1234',
  )
  assert.equal(parsed.Variables['system.github.token']!['IsSecret'], true)
  assert.equal(parsed.Variables['MATCHED']!['IsSecret'], true)
  assert.equal(parsed.Variables['SHORT_MULTILINE']!['IsSecret'], undefined)
  assert.equal(parsed.Variables['UNMATCHED']!['IsSecret'], undefined)
  assert.equal(parsed.ContextData.github.d[0]!.v.s, 'ghs_test_token_1234')

  const hintValues = parsed.MaskHints.map(hint => hint.Value)
  assert.ok(hintValues.includes('line-two\\[\\.\\*\\+\\?\\]'))
  assert.ok(hintValues.includes('spaced-secret'))
  assert.ok(hintValues.includes('ghs_test_token_1234'))
  assert.ok(parsed.MaskHints.every(hint => hint.Type === 2))

  // Still alive at 1700 because touchedAt was refreshed to 1300 (1300 + 500 = 1800)
  now = 1700
  assert.doesNotThrow(() =>
    masker.maskLocalCiJobResponse(
      { steps },
      { Status: 200, Body: makeJobResponseBody() },
    ),
  )

  // Expired at 2200 (1700 + 500)
  now = 2200
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps },
        { Status: 200, Body: makeJobResponseBody() },
      ),
    /an unknown or expired secret reference/,
  )
})

test('maskLocalCiJobResponse returns response unchanged when payload has no secret references', () => {
  const response = { Body: 'not-even-json' }
  assert.equal(
    localCiSecretMasker.maskLocalCiJobResponse(null, response),
    response,
  )
  assert.equal(
    localCiSecretMasker.maskLocalCiJobResponse({ steps: 'invalid' }, response),
    response,
  )
  assert.equal(
    localCiSecretMasker.maskLocalCiJobResponse(
      { steps: [{ id: 'a' }] },
      response,
    ),
    response,
  )
})

test('maskLocalCiJobResponse rejects invalid provenance, conflicting refs, and malformed job responses', () => {
  const masker = createLocalCiSecretMasker()
  const stepsA = masker.captureLocalCiSecrets([{ run: 'secret-alpha' }], {
    A: 'secret-alpha',
  })
  const stepsB = masker.captureLocalCiSecrets([{ run: 'secret-beta' }], {
    B: 'secret-beta',
  })
  const response = { Body: makeJobResponseBody() }

  // Incomplete provenance
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: [{ VowenSecretMaskingRequired: true }] },
        response,
      ),
    /incomplete secret provenance/,
  )
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        {
          steps: [{ VowenSecretRef: 'abc', VowenSecretMaskingRequired: false }],
        },
        response,
      ),
    /incomplete secret provenance/,
  )

  // Conflicting references across steps
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: [...stepsA, ...stepsB] },
        response,
      ),
    /conflicting secret provenance references/,
  )

  // Invalid JSON in response.Body
  assert.throws(
    () => masker.maskLocalCiJobResponse({ steps: stepsA }, { Body: '{bad' }),
    /an invalid job response/,
  )

  // Unsupported response shapes
  for (const body of [
    JSON.stringify([]),
    JSON.stringify({ Variables: null, MaskHints: [] }),
    JSON.stringify({ Variables: {}, MaskHints: 'bad' }),
  ]) {
    assert.throws(
      () => masker.maskLocalCiJobResponse({ steps: stepsA }, { Body: body }),
      /an unsupported job response/,
    )
  }

  // Missing or malformed GitHub token structures when GITHUB_TOKEN was captured
  const tokenSteps = masker.captureLocalCiSecrets([{ run: 'echo hi' }], {
    GITHUB_TOKEN: 'ghs_valid_token_9999',
  })
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: tokenSteps },
        { Body: JSON.stringify({ Variables: {}, MaskHints: [] }) },
      ),
    /an unsupported GitHub token variable/,
  )
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: tokenSteps },
        {
          Body: makeJobResponseBody({
            ContextData: { github: { t: 1, d: [] } },
          }),
        },
      ),
    /an unsupported typed GitHub context shape/,
  )
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: tokenSteps },
        {
          Body: makeJobResponseBody({
            ContextData: {
              github: { t: 2, d: [{ k: 'other', v: { t: 0, s: 'x' } }] },
            },
          }),
        },
      ),
    /an unsupported typed GitHub token leaf/,
  )
  assert.throws(
    () =>
      masker.maskLocalCiJobResponse(
        { steps: tokenSteps },
        {
          Body: makeJobResponseBody({
            ContextData: {
              github: { t: 2, d: [{ k: 'token', v: { t: 1, s: 'x' } }] },
            },
          }),
        },
      ),
    /an unsupported typed GitHub token leaf/,
  )
})
