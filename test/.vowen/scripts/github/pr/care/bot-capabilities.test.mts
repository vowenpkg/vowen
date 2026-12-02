import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach, describe } from 'node:test'

const tempCacheRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-bot-cap-'))
const prevXdgCacheHome = process.env['XDG_CACHE_HOME']
process.env['XDG_CACHE_HOME'] = tempCacheRoot

const spawnCalls: Array<{
  command: string
  args: readonly string[]
}> = []

let nextSpawnResult: { code: number; stdout: string; stderr: string } = {
  code: 1,
  stdout: '',
  stderr: '',
}

const SPAWN_STATE_KEY = Symbol.for('vowen.test.botCapabilities.spawnState')
;(globalThis as Record<PropertyKey, unknown>)[SPAWN_STATE_KEY] = {
  calls: spawnCalls,
  getResult: () => nextSpawnResult,
}

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const key = Symbol.for('vowen.test.botCapabilities.spawnState')
export async function spawn(command, args) {
  const state = globalThis[key]
  state.calls.push({ command, args })
  return state.getResult()
}
`)}`

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/pr/care/gh.mts') &&
      specifier === '../../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const {
  botCapabilityKey,
  clearBotCapabilities,
  discoverCursorCapability,
  readBotCapability,
  writeBotCapability,
} =
  await import('../../../../../../.vowen/scripts/github/pr/care/bot-capabilities.mts')
const { writeBotState } =
  await import('../../../../../../.vowen/scripts/github/pr/care/bot-state.mts')

import type {
  BotCapability,
  BotIdentity,
} from '../../../../../../.vowen/scripts/github/pr/care/bot-capabilities.mts'

after(() => {
  if (prevXdgCacheHome === undefined) {
    delete process.env['XDG_CACHE_HOME']
  } else {
    process.env['XDG_CACHE_HOME'] = prevXdgCacheHome
  }
  delete (globalThis as Record<PropertyKey, unknown>)[SPAWN_STATE_KEY]
  hooks.deregister()
  rmSync(tempCacheRoot, { recursive: true, force: true })
})

const IDENTITY: BotIdentity = {
  host: 'github.com',
  principal: 'octocat',
  repositoryId: 42,
}

function makeCapability(overrides: Partial<BotCapability> = {}): BotCapability {
  return {
    actor: 'cursor[bot]',
    authorization: 'supported',
    automatic: 'unknown',
    evidence: ['Bugbot review observed'],
    observedAt: 1_700_000_000_000,
    state: 'supported',
    trigger: '@cursor review',
    ...overrides,
  }
}

describe('bot-capabilities', () => {
  beforeEach(async () => {
    await clearBotCapabilities()
    spawnCalls.length = 0
    nextSpawnResult = { code: 1, stdout: '', stderr: '' }
  })

  test('botCapabilityKey produces deterministic sha256 cache keys', () => {
    const keyA = botCapabilityKey(IDENTITY, 'cursor[bot]')
    const keyB = botCapabilityKey(IDENTITY, 'cursor[bot]')
    const keyC = botCapabilityKey(IDENTITY, 'other[bot]')
    assert.equal(keyA, keyB)
    assert.notEqual(keyA, keyC)
    assert.match(keyA, /^vowen:pr-care:bot-capability:v1:[0-9a-f]{64}$/)
  })

  test('writeBotCapability and readBotCapability respect validity, unknown state, and TTLs', async () => {
    const now = 1_700_000_000_000

    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Unknown state is never cached.
    await writeBotCapability(
      IDENTITY,
      makeCapability({ state: 'unknown', trigger: null, observedAt: now }),
    )
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Invalid capability is ignored by writeBotCapability.
    await writeBotCapability(IDENTITY, {
      actor: 123,
    } as unknown as BotCapability)
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Supported capability has 24h TTL.
    const supported = makeCapability({ observedAt: now, state: 'supported' })
    await writeBotCapability(IDENTITY, supported)
    assert.deepEqual(
      await readBotCapability(IDENTITY, 'cursor[bot]', now + 23 * 3_600_000),
      supported,
    )
    // Future observedAt is treated as stale and removed.
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now - 1),
      undefined,
    )

    // Expired supported entry is removed.
    await writeBotCapability(IDENTITY, supported)
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now + 24 * 3_600_000),
      undefined,
    )

    // Unsupported capability has 1h TTL.
    const unsupported = makeCapability({
      observedAt: now,
      state: 'unsupported',
      trigger: null,
    })
    await writeBotCapability(IDENTITY, unsupported)
    assert.deepEqual(
      await readBotCapability(IDENTITY, 'cursor[bot]', now + 59 * 60_000),
      unsupported,
    )
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now + 60 * 60_000),
      undefined,
    )
  })

  test('readBotCapability removes corrupt, non-matching, or non-capability cache entries', async () => {
    const now = 1_700_000_000_000
    const key = botCapabilityKey(IDENTITY, 'cursor[bot]')

    // Corrupt JSON
    await writeBotState(key, '{not-json')
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Non-object JSON
    await writeBotState(key, 'null')
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Invalid capability fields
    await writeBotState(
      key,
      JSON.stringify({ ...makeCapability(), evidence: [123] }),
    )
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Actor mismatch
    await writeBotState(
      key,
      JSON.stringify(
        makeCapability({ actor: 'someone-else', observedAt: now }),
      ),
    )
    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )

    // Swallow removeBotState error when cache directory is read-only
    await writeBotState(key, '{broken')
    const stateDir = path.join(tempCacheRoot, 'vowen', 'pr-care')
    chmodSync(stateDir, 0o500)
    try {
      assert.equal(
        await readBotCapability(IDENTITY, 'cursor[bot]', now),
        undefined,
      )
    } finally {
      chmodSync(stateDir, 0o700)
    }
  })

  test('clearBotCapabilities removes only capability entries', async () => {
    const now = 1_700_000_000_000
    await writeBotCapability(IDENTITY, makeCapability({ observedAt: now }))
    await writeBotState('vowen:pr-care:other-state', 'keep-me')

    await clearBotCapabilities()

    assert.equal(
      await readBotCapability(IDENTITY, 'cursor[bot]', now),
      undefined,
    )
    const stateDir = path.join(tempCacheRoot, 'vowen', 'pr-care')
    const files = readdirSync(stateDir)
    assert.equal(files.length, 1)
    assert.match(files[0] ?? '', /^vowen%3Apr-care%3Aother-state-/)
  })

  test('discoverCursorCapability returns cached capability with updated authorization unless refresh is set', async () => {
    const now = 1_700_000_000_000
    await writeBotCapability(
      IDENTITY,
      makeCapability({ authorization: 'unknown', observedAt: now }),
    )

    const calls: Array<readonly string[]> = []
    const cachedResult = await discoverCursorCapability(
      'acme/repo',
      IDENTITY,
      7,
      {
        now,
        gh: async args => {
          calls.push(args)
          return { exitCode: 0, stdout: '"read"' }
        },
      },
    )

    assert.equal(calls.length, 1)
    assert.equal(cachedResult.authorization, 'unsupported')
    assert.equal(cachedResult.state, 'supported')

    // With refresh: true, ignores cache and inspects reviews/checks
    const refreshResult = await discoverCursorCapability(
      'acme/repo',
      IDENTITY,
      7,
      {
        now,
        refresh: true,
        gh: async args => {
          const joined = args.join(' ')
          if (joined.includes('/collaborators/')) {
            return { exitCode: 0, stdout: '"admin"' }
          }
          if (joined.includes('/reviews')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                [
                  {
                    user: { login: 'cursor[bot]' },
                    body: 'Found issue <!-- BUGBOT_REVIEW -->',
                  },
                ],
              ]),
            }
          }
          return { exitCode: 1, stdout: '' }
        },
      },
    )

    assert.equal(refreshResult.authorization, 'supported')
    assert.equal(refreshResult.state, 'supported')
    assert.equal(refreshResult.trigger, '@cursor review')
    assert.deepEqual(refreshResult.evidence, [
      'successful Cursor review contains the Bugbot marker',
    ])
  })

  test('discoverCursorCapability handles default options and fallback check-run evidence', async () => {
    // Default options (uses mocked spawn via runGh)
    const defaultResult = await discoverCursorCapability(
      'acme/repo',
      IDENTITY,
      1,
    )
    assert.equal(defaultResult.authorization, 'unknown')
    assert.equal(defaultResult.state, 'unknown')
    assert.equal(defaultResult.trigger, null)
    assert.deepEqual(defaultResult.evidence, [
      'GitHub review history unavailable; authorization or network state is unknown',
    ])
    assert.ok(spawnCalls.length >= 2)

    // Non-array reviews page without marker + check-run fallback with various malformed/matching pages
    const now = 1_700_000_000_000
    const checkRunResult = await discoverCursorCapability(
      'acme/repo',
      IDENTITY,
      9,
      {
        now,
        refresh: true,
        gh: async args => {
          const joined = args.join(' ')
          if (joined.includes('/collaborators/')) {
            return { exitCode: 0, stdout: '"triage"' }
          }
          if (joined.includes('/reviews')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { user: { login: 'someone' }, body: 'lgtm' },
              ]),
            }
          }
          if (joined.includes('/pulls?state=all')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { number: 1, head: {} },
                { number: 2, head: { sha: 'sha-fail' } },
                { number: 3, head: { sha: 'sha-bad-json' } },
                { number: 4, head: { sha: 'sha-no-match' } },
                { head: { sha: 'sha-cursor-obj' } },
              ]),
            }
          }
          if (joined.includes('sha-fail')) {
            return { exitCode: 1, stdout: '' }
          }
          if (joined.includes('sha-bad-json')) {
            return { exitCode: 0, stdout: '{invalid' }
          }
          if (joined.includes('sha-no-match')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                [{ app: { slug: 'other-bot' } }],
                null,
                { check_runs: 'invalid' },
              ]),
            }
          }
          if (joined.includes('sha-cursor-obj')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { check_runs: [{ app: { slug: 'cursor' } }] },
              ]),
            }
          }
          return { exitCode: 1, stdout: '' }
        },
      },
    )

    assert.equal(checkRunResult.authorization, 'unsupported')
    assert.equal(checkRunResult.state, 'supported')
    assert.equal(checkRunResult.trigger, '@cursor review')
    assert.deepEqual(checkRunResult.evidence, [
      'no positive Cursor Bugbot evidence in this PR; support remains unknown',
      'Cursor GitHub App check evidence on PR #unknown',
    ])

    // Unparseable reviews JSON and non-array recentPrs
    const badReviewsResult = await discoverCursorCapability(
      'acme/repo',
      IDENTITY,
      10,
      {
        now,
        refresh: true,
        gh: async args => {
          const joined = args.join(' ')
          if (joined.includes('/collaborators/')) {
            return { exitCode: 0, stdout: '"maintain"' }
          }
          if (joined.includes('/reviews')) {
            return { exitCode: 0, stdout: '{bad-json' }
          }
          return { exitCode: 0, stdout: '{}' }
        },
      },
    )

    assert.equal(badReviewsResult.authorization, 'supported')
    assert.equal(badReviewsResult.state, 'unknown')
    assert.equal(badReviewsResult.trigger, null)
    assert.deepEqual(badReviewsResult.evidence, [
      'GitHub review history could not be parsed; support remains unknown',
    ])
  })
})
