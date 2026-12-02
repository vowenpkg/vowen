import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface StalePrMockState {
  isWin32: boolean
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ stdout: string | undefined }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wu-stale-pr-'))
const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.stalePr.test.mocks')

function createDefaultState(): StalePrMockState {
  return {
    isWin32: false,
    spawnCalls: [],
    spawnImpl: async () => ({ stdout: 'null' }),
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../../.vowen/scripts', import.meta.url),
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/stale-pr.mts'),
).href
const PLATFORM_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'constants/platform.mts'),
).href
const PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/process.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_PREFIX = 'mock:stale-pr/'

const MOCK_MODULES = new Map<string, { mockUrl: string; source: string }>([
  [
    PLATFORM_URL,
    {
      mockUrl: `${MOCK_PREFIX}platform`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.stalePr.test.mocks')]
export function isWin32() {
  return s().isWin32
}
`,
    },
  ],
  [
    PROCESS_URL,
    {
      mockUrl: `${MOCK_PREFIX}process`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.stalePr.test.mocks')]
export function spawn(command, args = [], options = {}) {
  s().spawnCalls.push({ command, args, options })
  return s().spawnImpl(command, args, options)
}
`,
    },
  ],
  [
    PATHS_URL,
    {
      mockUrl: `${MOCK_PREFIX}paths`,
      source: `export const REPO_ROOT = ${JSON.stringify(tempRoot)}\n`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_MODULES.values()].map(entry => [entry.mockUrl, entry.source]),
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mocked = MOCK_MODULES.get(resolved.url)
      if (mocked !== undefined) {
        return { shortCircuit: true, url: mocked.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { runWeeklyUpdateGhJson, staleWeeklyUpdatePr, warnWeeklyUpdateStalePr } =
  await import('../../../../.vowen/scripts/weekly-update/stale-pr.mts')

const VALID_SHA = 'a'.repeat(40)

function makeOwnedPr(overrides: Record<string, unknown> = {}) {
  return {
    author: { isBot: true },
    baseRefName: 'main',
    headRefName: 'weekly-update',
    headRefOid: VALID_SHA,
    isCrossRepository: false,
    labels: [{ name: 'dependencies' }, { name: 'automation' }],
    ...overrides,
  }
}

describe('weekly-update/stale-pr', () => {
  after(() => {
    hooks.deregister()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('runWeeklyUpdateGhJson invokes gh and parses JSON output', async () => {
    mockState.isWin32 = true
    mockState.spawnImpl = async () => ({
      stdout: '{"nameWithOwner":"org/repo"}',
    })

    const parsed = await runWeeklyUpdateGhJson(['repo', 'view'])
    assert.deepEqual(parsed, { nameWithOwner: 'org/repo' })
    assert.deepEqual(mockState.spawnCalls[0], {
      args: ['repo', 'view'],
      command: 'gh',
      options: { cwd: tempRoot, shell: true, stdioString: true },
    })

    mockState.spawnImpl = async () => ({ stdout: undefined })
    await assert.rejects(runWeeklyUpdateGhJson(['repo', 'view']), SyntaxError)
  })

  it('warnWeeklyUpdateStalePr writes formatted warning to stderr', t => {
    const writes: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      writes.push(String(chunk))
      return true
    })

    warnWeeklyUpdateStalePr('test message')
    assert.deepEqual(writes, ['[weekly-update] stale PR check: test message\n'])
  })

  it('staleWeeklyUpdatePr uses default ghJson and warn when options are omitted', async t => {
    const writes: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      writes.push(String(chunk))
      return true
    })
    mockState.spawnImpl = async () => ({ stdout: 'null' })

    const result = await staleWeeklyUpdatePr()
    assert.equal(result, false)
    assert.match(writes[0] ?? '', /Repository metadata was malformed/)
  })

  it('warns and returns false on malformed repository metadata', async () => {
    const badInputs: unknown[] = [
      null,
      'invalid',
      { defaultBranchRef: null, nameWithOwner: 'org/repo' },
      { defaultBranchRef: { name: 'main' }, nameWithOwner: 'bad-repo' },
      { defaultBranchRef: { name: '' }, nameWithOwner: 'org/repo' },
    ]

    for (const metadata of badInputs) {
      const warnings: string[] = []
      const stale = await staleWeeklyUpdatePr({
        ghJson: async () => metadata,
        warn: msg => warnings.push(msg),
      })
      assert.equal(stale, false)
      assert.match(warnings[0] ?? '', /Repository metadata was malformed/)
    }
  })

  it('handles malformed PR payload, no owned PRs, multiple owned PRs, and bad head SHA', async () => {
    const repo = {
      defaultBranchRef: { name: 'main' },
      nameWithOwner: 'org/repo',
    }

    const runWithPrs = async (prs: unknown) => {
      const warnings: string[] = []
      let call = 0
      const stale = await staleWeeklyUpdatePr({
        ghJson: async () => {
          call += 1
          return call === 1 ? repo : prs
        },
        warn: msg => warnings.push(msg),
      })
      return { stale, warnings }
    }

    const nonArray = await runWithPrs({ items: [] })
    assert.equal(nonArray.stale, false)
    assert.match(nonArray.warnings[0] ?? '', /Pull request data was malformed/)

    const noneOwned = await runWithPrs([
      null,
      makeOwnedPr({ headRefName: 'other' }),
      makeOwnedPr({ baseRefName: 'dev' }),
      makeOwnedPr({ isCrossRepository: true }),
      makeOwnedPr({ author: { login: 'human' } }),
      makeOwnedPr({ labels: [{ name: 'dependencies' }] }),
    ])
    assert.equal(noneOwned.stale, false)
    assert.deepEqual(noneOwned.warnings, [])

    const multiple = await runWithPrs([makeOwnedPr(), makeOwnedPr()])
    assert.equal(multiple.stale, false)
    assert.match(
      multiple.warnings[0] ?? '',
      /Multiple owned rolling pull requests matched/,
    )

    const badSha = await runWithPrs([makeOwnedPr({ headRefOid: 'not-a-sha' })])
    assert.equal(badSha.stale, false)
    assert.match(
      badSha.warnings[0] ?? '',
      /rolling pull request head SHA was malformed/,
    )
  })

  it('handles comparison responses, behind_by counts, and thrown errors', async () => {
    const repo = {
      defaultBranchRef: { name: 'main' },
      nameWithOwner: 'org/repo',
    }
    const prs = [makeOwnedPr()]

    const runWithComparison = async (comparison: unknown) => {
      const warnings: string[] = []
      let call = 0
      const stale = await staleWeeklyUpdatePr({
        ghJson: async () => {
          call += 1
          if (call === 1) {
            return repo
          }
          if (call === 2) {
            return prs
          }
          return comparison
        },
        warn: msg => warnings.push(msg),
      })
      return { stale, warnings }
    }

    assert.match(
      (await runWithComparison(null)).warnings[0] ?? '',
      /branch comparison was malformed/,
    )
    assert.match(
      (await runWithComparison({ behind_by: -1 })).warnings[0] ?? '',
      /branch comparison count was malformed/,
    )
    assert.match(
      (await runWithComparison({ behind_by: '2' })).warnings[0] ?? '',
      /branch comparison count was malformed/,
    )

    const upToDate = await runWithComparison({ behind_by: 0 })
    assert.equal(upToDate.stale, false)
    assert.deepEqual(upToDate.warnings, [])

    const behind = await runWithComparison({ behind_by: 3 })
    assert.equal(behind.stale, true)
    assert.deepEqual(behind.warnings, [])

    const warnings: string[] = []
    const errored = await staleWeeklyUpdatePr({
      ghJson: async () => {
        throw new Error('gh offline')
      },
      warn: msg => warnings.push(msg),
    })
    assert.equal(errored, false)
    assert.match(
      warnings[0] ?? '',
      /GitHub data was unavailable \(gh offline\)/,
    )
  })
})
