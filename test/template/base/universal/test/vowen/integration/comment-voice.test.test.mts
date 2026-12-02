import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RecordedTest {
  fn: () => Promise<void> | void
  name: string
}

interface VitestHarnessState {
  afterAlls: Array<() => Promise<void> | void>
  beforeAlls: Array<() => Promise<void> | void>
  tests: RecordedTest[]
}

const HARNESS_KEY = Symbol.for('vowen.test.integrationCommentVoiceVitest')
const harnessState: VitestHarnessState = {
  afterAlls: [],
  beforeAlls: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = harnessState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../template/base/universal/test/vowen/integration/comment-voice.test.mts',
      import.meta.url,
    ),
  ),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return {
        shortCircuit: true,
        url: 'mock:integration-comment-voice-vitest',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:integration-comment-voice-vitest') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.integrationCommentVoiceVitest')]
          const stubbedEnvs = new Map()
          export function beforeAll(fn) { state.beforeAlls.push(fn) }
          export function afterAll(fn) { state.afterAlls.push(fn) }
          export function describe(_name, fn) { fn() }
          export function it(name, fn) { state.tests.push({ name, fn }) }
          export const vi = {
            stubEnv(key, value) {
              if (!stubbedEnvs.has(key)) {
                stubbedEnvs.set(key, process.env[key])
              }
              process.env[key] = value
            },
            unstubAllEnvs() {
              for (const [key, prev] of stubbedEnvs.entries()) {
                if (prev === undefined) {
                  delete process.env[key]
                } else {
                  process.env[key] = prev
                }
              }
              stubbedEnvs.clear()
            },
          }
          export function expect(actual) {
            return {
              toBe(expected) { assert.strictEqual(actual, expected) },
              toContain(substr) {
                assert.ok(String(actual).includes(substr), 'Expected ' + String(actual) + ' to contain ' + substr)
              },
              toMatch(re) {
                assert.match(String(actual), re)
              },
              not: {
                toContain(substr) {
                  assert.ok(!String(actual).includes(substr), 'Expected ' + String(actual) + ' not to contain ' + substr)
                },
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  return fn().finally(() => {
    for (const [key, prev] of saved.entries()) {
      if (prev === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prev
      }
    }
  })
}

describe('integration/comment-voice.test.mts', () => {
  it('executes all registered integration tests and lifecycle hooks across env branches', async () => {
    assert.equal(harnessState.beforeAlls.length, 1)
    assert.equal(harnessState.afterAlls.length, 1)
    assert.equal(harnessState.tests.length, 8)

    for (const hook of harnessState.beforeAlls) {
      await hook()
    }
    try {
      await withEnv(
        { FORCE_HYPERLINK: undefined, NO_HYPERLINK: undefined },
        async () => {
          for (const recorded of harnessState.tests) {
            await recorded.fn()
          }
        },
      )

      const envRestoreTests = harnessState.tests.filter(
        recorded =>
          recorded.name.includes('pbcopy fallback') ||
          recorded.name.includes('click-to-copy link'),
      )
      assert.equal(envRestoreTests.length, 2)
      await withEnv({ FORCE_HYPERLINK: '0', NO_HYPERLINK: '0' }, async () => {
        for (const recorded of envRestoreTests) {
          await recorded.fn()
        }
      })
    } finally {
      for (const hook of harnessState.afterAlls) {
        await hook()
      }
    }
  })
})
