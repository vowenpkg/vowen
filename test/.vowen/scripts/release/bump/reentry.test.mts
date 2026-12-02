import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as ReentryModule from '../../../../../.vowen/scripts/release/bump/reentry.mts'
import type {
  CommitBumpConfig,
  CommitBumpOutcome,
  ManifestWriteConfig,
  ManifestWriteOutcome,
} from '../../../../../.vowen/scripts/release/bump/manifest-write.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

interface ReentryMockState {
  commitCalls: CommitBumpConfig[]
  commitOutcome: CommitBumpOutcome
  fails: string[]
  logs: string[]
  successes: string[]
  writeCalls: ManifestWriteConfig[]
  writeOutcome: ManifestWriteOutcome
}

const MOCK_KEY = Symbol.for('vowen.test.releaseBumpReentryMocks')
const mockState: ReentryMockState = {
  commitCalls: [],
  commitOutcome: { ok: true },
  fails: [],
  logs: [],
  successes: [],
  writeCalls: [],
  writeOutcome: { kind: 'written', manifests: ['package.json'] },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const REENTRY_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/reentry.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const MANIFEST_WRITE_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/manifest-write.mts',
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REENTRY_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:reentry-script-output' }
      }
      if (resolved.url === MANIFEST_WRITE_URL) {
        return { shortCircuit: true, url: 'mock:reentry-manifest-write' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:reentry-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpReentryMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
              success: msg => state.successes.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:reentry-manifest-write') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpReentryMocks')]
          export async function writeBumpedManifests(config) {
            state.writeCalls.push(config)
            return state.writeOutcome
          }
          export async function commitBumpedFiles(config) {
            state.commitCalls.push(config)
            return state.commitOutcome
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { resolveBumpReentry } = (await import(
  REENTRY_URL
)) as typeof ReentryModule

function resetMocks(): void {
  mockState.commitCalls = []
  mockState.commitOutcome = { ok: true }
  mockState.fails = []
  mockState.logs = []
  mockState.successes = []
  mockState.writeCalls = []
  mockState.writeOutcome = { kind: 'written', manifests: ['package.json'] }
}

function makeLayout(): NpmWorkspaceLayout {
  return {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath: '/tmp/repo',
    subject: undefined,
    versionSource: {
      name: '@scope/pkg',
      relManifestPath: 'package.json',
      version: '1.2.0',
    },
  }
}

const CHANGELOG_WITH_1_2_0 = [
  '# Changelog',
  '',
  '## [1.2.0](https://example.com/releases/tag/v1.2.0) - 2026-11-28',
  '',
  '- added feature',
  '',
].join('\n')

describe('resolveBumpReentry', () => {
  it('returns fresh when changelog does not have a section for nextVersion', async () => {
    resetMocks()
    const outcome = await resolveBumpReentry({
      changelog: '# Changelog\n\n## [1.1.0] - 2026-11-01\n',
      layout: makeLayout(),
      manifestVersion: '1.1.0',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'fresh')
    assert.deepEqual(mockState.logs, [])
    assert.deepEqual(mockState.writeCalls, [])
  })

  it('returns absorbed when recomposeExistingSection is set', async () => {
    resetMocks()
    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-nightly.1',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      recomposeExistingSection: true,
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'absorbed')
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /recomposing it/)
    assert.deepEqual(mockState.writeCalls, [])
  })

  it('returns done as a no-op when manifestVersion already equals nextVersion', async () => {
    resetMocks()
    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'done')
    assert.equal(mockState.successes.length, 1)
    assert.match(mockState.successes[0]!, /Bump already applied/)
    assert.deepEqual(mockState.writeCalls, [])
  })

  it('returns done without writing in preview mode when finalizing a manifest hint', async () => {
    resetMocks()
    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-rc.1',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
      writeMode: 'preview',
    })

    assert.equal(outcome, 'done')
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /finalizing the manifest hint/)
    assert.deepEqual(mockState.writeCalls, [])
  })

  it('returns failed when writeBumpedManifests reports lockstep-failed', async () => {
    resetMocks()
    mockState.writeOutcome = { kind: 'lockstep-failed' }

    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-rc.1',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
      writeMode: 'commit',
    })

    assert.equal(outcome, 'failed')
    assert.equal(mockState.writeCalls.length, 1)
    assert.deepEqual(mockState.commitCalls, [])
  })

  it('finalizes manifest hint in write-only mode without committing', async () => {
    resetMocks()
    mockState.writeOutcome = {
      kind: 'written',
      manifests: ['packages/a/package.json', 'package.json'],
    }

    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-nightly.2',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
      writeMode: 'write-only',
    })

    assert.equal(outcome, 'done')
    assert.deepEqual(mockState.commitCalls, [])
    assert.equal(mockState.successes.length, 1)
    assert.match(
      mockState.successes[0]!,
      /Finalized packages\/a\/package\.json \+ package\.json at 1\.2\.0 \(--write-only: no commit\)/,
    )
  })

  it('logs commit failure messages and returns failed when hint commit fails', async () => {
    resetMocks()
    mockState.commitOutcome = {
      messages: ['git commit failed:', 'pre-commit failed'],
      ok: false,
    }

    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-alpha.0',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
      writeMode: 'commit',
    })

    assert.equal(outcome, 'failed')
    assert.deepEqual(mockState.fails, [
      'git commit failed:',
      'pre-commit failed',
    ])
    assert.deepEqual(mockState.successes, [])
  })

  it('finalizes and commits manifest hint in commit mode', async () => {
    resetMocks()

    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.2.0-beta.1',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'done')
    assert.deepEqual(mockState.commitCalls, [
      {
        files: ['package.json'],
        nextVersion: '1.2.0',
        rootPath: '/tmp/repo',
      },
    ])
    assert.equal(mockState.successes.length, 1)
    assert.match(
      mockState.successes[0]!,
      /Finalized package\.json at 1\.2\.0\./,
    )
  })

  it('absorbs hand-authored changelog section ahead of manifest bump', async () => {
    resetMocks()

    const outcome = await resolveBumpReentry({
      changelog: CHANGELOG_WITH_1_2_0,
      layout: makeLayout(),
      manifestVersion: '1.1.0',
      nextVersion: '1.2.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'absorbed')
    assert.equal(mockState.logs.length, 1)
    assert.match(
      mockState.logs[0]!,
      /absorbing it into the composed release section/,
    )
    assert.deepEqual(mockState.writeCalls, [])
  })
})
