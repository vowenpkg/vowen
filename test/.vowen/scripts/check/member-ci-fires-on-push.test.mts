import assert from 'node:assert/strict'
import { spawnSync as realSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockSpawnResult {
  status: number | null
  stdout?: string | null | undefined
}

interface MockState {
  logs: string[]
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => MockSpawnResult
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.memberCiFiresOnPush')
const mockState: MockState = {
  logs: [],
  runMainCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '' }),
  warns: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/member-ci-fires-on-push.mts',
  ),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:member-ci-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:member-ci-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:member-ci-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:member-ci-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:member-ci-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberCiFiresOnPush')]
          export function spawnSync(command, args, options) {
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:member-ci-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberCiFiresOnPush')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push(String(message)),
              log: message => state.logs.push(String(message)),
              warn: message => state.warns.push(String(message)),
              error: message => state.warns.push(String(message)),
              fail: message => state.warns.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:member-ci-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:member-ci-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberCiFiresOnPush')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  deadCiRepos,
  ghAuthed,
  ghPushRunCount,
  main,
  parseVowenRepos,
  vowenReposPath,
} = await import('../../../../.vowen/scripts/check/member-ci-fires-on-push.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.logs = []
  mockState.warns = []
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '' })
})

function writeRoster(root: string, content: string): string {
  const roster = vowenReposPath(root)
  mkdirSync(path.dirname(roster), { recursive: true })
  writeFileSync(roster, content, 'utf8')
  return roster
}

describe('member-ci-fires-on-push', () => {
  it('vowenReposPath resolves canonical roster path under repoRoot', () => {
    assert.equal(
      vowenReposPath('/tmp/repo'),
      path.join(
        '/tmp/repo',
        '.claude',
        'skills',
        'vowen',
        '_shared',
        'vowen-repos.json',
      ),
    )
  })

  it('parseVowenRepos defaults missing owner, skips non-string names, and handles missing repos array', () => {
    assert.deepEqual(parseVowenRepos('{}'), [])
    assert.deepEqual(
      parseVowenRepos(
        JSON.stringify({
          repos: [
            { name: 'alpha' },
            { name: 'beta', owner: 'custom-org' },
            { name: 42, owner: 'ignored' },
          ],
        }),
      ),
      [
        { name: 'alpha', owner: 'example-org' },
        { name: 'beta', owner: 'custom-org' },
      ],
    )
  })

  it('deadCiRepos returns sorted names only for concrete zero pushRuns', () => {
    assert.deepEqual(
      deadCiRepos([
        { name: 'zeta', pushRuns: 0 },
        { name: 'unknown', pushRuns: undefined },
        { name: 'active', pushRuns: 5 },
        { name: 'alpha', pushRuns: 0 },
      ]),
      ['alpha', 'zeta'],
    )
  })

  it('ghAuthed and ghPushRunCount handle success, failure, and unparseable output', () => {
    mockState.spawnSyncImpl = () => ({ status: 0, stdout: '' })
    assert.equal(ghAuthed(), true)

    mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
    assert.equal(ghAuthed(), false)
    assert.equal(
      ghPushRunCount({ name: 'alpha', owner: 'example-org' }),
      undefined,
    )

    mockState.spawnSyncImpl = (_cmd, args) => {
      assert.equal(
        args[1],
        'repos/example-org/alpha/actions/workflows/ci-gates.yml/runs?event=push&per_page=1',
      )
      return { status: 0, stdout: '12\n' }
    }
    assert.equal(ghPushRunCount({ name: 'alpha', owner: 'example-org' }), 12)

    mockState.spawnSyncImpl = () => ({ status: 0, stdout: null })
    assert.equal(
      ghPushRunCount({ name: 'alpha', owner: 'example-org' }),
      undefined,
    )
  })

  it('main() skips cleanly on non-release, member checkout, missing roster, unauthed gh, or bad JSON, and audits repos', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    const globals = globalThis as Record<string, unknown>
    const prevEnv = process.env.VOWEN_CHECK_RELEASE
    const hasPrevOwns = 'OWNS_RELOCATED_TESTS' in globals
    const prevOwns = globals.OWNS_RELOCATED_TESTS
    const hasPrevRoot = 'REPO_ROOT' in globals
    const prevRoot = globals.REPO_ROOT

    t.after(() => {
      if (prevEnv === undefined) {
        delete process.env.VOWEN_CHECK_RELEASE
      } else {
        process.env.VOWEN_CHECK_RELEASE = prevEnv
      }
      if (hasPrevOwns) {
        globals.OWNS_RELOCATED_TESTS = prevOwns
      } else {
        delete globals.OWNS_RELOCATED_TESTS
      }
      if (hasPrevRoot) {
        globals.REPO_ROOT = prevRoot
      } else {
        delete globals.REPO_ROOT
      }
    })

    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-member-ci-'))
    t.after(() => rmSync(tmpRoot, { recursive: true, force: true }))
    globals.REPO_ROOT = tmpRoot

    // 1. Not release tier -> silent early return
    delete process.env.VOWEN_CHECK_RELEASE
    main()
    assert.deepEqual(mockState.logs, [])
    assert.deepEqual(mockState.warns, [])

    // 2. Release tier, member checkout -> skip log
    process.env.VOWEN_CHECK_RELEASE = '1'
    globals.OWNS_RELOCATED_TESTS = false
    main()
    assert.deepEqual(mockState.logs, [
      'member-ci-fires-on-push: skipped (member checkout — the audit is vowen-only).',
    ])

    // 3. Vowen checkout, missing vowen-repos.json -> skip log
    mockState.logs = []
    globals.OWNS_RELOCATED_TESTS = true
    main()
    assert.deepEqual(mockState.logs, [
      'member-ci-fires-on-push: skipped (no vowen-repos.json — fresh clone mid-bootstrap).',
    ])

    // 4. Roster exists, gh unauthenticated -> skip log
    mockState.logs = []
    writeRoster(tmpRoot, '{ invalid json')
    mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
    main()
    assert.deepEqual(mockState.logs, [
      'member-ci-fires-on-push: skipped (gh unauthenticated — cannot audit workflow runs).',
    ])

    // 5. gh authenticated, invalid roster JSON -> warn skip
    mockState.logs = []
    mockState.spawnSyncImpl = () => ({ status: 0, stdout: '0' })
    main()
    assert.equal(mockState.warns.length, 1)
    assert.match(mockState.warns[0] ?? '', /could not read vowen-repos\.json/)

    // 6. All members have push runs (or undefined) -> OK log
    mockState.warns = []
    writeRoster(
      tmpRoot,
      JSON.stringify({
        repos: [{ name: 'repo-ok' }, { name: 'repo-no-workflow' }],
      }),
    )
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args[0] === 'auth') {
        return { status: 0, stdout: '' }
      }
      if (args[1]?.includes('repo-ok')) {
        return { status: 0, stdout: '3\n' }
      }
      return { status: 1, stdout: '' }
    }
    mockState.runMainCalls[0]!.fn()
    assert.deepEqual(mockState.logs, [
      "member-ci-fires-on-push: OK — every audited member's ci-gates.yml workflow fires on push.",
    ])

    // 7. Dead CI detected -> warnings emitted
    mockState.logs = []
    writeRoster(
      tmpRoot,
      JSON.stringify({
        repos: [{ name: 'repo-dead-b' }, { name: 'repo-dead-a' }],
      }),
    )
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args[0] === 'auth') {
        return { status: 0, stdout: '' }
      }
      return { status: 0, stdout: '0\n' }
    }
    main()
    assert.match(
      mockState.warns[0] ?? '',
      /2 member\(s\) carry a ci-gates\.yml workflow that has NEVER fired on push/,
    )
    assert.equal(mockState.warns[1], '  repo-dead-a')
    assert.equal(mockState.warns[2], '  repo-dead-b')
    assert.match(mockState.warns[3] ?? '', /A dead CI lands commits unverified/)
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = realSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /member-ci-fires-on-push\.mts/)
  })
})
