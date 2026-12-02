import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ConventionalCommit } from '../../../../.vowen/scripts/changelog/commits.mts'

interface AiahMockCall {
  task: string
  input: string
  config: { bin: string; cwd: string; timeoutMs: number }
}

interface AiahReleaseMockState {
  localAssist: boolean
  localAssistThrows: boolean
  aiahBin: string | undefined
  runCalls: AiahMockCall[]
  runResult:
    | { outcome: 'ok'; value: unknown }
    | { outcome: 'skipped'; reason: string }
    | { outcome: 'failed'; reason: string }
}

const MOCK_KEY = Symbol.for('vowen.bump.aiah_release.test.mocks')

const state: AiahReleaseMockState = {
  localAssist: false,
  localAssistThrows: false,
  aiahBin: undefined,
  runCalls: [],
  runResult: { outcome: 'skipped', reason: 'not configured' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'bump/aiah-release.mts'),
).href
const AIAH_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/aiah.mts')).href
const MOCK_QUERY = '?aiah-release-mock=1'

const MOCK_AIAH_SOURCE = `
const s = () => globalThis[Symbol.for('vowen.bump.aiah_release.test.mocks')]
export function localAssistEnabled() {
  if (s().localAssistThrows) {
    throw new Error('config read boom')
  }
  return s().localAssist
}
export function resolveAiahBin() {
  return s().aiahBin
}
export async function runAiah(task, input, config) {
  s().runCalls.push({ task, input, config })
  return s().runResult
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === AIAH_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${AIAH_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_AIAH_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  addBumpReleaseNotes,
  adviseBumpRelease,
  parseBumpReleaseAdvice,
  resolveBumpReleaseAdvice,
} = await import('../../../../.vowen/scripts/bump/aiah-release.mts')

const sampleCommits: readonly ConventionalCommit[] = [
  {
    breaking: false,
    description: 'add feature',
    hash: 'aaa111',
    scope: 'cli',
    type: 'feat',
  },
  {
    breaking: true,
    description: 'drop legacy flag',
    hash: 'bbb222',
    scope: undefined,
    type: 'refactor',
  },
]

beforeEach(() => {
  state.localAssist = false
  state.localAssistThrows = false
  state.aiahBin = undefined
  state.runCalls = []
  state.runResult = { outcome: 'skipped', reason: 'not configured' }
})

describe('parseBumpReleaseAdvice', () => {
  it('rejects non-objects, invalid levels, invalid notes arrays, and malformed note strings', () => {
    for (const bad of [
      null,
      undefined,
      'patch',
      42,
      true,
      { level: 'major', notes: [] },
      { level: undefined, notes: [] },
      { level: 'patch', notes: 'not-array' },
      { level: 'minor', notes: Array.from({ length: 21 }, (_, i) => `n${i}`) },
      { level: 'patch', notes: [123] },
      { level: 'patch', notes: ['   '] },
      { level: 'patch', notes: ['a'.repeat(501)] },
      { level: 'minor', notes: ['line1\nline2'] },
      { level: 'minor', notes: ['line1\rline2'] },
    ]) {
      assert.equal(parseBumpReleaseAdvice(bad), undefined)
    }
  })

  it('accepts valid patch and minor advice and trims notes', () => {
    assert.deepEqual(
      parseBumpReleaseAdvice({
        level: 'patch',
        notes: ['  first note  ', 'b'.repeat(500)],
      }),
      {
        level: 'patch',
        notes: ['first note', 'b'.repeat(500)],
      },
    )
    assert.deepEqual(
      parseBumpReleaseAdvice({
        level: 'minor',
        notes: Array.from({ length: 20 }, (_, i) => `note ${i}`),
      }),
      {
        level: 'minor',
        notes: Array.from({ length: 20 }, (_, i) => `note ${i}`),
      },
    )
  })
})

describe('adviseBumpRelease', () => {
  it('returns undefined when local assist is disabled or binary is missing', async () => {
    state.localAssist = false
    state.aiahBin = '/tmp/fake-aiah'
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)
    assert.equal(state.runCalls.length, 0)

    state.localAssist = true
    state.aiahBin = undefined
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)
    assert.equal(state.runCalls.length, 0)
  })

  it('invokes runAiah with formatted commits and parses ok result', async () => {
    state.localAssist = true
    state.aiahBin = '/tmp/fake-aiah'
    state.runResult = {
      outcome: 'ok',
      value: { level: 'patch', notes: ['  highlight  '] },
    }

    const advice = await adviseBumpRelease(sampleCommits, '/tmp/repo', {
      firstRelease: true,
    })

    assert.deepEqual(advice, { level: 'patch', notes: ['highlight'] })
    assert.equal(state.runCalls.length, 1)
    assert.equal(state.runCalls[0]?.task, 'release-bump')
    assert.deepEqual(state.runCalls[0]?.config, {
      bin: '/tmp/fake-aiah',
      cwd: '/tmp/repo',
      timeoutMs: 15_000,
    })
    assert.deepEqual(JSON.parse(state.runCalls[0]!.input), {
      firstRelease: true,
      commits: ['feat(cli): add feature', 'refactor!: drop legacy flag'],
    })
  })

  it('defaults firstRelease to false and returns undefined for invalid, skipped, failed, or thrown outcomes', async () => {
    state.localAssist = true
    state.aiahBin = '/tmp/fake-aiah'

    state.runResult = { outcome: 'ok', value: { level: 'major', notes: [] } }
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)
    assert.equal(JSON.parse(state.runCalls[0]!.input).firstRelease, false)

    state.runResult = { outcome: 'skipped', reason: 'no backend' }
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)

    state.runResult = { outcome: 'failed', reason: 'timeout' }
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)

    state.localAssistThrows = true
    assert.equal(await adviseBumpRelease(sampleCommits, '/tmp/repo'), undefined)
  })
})

describe('addBumpReleaseNotes', () => {
  it('returns the section untouched when notes are undefined or empty', () => {
    const section = '## 1.2.0 - 2026-11-28\n\n### Added\n\n- thing'
    assert.equal(addBumpReleaseNotes(section, undefined), section)
    assert.equal(addBumpReleaseNotes(section, []), section)
  })

  it('appends a Release summary subsection when notes are provided', () => {
    const section = '## 1.2.0 - 2026-11-28\n\n### Added\n\n- thing'
    assert.equal(
      addBumpReleaseNotes(section, ['one', 'two']),
      `${section}\n\n### Release summary\n\n- one\n- two`,
    )
  })
})

describe('resolveBumpReleaseAdvice', () => {
  it('returns aiah advice when available and falls back to minor with no notes otherwise', async () => {
    state.localAssist = true
    state.aiahBin = '/tmp/fake-aiah'
    state.runResult = {
      outcome: 'ok',
      value: { level: 'patch', notes: ['bugfix summary'] },
    }
    assert.deepEqual(
      await resolveBumpReleaseAdvice(sampleCommits, '/tmp/repo'),
      { level: 'patch', notes: ['bugfix summary'] },
    )

    state.localAssist = false
    const fallback = await resolveBumpReleaseAdvice(sampleCommits, '/tmp/repo')
    assert.equal(Object.getPrototypeOf(fallback), null)
    assert.equal(fallback.level, 'minor')
    assert.deepEqual(fallback.notes, [])
  })
})
