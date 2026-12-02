import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number | null
  stdout: unknown
}

interface RosterFixture {
  repos: Array<{ name: string; publishes: string[] }>
}

const MOCK_KEY = Symbol.for('vowen.test.githubActionAliasesMocks')
const mockState = {
  fails: [] as string[],
  gitCalls: [] as Array<{ args: string[]; opts: unknown }>,
  gitHandler: ((_args, _opts) => ({
    status: 0,
    stdout: '',
  })) as (args: string[], opts: unknown) => GitSyncResult,
  logs: [] as string[],
  publishesToResult: true,
  repoName: 'my-action' as string | undefined,
  repoRoot: '/tmp/mock-action-repo',
  roster: { repos: [{ name: 'my-action', publishes: ['github-action'] }] } as
    | RosterFixture
    | undefined,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: ScriptMeta
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gha-aliases-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubActionAliasesMocks')]
          export function gitSync(args, opts) {
            state.gitCalls.push({ args, opts })
            return state.gitHandler(args, opts)
          }
        `,
      }
    }
    if (url === 'mock:gha-aliases-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubActionAliasesMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:gha-aliases-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:gha-aliases-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubActionAliasesMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:gha-aliases-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubActionAliasesMocks')]
          export function getScriptLogger() {
            return {
              fail: message => state.fails.push(message),
              log: message => state.logs.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:gha-aliases-roster') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubActionAliasesMocks')]
          export function loadRosterFromRepo() {
            return state.roster
          }
          export function resolveRepoName() {
            return state.repoName
          }
          export function publishesTo() {
            return state.publishesToResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/github-action-aliases-are-not-frozen.mts',
      )
    ) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:gha-aliases-git-exec' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gha-aliases-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gha-aliases-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gha-aliases-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gha-aliases-script-output' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
      ) {
        return { shortCircuit: true, url: 'mock:gha-aliases-roster' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  classifyActionTagKind,
  formatInvalidLineTagFinding,
  judgeImmutableLineTags,
  main,
  releaseTagsForLine,
} =
  await import('../../../../.vowen/scripts/check/github-action-aliases-are-not-frozen.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.fails.length = 0
  mockState.gitCalls.length = 0
  mockState.logs.length = 0
  mockState.publishesToResult = true
  mockState.repoName = 'my-action'
  mockState.roster = {
    repos: [{ name: 'my-action', publishes: ['github-action'] }],
  }
  mockState.gitHandler = () => ({ status: 0, stdout: '' })
}

describe('github-action-aliases-are-not-frozen', () => {
  it('registers entrypoint via runMain', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('classifies action tags into line, release, or ignored', () => {
    assert.equal(classifyActionTagKind('1.0.0'), 'ignored')
    assert.equal(classifyActionTagKind('latest'), 'ignored')
    assert.equal(classifyActionTagKind('v1.2.3.4'), 'ignored')
    assert.equal(classifyActionTagKind('v1.2.0-beta'), 'ignored')
    assert.equal(classifyActionTagKind('v'), 'ignored')
    assert.equal(classifyActionTagKind('v1'), 'line')
    assert.equal(classifyActionTagKind('v1.3'), 'line')
    assert.equal(classifyActionTagKind('v1.3.0'), 'release')
  })

  it('filters release tags belonging to a line', () => {
    assert.deepEqual(releaseTagsForLine('v1.0.0', ['v1.0.0']), [])
    assert.deepEqual(
      releaseTagsForLine('v1', ['v1.0.0', 'v1.2.0', 'v10.0.0', 'v1.2', 'foo']),
      ['v1.0.0', 'v1.2.0'],
    )
  })

  it('judges immutable line tags and formats findings', () => {
    const resolutions = [
      {
        line: 'v1',
        lineCommit: '',
        releases: [{ commit: 'aaa', release: 'v1.0.0' }],
      },
      {
        line: 'v2',
        lineCommit: 'bbb',
        releases: [],
      },
      {
        line: 'v3',
        lineCommit: 'ccc',
        releases: [
          { commit: 'ddd', release: 'v3.0.0' },
          { commit: 'ccc', release: 'v3.0.1' },
        ],
      },
      {
        line: 'v4',
        lineCommit: 'eee',
        releases: [
          { commit: 'fff', release: 'v4.0.0' },
          { commit: 'ggg', release: 'v4.1.0' },
        ],
      },
    ]

    const findings = judgeImmutableLineTags(resolutions)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.line, 'v4')

    const formatted = formatInvalidLineTagFinding(findings[0]!, 'org/action')
    assert.match(formatted, /org\/action@v4/)
    assert.match(formatted, /v4\.0\.0, v4\.1\.0/)
    assert.match(formatted, /eee/)
  })

  it('skips cleanly when roster, repo name, or github-action channel is missing', () => {
    resetMocks()
    mockState.roster = undefined
    main()
    assert.match(mockState.logs[0]!, /no sync roster resolved/)

    resetMocks()
    mockState.repoName = undefined
    main()
    assert.match(mockState.logs[0]!, /could not resolve this repo/)

    resetMocks()
    mockState.publishesToResult = false
    main()
    assert.match(mockState.logs[0]!, /does not publish to the github-action/)
  })

  it('handles tag list failures, non-string stdout, and repos with no line tags', () => {
    resetMocks()
    mockState.gitHandler = () => ({ status: 1, stdout: 'v1' })
    main()
    assert.match(mockState.logs[0]!, /no immutable line tags/)

    resetMocks()
    mockState.gitHandler = () => ({ status: 0, stdout: Buffer.from('v1') })
    main()
    assert.match(mockState.logs[0]!, /no immutable line tags/)

    resetMocks()
    mockState.gitHandler = () => ({
      status: 0,
      stdout: 'v1.0.0\nlatest\n',
    })
    main()
    assert.match(mockState.logs[0]!, /no immutable line tags/)
  })

  it('passes when every line tag matches a release commit, including empty rev-list fallback', () => {
    resetMocks()
    mockState.gitHandler = args => {
      if (args[0] === 'tag') {
        return { status: 0, stdout: 'v1\nv1.0.0\nv2\nv2.0.0\n' }
      }
      const tag = args[3]
      if (tag === 'v1' || tag === 'v1.0.0') {
        return { status: 0, stdout: 'commit-1\n' }
      }
      // Exercise commitForTag non-zero status and empty/non-string stdout fallbacks
      if (tag === 'v2') {
        return { status: 1, stdout: 'ignored' }
      }
      return { status: 0, stdout: '   ' }
    }
    mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.fails.length, 0)
    assert.match(
      mockState.logs[0]!,
      /every immutable line tag \(v1, v2\) points at a full release/,
    )
  })

  it('fails and sets process.exitCode = 1 when a line tag diverges from its releases', t => {
    const origExitCode = process.exitCode
    t.after(() => {
      process.exitCode = origExitCode
    })

    resetMocks()
    process.exitCode = undefined
    mockState.gitHandler = args => {
      if (args[0] === 'tag') {
        return { status: 0, stdout: 'v1\nv1.0.0\n' }
      }
      if (args[3] === 'v1') {
        return { status: 0, stdout: 'deadbeef\n' }
      }
      if (args[3] === 'v1.0.0') {
        return { status: 0, stdout: null }
      }
      return { status: 0, stdout: '' }
    }
    // Verify non-string stdout on rev-list falls back to '' (lineCommit exists, release commit '')
    main()
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /does not point at a full release/)
    assert.equal(process.exitCode, 1)
  })
})
