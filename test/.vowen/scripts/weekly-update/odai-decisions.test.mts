import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  OdaiBatchEntry,
  OdaiBatchRun,
  RunOdaiConfig,
} from '../../../../.vowen/scripts/ai/odai.mts'
import type * as OdaiDecisionsModule from '../../../../.vowen/scripts/weekly-update/odai-decisions.mts'

interface OdaiMockState {
  batchCalls: Array<{
    config: RunOdaiConfig
    entries: readonly OdaiBatchEntry[]
  }>
  batchImpl: (
    entries: readonly OdaiBatchEntry[],
    config: RunOdaiConfig,
  ) => Promise<OdaiBatchRun>
  localAssistEnabledImpl: (cwd: string) => boolean
  resolveOdaiBinImpl: () => string | undefined
}

const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.odaiDecisions.test.mocks')
const mockState: OdaiMockState = {
  batchCalls: [],
  batchImpl: async () => ({
    outcome: 'skipped',
    reason: 'unmocked batch',
  }),
  localAssistEnabledImpl: () => true,
  resolveOdaiBinImpl: () => '/usr/local/bin/odai',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const ODAI_DECISIONS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/odai-decisions.mts'),
).href
const MOCK_ODAI_URL = 'mock:weekly-update-odai?odai-decisions-test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_ODAI_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.weeklyUpdate.odaiDecisions.test.mocks')]
          export function localAssistEnabled(cwd) {
            return state.localAssistEnabledImpl(cwd)
          }
          export function resolveOdaiBin() {
            return state.resolveOdaiBinImpl()
          }
          export async function runOdaiBatch(entries, config) {
            state.batchCalls.push({ entries, config })
            return state.batchImpl(entries, config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ODAI_DECISIONS_URL &&
      specifier === '../ai/odai.mts'
    ) {
      return { shortCircuit: true, url: MOCK_ODAI_URL }
    }
    return nextResolve(specifier, context)
  },
})

const { ODAI_DECISION_TIMEOUT_MS, runOdaiDecisions } = (await import(
  ODAI_DECISIONS_URL
)) as typeof OdaiDecisionsModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  mockState.batchCalls = []
  mockState.localAssistEnabledImpl = () => true
  mockState.resolveOdaiBinImpl = () => '/usr/local/bin/odai'
  mockState.batchImpl = async () => ({
    outcome: 'skipped',
    reason: 'unmocked batch',
  })
  t.after(() => {
    mockState.batchCalls = []
  })
}

const SAMPLE_DIFF = [
  'diff --git a/package.json b/package.json',
  '--- a/package.json',
  '+++ b/package.json',
  '@@ -1,5 +1,5 @@',
  ' {',
  '   "dependencies": {',
  '-    "vitest": "1.0.0"',
  '+    "vitest": "2.0.0"',
  '   }',
  ' }',
].join('\n')

test('runOdaiDecisions skips when localAssist is disabled, odai bin is missing, or inputs are empty', async t => {
  resetMocks(t)

  mockState.localAssistEnabledImpl = cwd => {
    assert.equal(cwd, '/tmp/repo')
    return false
  }
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: SAMPLE_DIFF,
      outdatedText: 'vitest 1.0.0 2.0.0',
      soakWindowDays: 7,
    }),
    { outcome: 'skipped', reason: 'ai.localAssist is not enabled' },
  )
  assert.equal(mockState.batchCalls.length, 0)

  mockState.localAssistEnabledImpl = () => true
  mockState.resolveOdaiBinImpl = () => undefined
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: SAMPLE_DIFF,
      outdatedText: 'vitest 1.0.0 2.0.0',
      soakWindowDays: 7,
    }),
    { outcome: 'skipped', reason: 'no odai bin resolved' },
  )
  assert.equal(mockState.batchCalls.length, 0)

  mockState.resolveOdaiBinImpl = () => '/usr/local/bin/odai'
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: '   \n',
      outdatedText: '  \t ',
      soakWindowDays: 7,
    }),
    {
      outcome: 'skipped',
      reason: 'no applied diff and no outdated candidates — nothing to decide',
    },
  )
  assert.equal(mockState.batchCalls.length, 0)
})

test('runOdaiDecisions propagates non-ok batch runs and fails on unknown-only lines', async t => {
  resetMocks(t)

  mockState.batchImpl = async () => ({
    outcome: 'skipped',
    reason: 'no backend available',
  })
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: SAMPLE_DIFF,
      outdatedText: '',
      soakWindowDays: 7,
    }),
    { outcome: 'skipped', reason: 'no backend available' },
  )

  mockState.batchImpl = async () => ({
    outcome: 'failed',
    reason: 'odai crashed',
  })
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: '',
      outdatedText: 'vitest 1.0.0 2.0.0',
      soakWindowDays: 7,
    }),
    { outcome: 'failed', reason: 'odai crashed' },
  )

  mockState.batchImpl = async () => ({
    outcome: 'ok',
    lines: [{ id: 'unexpected', ok: true, value: {} }],
  })
  assert.deepEqual(
    await runOdaiDecisions({
      cwd: '/tmp/repo',
      diffText: SAMPLE_DIFF,
      outdatedText: 'vitest 1.0.0 2.0.0',
      soakWindowDays: 7,
    }),
    { outcome: 'failed', reason: 'odai batch returned no known lines' },
  )
})

test('runOdaiDecisions renders classification flags, surprise warning, and update plan table', async t => {
  resetMocks(t)

  mockState.batchImpl = async () => ({
    outcome: 'ok',
    lines: [
      {
        id: 'classify',
        ok: true,
        value: {
          flags: ['major-bump', '', 123, 'new-install-script'],
          note: 'Major vitest bump with install script.',
          surprise: true,
        },
      },
      {
        id: 'plan',
        ok: true,
        value: {
          updates: [
            {
              from: '1.0.0',
              name: 'oxlint',
              reason: 'soaked patch release',
              to: '1.0.1',
            },
            { name: 'bad-row', from: 123, to: '2.0.0', reason: 'invalid' },
            null,
          ],
        },
      },
    ],
  })

  const res = await runOdaiDecisions({
    cwd: '/tmp/repo',
    diffText: SAMPLE_DIFF,
    outdatedText: 'oxlint 1.0.0 1.0.1',
    soakWindowDays: 7,
  })
  assert.equal(res.outcome, 'ok')
  assert.equal(mockState.batchCalls.length, 1)
  assert.deepEqual(mockState.batchCalls[0]?.config, {
    bin: '/usr/local/bin/odai',
    cwd: '/tmp/repo',
    timeoutMs: ODAI_DECISION_TIMEOUT_MS,
  })
  assert.equal(mockState.batchCalls[0]?.entries.length, 2)
  assert.equal(mockState.batchCalls[0]?.entries[0]?.id, 'classify')
  assert.equal(mockState.batchCalls[0]?.entries[0]?.task, 'classify-deps')
  assert.equal(mockState.batchCalls[0]?.entries[1]?.id, 'plan')
  assert.equal(mockState.batchCalls[0]?.entries[1]?.task, 'weekly-update')
  assert.deepEqual(mockState.batchCalls[0]?.entries[1]?.input, {
    outdated: 'oxlint 1.0.0 1.0.1',
    soakWindowDays: 7,
  })

  if (res.outcome === 'ok') {
    assert.match(res.markdown, /### On-device decision receipts \(odai\)/u)
    assert.match(
      res.markdown,
      /\*\*Change classification:\*\* Major vitest bump with install script\. \(flags: major-bump, new-install-script\)/u,
    )
    assert.match(
      res.markdown,
      /> \[!WARNING\]\n> The model flagged this change as SURPRISING — review before merge\./u,
    )
    assert.match(res.markdown, /\*\*Update plan \(soak 7d\):\*\*/u)
    assert.match(
      res.markdown,
      /\| oxlint \| 1\.0\.0 \| 1\.0\.1 \| soaked patch release \|/u,
    )
    assert.match(res.markdown, /2 malformed row\(s\) dropped by validation\./u)
  }
})

test('runOdaiDecisions renders clean replies, empty candidates, and invalid/error sections', async t => {
  resetMocks(t)

  mockState.batchImpl = async () => ({
    outcome: 'ok',
    lines: [
      {
        id: 'classify',
        ok: true,
        value: {
          flags: [],
          note: 'Routine patch bumps.',
          surprise: false,
        },
      },
      {
        id: 'plan',
        ok: true,
        value: { updates: [] },
      },
    ],
  })

  const clean = await runOdaiDecisions({
    cwd: '/tmp/repo',
    diffText: SAMPLE_DIFF,
    outdatedText: 'oxlint 1.0.0 1.0.1',
    soakWindowDays: 14,
  })
  assert.equal(clean.outcome, 'ok')
  if (clean.outcome === 'ok') {
    assert.ok(
      clean.markdown.includes(
        '**Change classification:** Routine patch bumps.',
      ),
    )
    assert.ok(!clean.markdown.includes('(flags:'))
    assert.ok(!clean.markdown.includes('SURPRISING'))
    assert.ok(
      clean.markdown.includes(
        '**Update plan (soak 14d):** no candidates proposed.',
      ),
    )
  }

  mockState.batchImpl = async () => ({
    outcome: 'ok',
    lines: [
      { id: 'classify', ok: true, value: { note: 123, flags: 'bad' } },
      { id: 'plan', ok: true, value: { updates: 'not-an-array' } },
    ],
  })
  const invalidShape = await runOdaiDecisions({
    cwd: '/tmp/repo',
    diffText: SAMPLE_DIFF,
    outdatedText: 'oxlint 1.0.0 1.0.1',
    soakWindowDays: 7,
  })
  assert.equal(invalidShape.outcome, 'ok')
  if (invalidShape.outcome === 'ok') {
    assert.ok(
      invalidShape.markdown.includes(
        '**Change classification:** unavailable — reply failed validation',
      ),
    )
    assert.ok(
      invalidShape.markdown.includes(
        '**Update plan:** unavailable — reply failed validation',
      ),
    )
  }

  mockState.batchImpl = async () => ({
    outcome: 'ok',
    lines: [
      { id: 'classify', ok: false, error: 'classify timeout' },
      { id: 'plan', ok: false, error: 'plan timeout' },
    ],
  })
  const taskErrors = await runOdaiDecisions({
    cwd: '/tmp/repo',
    diffText: SAMPLE_DIFF,
    outdatedText: 'oxlint 1.0.0 1.0.1',
    soakWindowDays: 7,
  })
  assert.equal(taskErrors.outcome, 'ok')
  if (taskErrors.outcome === 'ok') {
    assert.ok(
      taskErrors.markdown.includes(
        '**Change classification:** unavailable — classify timeout',
      ),
    )
    assert.ok(
      taskErrors.markdown.includes(
        '**Update plan:** unavailable — plan timeout',
      ),
    )
  }
})
