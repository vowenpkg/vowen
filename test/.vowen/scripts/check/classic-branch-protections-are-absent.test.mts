import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

interface MockSpawnResult {
  status: number | null
  stdout?: string | undefined
  stderr?: string | undefined
}

interface MockState {
  fails: string[]
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnResult
  warns: string[]
}

const STATE_SYMBOL = Symbol.for(
  'vowen.test.classicBranchProtectionsAreAbsent.state',
)
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-classic-protections-'),
)
const rosterPath = path.join(
  tempRepoRoot,
  '.claude',
  'skills',
  'vowen',
  '_shared',
  'vowen-repos.json',
)

function writeRoster(content: string): void {
  mkdirSync(path.dirname(rosterPath), { recursive: true })
  writeFileSync(rosterPath, content, 'utf8')
}

function removeRoster(): void {
  rmSync(rosterPath, { force: true })
}

const state: MockState = {
  fails: [],
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
  warns: [],
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classicBranchProtectionsAreAbsent.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
export function spawn() {
  throw new Error('Unexpected async spawn in test')
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classicBranchProtectionsAreAbsent.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classicBranchProtectionsAreAbsent.state')
export function getScriptLogger() {
  return {
    log(m) { globalThis[sym].logs.push(String(m)) },
    warn(m) { globalThis[sym].warns.push(String(m)) },
    error(m) { globalThis[sym].fails.push(String(m)) },
    fail(m) { globalThis[sym].fails.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classicBranchProtectionsAreAbsent.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      parent.endsWith('/.vowen/scripts/process/child-process.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    if (
      parent.endsWith(
        '/.vowen/scripts/check/classic-branch-protections-are-absent.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
    }
    if (
      (parent.endsWith('/.vowen/scripts/checks/local-settings.mts') ||
        parent.endsWith('/.vowen/scripts/lint-github-settings/detect.mts')) &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: pathsMockUrl }
    }
    if (
      parent.endsWith('/.vowen/scripts/checks/local-settings.mts') &&
      specifier === '../process/script-output.mts'
    ) {
      return { shortCircuit: true, url: scriptOutputMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/classic-branch-protections-are-absent.mts')

const { classicProtectionFindings, main, parseClassicProtections } = mod

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function setupMainEnv(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const hasCI = Object.hasOwn(process.env, 'CI')
  const prevCI = process.env['CI']
  delete process.env['CI']
  process.argv = ['node', 'classic-branch-protections-are-absent.mts', ...argv]
  process.exitCode = undefined
  state.fails = []
  state.logs = []
  state.warns = []
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    if (hasCI) {
      process.env['CI'] = prevCI
    } else {
      delete process.env['CI']
    }
  })
}

interface SpawnHandlerOptions {
  authStatus?: number
  listByRepo?: Record<string, MockSpawnResult>
  mutationResult?: MockSpawnResult
}

function handleGraphqlCall(
  args: readonly string[],
  options: SpawnHandlerOptions,
): MockSpawnResult {
  const queryArg = args.find(arg => arg.startsWith('query=')) ?? ''
  if (queryArg.includes('mutation DeleteClassicProtection')) {
    return (
      options.mutationResult ?? {
        status: 0,
        stdout: JSON.stringify({
          data: { deleteBranchProtectionRule: { clientMutationId: null } },
        }),
        stderr: '',
      }
    )
  }
  const nameArg = args.find(arg => arg.startsWith('name='))
  const repoName = nameArg ? nameArg.slice('name='.length) : ''
  return (
    options.listByRepo?.[repoName] ?? {
      status: 0,
      stdout: '[]',
      stderr: '',
    }
  )
}

function makeSpawnHandler(options: SpawnHandlerOptions = {}) {
  return (command: string, args: readonly string[]): MockSpawnResult => {
    if (command === 'git') {
      return {
        status: 0,
        stdout: 'git@github.com:example-org/vowen.git\n',
        stderr: '',
      }
    }
    assert.equal(command, 'gh')
    if (args[0] === 'auth' && args[1] === 'status') {
      return { status: options.authStatus ?? 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'api' && args[1] === 'user') {
      return {
        status: 0,
        stdout: JSON.stringify({ type: 'User', login: 'alice' }),
        stderr: '',
      }
    }
    if (args[0] === 'api' && args[1] === '--include') {
      return {
        status: 0,
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({
          permissions: { admin: true, push: true, pull: true },
        })}`,
        stderr: '',
      }
    }
    if (args[0] === 'api' && args[1] === 'graphql') {
      return handleGraphqlCall(args, options)
    }
    throw new Error(`Unexpected spawnSync call: ${command} ${args.join(' ')}`)
  }
}

test('parseClassicProtections validates GraphQL nodes payload', () => {
  assert.equal(parseClassicProtections('{bad json'), undefined)
  assert.equal(parseClassicProtections('{}'), undefined)
  assert.equal(parseClassicProtections(JSON.stringify([null])), undefined)
  assert.equal(
    parseClassicProtections(JSON.stringify([{ id: 123 }])),
    undefined,
  )
  assert.equal(parseClassicProtections(JSON.stringify([{ id: '' }])), undefined)
  assert.deepEqual(
    parseClassicProtections(
      JSON.stringify([
        { id: 'BPR_1', pattern: 'main' },
        { id: 'BPR_2', pattern: 99 },
      ]),
    ),
    [
      { id: 'BPR_1', pattern: 'main' },
      { id: 'BPR_2', pattern: '' },
    ],
  )
})

test('classicProtectionFindings handles undefined and sorts findings by pattern', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.deepEqual(classicProtectionFindings(repo, undefined), [])
  assert.deepEqual(
    classicProtectionFindings(repo, [
      { id: 'BPR_2', pattern: 'release/*' },
      { id: 'BPR_1', pattern: 'main' },
    ]),
    [
      {
        __proto__: null,
        repo: 'vowen-js',
        owner: 'example-org',
        id: 'BPR_1',
        pattern: 'main',
      },
      {
        __proto__: null,
        repo: 'vowen-js',
        owner: 'example-org',
        id: 'BPR_2',
        pattern: 'release/*',
      },
    ],
  )
})

test('main skips cleanly when roster is missing, gh is unauthed, or roster JSON is invalid', t => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Missing roster via captured runMain entrypoint
  setupMainEnv(t)
  removeRoster()
  state.spawnSync = makeSpawnHandler()
  const missingRes = state.runMainCalls[0]!.fn()
  assert.deepEqual(missingRes, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })

  // Unauthenticated gh
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )
  state.spawnSync = makeSpawnHandler({ authStatus: 1 })
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })

  // Invalid roster JSON
  setupMainEnv(t)
  writeRoster('{invalid')
  state.spawnSync = makeSpawnHandler()
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.equal(state.warns.length, 1)
  assert.match(state.warns[0]!, /could not read vowen-repos\.json/)
})

test('main fails on unmatched --repo selector and respects --quiet on clean sweep', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org' }],
    }),
  )

  // Unmatched selector
  setupMainEnv(t, ['--repo', 'missing-repo'])
  state.spawnSync = makeSpawnHandler()
  const unmatchedRes = main()
  assert.equal(unmatchedRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /--repo matched no roster entry: missing-repo/)

  // Clean sweep without --quiet
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler()
  const cleanRes = main()
  assert.deepEqual(cleanRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(
    state.logs.some(line =>
      line.includes(
        'OK — no vowen repo carries a classic branch protection rule.',
      ),
    ),
  )

  // Clean sweep with --quiet
  setupMainEnv(t, ['--quiet'])
  state.spawnSync = makeSpawnHandler()
  const quietRes = main()
  assert.deepEqual(quietRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.deepEqual(state.logs, [])
})

test('main reports findings without --fix and deletes and re-sweeps with --fix', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org' }],
    }),
  )

  // Findings without --fix
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    listByRepo: {
      'vowen-js': {
        status: 0,
        stdout: JSON.stringify([{ id: 'BPR_1', pattern: 'main' }]),
        stderr: '',
      },
    },
  })
  const driftRes = main()
  assert.equal(driftRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /Where: example-org\/vowen-js 'main'/)

  // Findings with --fix where mutation succeeds and re-sweep is clean
  setupMainEnv(t, ['--fix'])
  let sweepCount = 0
  state.spawnSync = (command, args) => {
    if (
      command === 'gh' &&
      args[0] === 'api' &&
      args[1] === 'graphql' &&
      args.some(a => a.includes('ListClassicProtections'))
    ) {
      sweepCount += 1
      return {
        status: 0,
        stdout:
          sweepCount === 1
            ? JSON.stringify([{ id: 'BPR_1', pattern: 'main' }])
            : '[]',
        stderr: '',
      }
    }
    return makeSpawnHandler()(command, args)
  }
  const fixedRes = main()
  assert.deepEqual(fixedRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(state.logs.some(l => l.includes('deleting 1 classic rule(s)')))
  assert.ok(state.logs.some(l => l.includes("classic rule 'main' deleted")))

  // Findings with --fix where mutation fails and re-sweep still reports finding
  setupMainEnv(t, ['--fix'])
  state.spawnSync = makeSpawnHandler({
    listByRepo: {
      'vowen-js': {
        status: 0,
        stdout: JSON.stringify([{ id: 'BPR_1', pattern: 'main' }]),
        stderr: '',
      },
    },
    mutationResult: { status: 1, stdout: '', stderr: 'mutation failed' },
  })
  const unfixedRes = main()
  assert.equal(unfixedRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.warns.some(w =>
      w.includes("NOT fixed — delete of classic rule 'main' failed"),
    ),
  )
  assert.equal(state.fails.length, 1)
})

test('main handles unavailable gh graphql response and throws on invalid stdout or HTTP 500', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org' }],
    }),
  )

  // HTTP 404 from graphql read -> unavailable -> skipped
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    listByRepo: {
      'vowen-js': {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
    },
  })
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })

  // Unparseable stdout with status 0 -> requireSettingsValue throws
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    listByRepo: {
      'vowen-js': {
        status: 0,
        stdout: undefined,
        stderr: '',
      },
    },
  })
  assert.throws(() => main(), /GitHub settings response is invalid/)

  // HTTP 500 -> assertSettingsCommandResult throws
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    listByRepo: {
      'vowen-js': {
        status: 1,
        stdout: '',
        stderr: 'gh: Internal Server Error (HTTP 500)',
      },
    },
  })
  assert.throws(() => main(), /GitHub settings command failed/)
})
