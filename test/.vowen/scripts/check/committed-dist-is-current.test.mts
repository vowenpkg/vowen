import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-dist-current-'))

const MOCK_KEY = Symbol.for('vowen.test.committedDistMocks')
const mockState = {
  args: [] as string[],
  fails: [] as string[],
  gitSync: (
    _args: readonly string[],
    _options?: { cwd?: string },
  ): { status: number | null; stdout: unknown } => ({
    status: 1,
    stdout: '',
  }),
  logs: [] as string[],
  repoName: 'action' as string | undefined,
  repoRoot: tmpRepo,
  roster: {
    repos: [{ name: 'action', publishes: ['github-action'] }],
  } as { repos: Array<{ name: string; publishes: string[] }> } | undefined,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
  spawnSync: (
    _cmd: string,
    _args: readonly string[],
    _options?: unknown,
  ): { status: number | null } => ({ status: 1 }),
  warns: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:dist-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.committedDistMocks')].repoRoot`,
      }
    }
    if (url === 'mock:dist-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:dist-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedDistMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:dist-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedDistMocks')]
          export function getScriptArgs() { return state.args }
          export function getScriptLogger() {
            return {
              fail: msg => state.fails.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:dist-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedDistMocks')]
          export function gitSync(args, options) {
            return state.gitSync(args, options)
          }
        `,
      }
    }
    if (url === 'mock:dist-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedDistMocks')]
          export function spawnSync(cmd, args, options) {
            return state.spawnSync(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:dist-roster') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedDistMocks')]
          export function loadRosterFromRepo() { return state.roster }
          export function resolveRepoName() { return state.repoName }
          export function publishesTo(roster, repoName, target) {
            const entry = roster?.repos?.find(r => r.name === repoName)
            return Boolean(entry?.publishes?.includes(target))
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/committed-dist-is-current.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:dist-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:dist-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:dist-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:dist-script-output' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:dist-git-exec' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:dist-child-process' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
      ) {
        return { shortCircuit: true, url: 'mock:dist-roster' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  formatCommittedDistStaleFinding,
  isAncestorFromExitStatus,
  judgeCommittedDistStaleness,
  lastCommitTouching,
  main,
  mergeBaseIsAncestorStatus,
} =
  await import('../../../../.vowen/scripts/check/committed-dist-is-current.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRepo, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.args = []
  mockState.fails = []
  mockState.logs = []
  mockState.warns = []
  mockState.repoName = 'action'
  mockState.roster = {
    repos: [{ name: 'action', publishes: ['github-action'] }],
  }
  mockState.gitSync = () => ({ status: 1, stdout: '' })
  mockState.spawnSync = () => ({ status: 1 })
}

describe('committed-dist-is-current', () => {
  it('judgeCommittedDistStaleness evaluates all staleness verdicts', () => {
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: 'bbb',
        isAncestorOrEqual: false,
        srcCommit: undefined,
      }),
      'not-applicable',
    )
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: undefined,
        isAncestorOrEqual: false,
        srcCommit: 'aaa',
      }),
      'not-applicable',
    )
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: 'aaa',
        isAncestorOrEqual: undefined,
        srcCommit: 'aaa',
      }),
      'no-staleness-proven',
    )
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: 'bbb',
        isAncestorOrEqual: undefined,
        srcCommit: 'aaa',
      }),
      'not-applicable',
    )
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: 'bbb',
        isAncestorOrEqual: true,
        srcCommit: 'aaa',
      }),
      'no-staleness-proven',
    )
    assert.equal(
      judgeCommittedDistStaleness({
        distCommit: 'bbb',
        isAncestorOrEqual: false,
        srcCommit: 'aaa',
      }),
      'stale',
    )
  })

  it('isAncestorFromExitStatus maps exit codes to tri-state', () => {
    assert.equal(isAncestorFromExitStatus(0), true)
    assert.equal(isAncestorFromExitStatus(1), false)
    assert.equal(isAncestorFromExitStatus(128), undefined)
    assert.equal(isAncestorFromExitStatus(undefined), undefined)
  })

  it('formatCommittedDistStaleFinding formats commit details and instructions', () => {
    const text = formatCommittedDistStaleFinding({
      distCommit: '1111222233334444',
      distDir: 'bundle',
      srcCommit: 'aaaa555566667777',
      srcDir: 'source',
    })
    assert.match(text, /source\/ changed at aaaa55556666/)
    assert.match(text, /after bundle\/ was last rebuilt at 111122223333/)
    assert.match(text, /aaaa55556666 is not an ancestor of 111122223333/)
    assert.match(text, /rebuild bundle\/ from source\//)
  })

  it('lastCommitTouching reads trimmed SHA or returns undefined', () => {
    resetMocks()
    mockState.gitSync = () => ({ status: 1, stdout: 'abc\n' })
    assert.equal(lastCommitTouching(tmpRepo, 'src'), undefined)

    mockState.gitSync = () => ({ status: 0, stdout: Buffer.from('abc') })
    assert.equal(lastCommitTouching(tmpRepo, 'src'), undefined)

    mockState.gitSync = () => ({ status: 0, stdout: '   \n' })
    assert.equal(lastCommitTouching(tmpRepo, 'src'), undefined)

    mockState.gitSync = () => ({ status: 0, stdout: 'deadbeef1234\n' })
    assert.equal(lastCommitTouching(tmpRepo, 'src'), 'deadbeef1234')
  })

  it('mergeBaseIsAncestorStatus returns numeric status or undefined', () => {
    resetMocks()
    mockState.spawnSync = () => ({ status: 0 })
    assert.equal(mergeBaseIsAncestorStatus(tmpRepo, 'a', 'b'), 0)

    mockState.spawnSync = () => ({ status: null })
    assert.equal(mergeBaseIsAncestorStatus(tmpRepo, 'a', 'b'), undefined)
  })

  it('main skips when roster, repo name, publish channel, or dir history is absent', () => {
    resetMocks()
    mockState.roster = undefined
    main()
    assert.match(mockState.logs.join('\n'), /no sync roster resolved/)

    resetMocks()
    mockState.repoName = undefined
    main()
    assert.match(
      mockState.logs.join('\n'),
      /could not resolve this repo’s roster name/,
    )

    resetMocks()
    mockState.roster = { repos: [{ name: 'action', publishes: ['js'] }] }
    main()
    assert.match(
      mockState.logs.join('\n'),
      /action does not publish to the github-action channel/,
    )

    resetMocks()
    mockState.args = ['--dist', 'out', '--src', 'lib']
    mockState.gitSync = () => ({ status: 0, stdout: '' })
    main()
    assert.match(mockState.logs.join('\n'), /no git history for lib\//)

    resetMocks()
    mockState.args = ['--dist', 'out', '--src', 'lib']
    mockState.gitSync = args =>
      args[4] === 'lib'
        ? { status: 0, stdout: 'src111\n' }
        : { status: 0, stdout: '' }
    main()
    assert.match(mockState.logs.join('\n'), /no git history for out\//)
  })

  it('main handles equal SHAs, merge-base error, clean ancestry, and stale dist', () => {
    const previousExitCode = process.exitCode
    try {
      resetMocks()
      mockState.gitSync = () => ({ status: 0, stdout: 'same1234567890ab\n' })
      main()
      assert.match(mockState.logs.join('\n'), /no staleness detected/)
      assert.equal(mockState.fails.length, 0)

      resetMocks()
      mockState.gitSync = args =>
        args[4] === 'src'
          ? { status: 0, stdout: 'src111222333444\n' }
          : { status: 0, stdout: 'dist111222333444\n' }
      mockState.spawnSync = () => ({ status: 128 })
      main()
      assert.match(
        mockState.logs.join('\n'),
        /`git merge-base --is-ancestor` could not answer/,
      )

      resetMocks()
      mockState.gitSync = args =>
        args[4] === 'src'
          ? { status: 0, stdout: 'src111222333444\n' }
          : { status: 0, stdout: 'dist111222333444\n' }
      mockState.spawnSync = () => ({ status: 0 })
      main()
      assert.match(mockState.logs.join('\n'), /no staleness detected/)

      resetMocks()
      process.exitCode = 0
      mockState.gitSync = args =>
        args[4] === 'src'
          ? { status: 0, stdout: 'src111222333444\n' }
          : { status: 0, stdout: 'dist111222333444\n' }
      mockState.spawnSync = () => ({ status: 1 })
      main()
      assert.equal(mockState.fails.length, 1)
      assert.match(mockState.fails[0]!, /src\/ changed at src111222333/)
      assert.equal(process.exitCode, 1)
    } finally {
      process.exitCode = previousExitCode
    }
  })

  it('wires isMainModule entrypoint guard to runMain', () => {
    resetMocks()
    mockState.roster = undefined
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /dist\/ bundle/)
    assert.match(call.meta.help, /--dist <dir>/)
    call.fn()
    assert.match(mockState.logs.join('\n'), /no sync roster resolved/)
  })
})
