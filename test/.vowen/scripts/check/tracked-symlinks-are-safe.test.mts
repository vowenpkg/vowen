import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  UntrackAction,
  UntrackExecFailure,
} from '../../../../.vowen/scripts/checks/untrack-offenders.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncMockResult {
  status: number | null
  stdout?: string | Buffer | undefined
}

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  errors: string[]
  executeUntrackImpl: (
    actions: readonly UntrackAction[],
    cwd: string,
  ) => UntrackExecFailure[]
  fails: string[]
  gitSyncCalls: Array<{ args: readonly string[]; options: unknown }>
  gitSyncHandler: (
    args: readonly string[],
    options: unknown,
  ) => GitSyncMockResult
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.trackedSymlinksAreSafe.state')
const state: MockState = {
  debugCalls: [],
  errors: [],
  executeUntrackImpl: () => [],
  fails: [],
  gitSyncCalls: [],
  gitSyncHandler: () => ({ status: 0, stdout: '' }),
  repoRoot: '/tmp/mock-tss-repo',
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/tracked-symlinks-are-safe.mts'),
).href
const UNTRACK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'checks/untrack-offenders.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tss-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:tss-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tss-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:tss-git-exec' }
      }
      if (specifier === '../checks/untrack-offenders.mts') {
        return { shortCircuit: true, url: 'mock:tss-untrack' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tss-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tss-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tss-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export function getScriptLogger() {
            return {
              warn: msg => s.warns.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:tss-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:tss-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tss-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export function gitSync(args, options) {
            s.gitSyncCalls.push({ args, options })
            return s.gitSyncHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:tss-untrack') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { formatUntrackAction, planUntrackActions } from ${JSON.stringify(UNTRACK_URL)}
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export function executeUntrackActions(actions, cwd) {
            return s.executeUntrackImpl(actions, cwd)
          }
        `,
      }
    }
    if (url === 'mock:tss-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:tss-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trackedSymlinksAreSafe.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { detectOffenders, main, planFix, readLinkTarget, trackedSymlinks } =
  await import('../../../../.vowen/scripts/check/tracked-symlinks-are-safe.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  state.debugCalls = []
  state.errors = []
  state.executeUntrackImpl = () => []
  state.fails = []
  state.gitSyncCalls = []
  state.gitSyncHandler = () => ({ status: 0, stdout: '' })
  state.setRepoRoot?.('/tmp/mock-tss-repo')
  state.warns = []
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
})

describe('tracked-symlinks-are-safe', () => {
  it('registers entrypoint with runMain and metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(state.runMainCalls[0]?.meta.describe ?? '', /tracked symlinks/)
  })

  it('trackedSymlinks parses mode 120000 lines and skips non-symlinks, malformed lines, and failed git calls', () => {
    state.gitSyncHandler = () => ({ status: 1, stdout: '120000 abc 0\tlink' })
    assert.deepEqual(trackedSymlinks('/repo'), [])

    state.gitSyncHandler = () => ({ status: 0, stdout: undefined })
    assert.deepEqual(trackedSymlinks('/repo'), [])

    state.gitSyncHandler = () => ({
      status: 0,
      stdout: [
        '100644 deadbeef 0\tREADME.md',
        '120000 malformed-without-tab 0',
        '120000 11111111 0\tpackages/app/link',
        '120000 22222222 0\tnode_modules',
        '',
      ].join('\r\n'),
    })
    assert.deepEqual(trackedSymlinks('/repo'), [
      { p: 'packages/app/link', oid: '11111111' },
      { p: 'node_modules', oid: '22222222' },
    ])
    assert.deepEqual(state.gitSyncCalls[0]?.args, ['ls-files', '--stage'])
    assert.deepEqual(state.gitSyncCalls[0]?.options, { cwd: '/repo' })
  })

  it('readLinkTarget returns trimmed target on status 0 and empty string otherwise', () => {
    state.gitSyncHandler = () => ({ status: 0, stdout: '  ../target/file \n' })
    assert.equal(readLinkTarget('/repo', 'abc123'), '../target/file')
    assert.deepEqual(state.gitSyncCalls[0]?.args, ['cat-file', '-p', 'abc123'])

    state.gitSyncHandler = () => ({ status: 0, stdout: undefined })
    assert.equal(readLinkTarget('/repo', 'abc123'), '')

    state.gitSyncHandler = () => ({ status: 1, stdout: '../ignored' })
    assert.equal(readLinkTarget('/repo', 'abc123'), '')
  })

  it('planFix plans git rm --cached actions', () => {
    assert.deepEqual(planFix([]), [])
    assert.deepEqual(planFix(['node_modules', 'a/link']), [
      { cmd: 'git', args: ['rm', '--cached', '--', 'node_modules'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'a/link'] },
    ])
  })

  it('detectOffenders returns only unsafe symlinks and ignores safe relative symlinks', () => {
    state.gitSyncHandler = args => {
      if (args[0] === 'ls-files') {
        return {
          status: 0,
          stdout: [
            '120000 oid-safe 0\tdocs/latest',
            '120000 oid-loop 0\tpackages/a/self',
            '120000 oid-nm 0\tnode_modules',
          ].join('\n'),
        }
      }
      const oid = args[2]
      if (oid === 'oid-safe') {
        return { status: 0, stdout: '../shared/v2' }
      }
      if (oid === 'oid-loop') {
        return { status: 0, stdout: '/tmp/mock-tss-repo/packages/a/self' }
      }
      return { status: 0, stdout: '../other' }
    }

    const bad = detectOffenders('/tmp/mock-tss-repo')
    assert.equal(bad.length, 2)
    assert.equal(bad[0]?.linkPath, 'packages/a/self')
    assert.equal(bad[1]?.linkPath, 'node_modules')
  })

  it('main logs debug message cleanly when no offenders exist', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'tracked-symlinks-are-safe.mts']

    // cat-file returns safe relative target outside its subtree
    state.gitSyncHandler = args =>
      args[0] === 'ls-files'
        ? { status: 0, stdout: '120000 oid-safe 0\tdocs/latest\n' }
        : { status: 0, stdout: '../shared/v2' }

    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.fails.length, 0)
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.ns, 'vowen:check')
  })

  it('main logs offenders and sets exitCode = 1 without --fix', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'tracked-symlinks-are-safe.mts']

    state.gitSyncHandler = args =>
      args[0] === 'ls-files'
        ? { status: 0, stdout: '120000 oid-nm 0\tnode_modules\n' }
        : { status: 0, stdout: '/tmp/mock-tss-repo/node_modules' }

    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.doesNotMatch(state.fails[0] ?? '', /after --fix/)
    assert.match(state.fails[1] ?? '', /node_modules →/)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0] ?? '', /--fix/)
  })

  it('main with --fix untracks offenders, warns on executor failure, and passes when re-check is clean', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'tracked-symlinks-are-safe.mts', '--fix']

    let lsFilesCalls = 0
    state.gitSyncHandler = args => {
      if (args[0] === 'ls-files') {
        lsFilesCalls += 1
        return lsFilesCalls === 1
          ? { status: 0, stdout: '120000 oid-nm 0\tnode_modules\n' }
          : { status: 0, stdout: '' }
      }
      return { status: 0, stdout: '.' }
    }

    const executed: UntrackAction[][] = []
    state.executeUntrackImpl = actions => {
      executed.push([...actions])
      return [
        {
          action: actions[0]!,
          detail: 'mock warning',
        },
      ]
    }

    main()
    assert.equal(executed.length, 1)
    assert.deepEqual(executed[0], [
      { cmd: 'git', args: ['rm', '--cached', '--', 'node_modules'] },
    ])
    assert.equal(state.warns.length, 1)
    assert.match(
      state.warns[0] ?? '',
      /fix step failed: git rm --cached -- node_modules — mock warning/,
    )
    assert.equal(process.exitCode, undefined)
    assert.equal(state.fails.length, 0)
    assert.equal(state.debugCalls.length, 1)
  })

  it('main with --fix sets exitCode = 1 and mentions after --fix when re-check still finds offenders', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'tracked-symlinks-are-safe.mts', '--fix']

    state.gitSyncHandler = args =>
      args[0] === 'ls-files'
        ? { status: 0, stdout: '120000 oid-nm 0\tnode_modules\n' }
        : { status: 0, stdout: '/tmp/mock-tss-repo/node_modules' }

    state.executeUntrackImpl = () => []

    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.warns.length, 0)
    assert.match(state.fails[0] ?? '', /after --fix:/)
    assert.equal(state.errors.length, 1)
  })
})
