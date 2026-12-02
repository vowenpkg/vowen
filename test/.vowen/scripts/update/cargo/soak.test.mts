import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface HttpTextCall {
  url: string
  options: Record<string, unknown> | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.updateCargoSoakMocks')

const mockState = {
  calls: [] as HttpTextCall[],
  handler: async (
    _url: string,
    _options?: Record<string, unknown>,
  ): Promise<string> => '{}',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-soak-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateCargoSoakMocks')]
          export function httpText(url, options) {
            state.calls.push({ url, options })
            return state.handler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/cargo/soak.mts') &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cargo-soak-http-request' }
    }
    return nextResolve(specifier, context)
  },
})

const { assertCargoVersionSoaked, cargoVersionMeetsSoak } =
  await import('../../../../../.vowen/scripts/update/cargo/soak.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.calls.length = 0
  mockState.handler = async () => '{}'
}

test('cargoVersionMeetsSoak rejects non-object values and missing version entries', () => {
  const config = {
    packageName: 'ripgrep',
    version: '14.1.1',
    soakDays: 7,
    now: Date.parse('2026-04-15T00:00:00.000Z'),
  }
  assert.equal(cargoVersionMeetsSoak(null, config), false)
  assert.equal(cargoVersionMeetsSoak(undefined, config), false)
  assert.equal(cargoVersionMeetsSoak('invalid', config), false)
  assert.equal(cargoVersionMeetsSoak({}, config), false)
  assert.equal(cargoVersionMeetsSoak({ version: null }, config), false)
  assert.equal(cargoVersionMeetsSoak({ version: '14.1.1' }, config), false)
})

test('cargoVersionMeetsSoak checks crate, version, yanked status, soakDays, and timestamps', () => {
  const now = Date.parse('2026-04-15T00:00:00.000Z')
  const exactCutoffIso = new Date(now - 7 * 86_400_000).toISOString()
  const baseConfig = {
    packageName: 'ripgrep',
    version: '14.1.1',
    soakDays: 7,
    now,
  }
  const validPayload = {
    version: {
      crate: 'ripgrep',
      num: '14.1.1',
      yanked: false,
      created_at: exactCutoffIso,
    },
  }

  assert.equal(cargoVersionMeetsSoak(validPayload, baseConfig), true)
  assert.equal(
    cargoVersionMeetsSoak(
      {
        version: {
          ...validPayload.version,
          created_at: new Date(now - 10 * 86_400_000).toISOString(),
        },
      },
      baseConfig,
    ),
    true,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      {
        version: {
          ...validPayload.version,
          created_at: new Date(now - 7 * 86_400_000 + 1).toISOString(),
        },
      },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      { version: { ...validPayload.version, crate: 'other-crate' } },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      { version: { ...validPayload.version, num: '14.1.0' } },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      { version: { ...validPayload.version, yanked: true } },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      { version: { ...validPayload.version, created_at: 12_345 } },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(
      { version: { ...validPayload.version, created_at: 'not-a-date' } },
      baseConfig,
    ),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(validPayload, { ...baseConfig, soakDays: 0 }),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(validPayload, { ...baseConfig, soakDays: 1.5 }),
    false,
  )
  assert.equal(
    cargoVersionMeetsSoak(validPayload, { ...baseConfig, now: Number.NaN }),
    false,
  )
})

test('cargoVersionMeetsSoak defaults now to Date.now() when omitted', t => {
  const fixedNow = Date.parse('2026-04-20T12:00:00.000Z')
  t.mock.method(Date, 'now', () => fixedNow)

  assert.equal(
    cargoVersionMeetsSoak(
      {
        version: {
          crate: 'fd-find',
          num: '10.2.0',
          yanked: false,
          created_at: '2026-04-13T12:00:00.000Z',
        },
      },
      { packageName: 'fd-find', version: '10.2.0', soakDays: 7 },
    ),
    true,
  )
})

test('assertCargoVersionSoaked fetches crates.io metadata and accepts soaked versions', async () => {
  resetMocks()
  const now = Date.parse('2026-04-15T00:00:00.000Z')
  mockState.handler = async () =>
    JSON.stringify({
      version: {
        crate: 'scope/crate',
        num: '1.0.0+meta',
        yanked: false,
        created_at: '2026-04-01T00:00:00.000Z',
      },
    })

  await assertCargoVersionSoaked({
    packageName: 'scope/crate',
    version: '1.0.0+meta',
    soakDays: 7,
    now,
  })

  assert.deepEqual(mockState.calls, [
    {
      url: 'https://crates.io/api/v1/crates/scope%2Fcrate/1.0.0%2Bmeta',
      options: {
        headers: {
          'user-agent': 'vowen-update (github.com/example-org/vowen)',
        },
        timeout: 20_000,
      },
    },
  ])
})

test('assertCargoVersionSoaked throws on ineligible, malformed JSON, or transport failures', async () => {
  resetMocks()
  const now = Date.parse('2026-04-15T00:00:00.000Z')

  mockState.handler = async () =>
    JSON.stringify({
      version: {
        crate: 'ripgrep',
        num: '14.1.1',
        yanked: true,
        created_at: '2026-04-01T00:00:00.000Z',
      },
    })
  await assert.rejects(
    () =>
      assertCargoVersionSoaked({
        packageName: 'ripgrep',
        version: '14.1.1',
        soakDays: 7,
        now,
      }),
    /Cargo version is not eligible\. Where: targeted update\./,
  )

  mockState.handler = async () => 'not json'
  await assert.rejects(
    () =>
      assertCargoVersionSoaked({
        packageName: 'ripgrep',
        version: '14.1.1',
        soakDays: 7,
        now,
      }),
    SyntaxError,
  )

  mockState.handler = async () => {
    throw new Error('network blocked')
  }
  await assert.rejects(
    () =>
      assertCargoVersionSoaked({
        packageName: 'ripgrep',
        version: '14.1.1',
        soakDays: 7,
        now,
      }),
    /network blocked/,
  )
})
