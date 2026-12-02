import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  UntrackAction,
  UntrackExecFailure,
} from '../../../../.vowen/scripts/checks/untrack-offenders.mts'

interface GitlinksMockState {
  executeUntrackActions: (
    actions: readonly UntrackAction[],
    cwd: string,
  ) => UntrackExecFailure[]
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawn: (
    cmd: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ stdout?: string | undefined } | undefined>
  warnMessages: string[]
}

const MOCK_KEY = Symbol.for(
  'vowen.upstream-gitlinks-are-absent-at-commit.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/upstream-gitlinks-are-absent-at-commit.mts'),
).href
const UNTRACK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'checks/untrack-offenders.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-upstream-gitlinks-init-'),
)
const mockState: GitlinksMockState = {
  executeUntrackActions: () => [],
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  spawn: async () => ({ stdout: '' }),
  warnMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gitlinks-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-gitlinks-are-absent-at-commit.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:gitlinks-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-gitlinks-are-absent-at-commit.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.warnMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:gitlinks-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-gitlinks-are-absent-at-commit.test.mocks')]
          export function spawn(cmd, args, options) {
            return state.spawn(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:gitlinks-untrack') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { formatUntrackAction, planUntrackActions } from ${JSON.stringify(UNTRACK_URL)}
          const state = globalThis[Symbol.for('vowen.upstream-gitlinks-are-absent-at-commit.test.mocks')]
          export function executeUntrackActions(actions, cwd) {
            return state.executeUntrackActions(actions, cwd)
          }
        `,
      }
    }
    if (url === 'mock:gitlinks-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gitlinks-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-gitlinks-are-absent-at-commit.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-script-output' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-child-process' }
      }
      if (specifier === '../checks/untrack-offenders.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-untrack' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gitlinks-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findTrackedUpstreamGitlinks, main, planFix } =
  await import('../../../../.vowen/scripts/check/upstream-gitlinks-are-absent-at-commit.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.executeUntrackActions = () => []
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.repoRoot = initialRepo
  mockState.spawn = async () => ({ stdout: '' })
  mockState.warnMessages.length = 0
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('upstream-gitlinks-are-absent-at-commit', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--fix/)
  })

  it('findTrackedUpstreamGitlinks extracts sorted upstream/ 160000 entries only', () => {
    const stageOutput = [
      '100644 deadbeef 0\tupstream/README.md',
      '160000 malformed-without-tab',
      '160000 aaaa0000 0\tpackages/foo/upstream/bar',
      '160000 bbbb0000 0\tupstream\\zeta',
      '160000 cccc0000 0\tupstream/alpha',
      '160000 dddd0000 0\tupstream',
      '160000 eeee0000 0\tvendor/other',
    ].join('\r\n')
    assert.deepEqual(findTrackedUpstreamGitlinks(stageOutput), [
      'upstream',
      'upstream/alpha',
      'upstream/zeta',
    ])
  })

  it('planFix builds force-remove actions for each offender', () => {
    assert.deepEqual(planFix(['upstream/a', 'upstream/b']), [
      {
        cmd: 'git',
        args: ['update-index', '--force-remove', '--', 'upstream/a'],
      },
      {
        cmd: 'git',
        args: ['update-index', '--force-remove', '--', 'upstream/b'],
      },
    ])
    assert.deepEqual(planFix([]), [])
  })

  it('main passes cleanly when no upstream gitlinks exist and respects --quiet', async () => {
    process.argv = ['node', 'script.mts']
    mockState.spawn = async () => ({ stdout: '100644 abc 0\tsrc/index.ts\n' })
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(mockState.logMessages[0]!, /no gitlink tracked/)

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    mockState.spawn = async () => undefined
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logMessages.length, 0)
  })

  it('main exits 0 vacuously when git is unavailable', async () => {
    process.argv = ['node', 'script.mts']
    mockState.spawn = async () => {
      throw new Error('git not found')
    }
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logMessages.length, 0)
    assert.equal(mockState.failMessages.length, 0)
  })

  it('main exits 1 when tracked upstream gitlinks are found without --fix', async () => {
    process.argv = ['node', 'script.mts']
    mockState.spawn = async () => ({
      stdout: '160000 1111 0\tupstream/demo\n',
    })
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.failMessages[0] ?? '',
      /1 gitlink\(s\) tracked under upstream\/:/,
    )
    assert.ok(mockState.failMessages.some(m => m.includes('upstream/demo')))
  })

  it('main --fix drops gitlinks and exits 0 when re-check is clean or unavailable', async () => {
    process.argv = ['node', 'script.mts', '--fix']
    let calls = 0
    mockState.spawn = async () => {
      calls += 1
      if (calls === 1) {
        return { stdout: '160000 1111 0\tupstream/demo\n' }
      }
      return { stdout: '' }
    }
    let executed: readonly UntrackAction[] = []
    mockState.executeUntrackActions = actions => {
      executed = actions
      return []
    }
    await main()
    assert.equal(executed.length, 1)
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.warnMessages.length, 0)

    // Re-check returning undefined (git unavailable on re-check) falls back to []
    calls = 0
    mockState.spawn = async () => {
      calls += 1
      if (calls === 1) {
        return { stdout: '160000 1111 0\tupstream/demo\n' }
      }
      throw new Error('git vanished')
    }
    await main()
    assert.equal(process.exitCode, 0)
  })

  it('main --fix logs step failures and exits 1 when offenders remain after --fix', async () => {
    process.argv = ['node', 'script.mts', '--fix']
    mockState.spawn = async () => ({
      stdout: '160000 1111 0\tupstream/stuck\n',
    })
    mockState.executeUntrackActions = actions => [
      { action: actions[0]!, detail: 'index locked' },
    ]
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.warnMessages.length, 1)
    assert.match(mockState.warnMessages[0]!, /fix step failed:.*index locked/)
    assert.match(
      mockState.failMessages[0] ?? '',
      /1 gitlink\(s\) tracked under upstream\/ after --fix:/,
    )
  })
})
