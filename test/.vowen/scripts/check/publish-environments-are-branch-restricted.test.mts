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
  'vowen.test.publishEnvironmentsAreBranchRestricted.state',
)
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-publish-envs-'))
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
  spawnSync: () => ({ status: 0, stdout: '[]', stderr: '' }),
  warns: [],
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishEnvironmentsAreBranchRestricted.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
export function spawn() {
  throw new Error('Unexpected async spawn in test')
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishEnvironmentsAreBranchRestricted.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishEnvironmentsAreBranchRestricted.state')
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
const sym = Symbol.for('vowen.test.publishEnvironmentsAreBranchRestricted.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      (parent.endsWith('/.vowen/scripts/process/child-process.mts') ||
        parent.endsWith(
          '/.vowen/scripts/check/publish-environments-are-branch-restricted.mts',
        )) &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    if (
      parent.endsWith(
        '/.vowen/scripts/check/publish-environments-are-branch-restricted.mts',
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
  await import('../../../../.vowen/scripts/check/publish-environments-are-branch-restricted.mts')

const {
  ALLOWED_BRANCH_EXCEPTIONS,
  DEFAULT_ALLOWED_BRANCHES,
  LEGACY_ENV_NAMES,
  PUBLISH_ENV_NAMES,
  allowedBranches,
  environmentFindings,
  main,
  parseEnvProbes,
  planFixes,
} = mod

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
  process.argv = [
    'node',
    'publish-environments-are-branch-restricted.mts',
    ...argv,
  ]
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

interface GhFixtureOptions {
  authStatus?: number
  branchesByEnv?: Record<string, MockSpawnResult>
  countsByPath?: Record<string, MockSpawnResult>
  deleteByPath?: Record<string, MockSpawnResult>
  envsByRepo?: Record<string, MockSpawnResult>
  postBranchByPath?: Record<string, MockSpawnResult>
  putPolicyByPath?: Record<string, MockSpawnResult>
  spawnCalls?: Array<readonly string[]>
}

function handleGhMutation(
  args: readonly string[],
  options: GhFixtureOptions,
): MockSpawnResult {
  const method = args[2]
  const endpoint = args[3] ?? ''
  if (method === 'DELETE') {
    return (
      options.deleteByPath?.[endpoint] ?? { status: 0, stdout: '', stderr: '' }
    )
  }
  if (method === 'PUT') {
    return (
      options.putPolicyByPath?.[endpoint] ?? {
        status: 0,
        stdout: '{}',
        stderr: '',
      }
    )
  }
  const nameArg = args.find(a => a.startsWith('name=')) ?? ''
  const key = `${endpoint}:${nameArg}`
  return (
    options.postBranchByPath?.[key] ??
    options.postBranchByPath?.[endpoint] ?? {
      status: 0,
      stdout: '{}',
      stderr: '',
    }
  )
}

function handleGhGet(
  args: readonly string[],
  options: GhFixtureOptions,
): MockSpawnResult {
  const endpoint = args[1] ?? ''
  const envMatch = /^repos\/[^/]+\/([^/]+)\/environments$/.exec(endpoint)
  if (envMatch) {
    return (
      options.envsByRepo?.[envMatch[1]!] ?? {
        status: 0,
        stdout: '[]',
        stderr: '',
      }
    )
  }
  if (endpoint.endsWith('/secrets') || endpoint.endsWith('/variables')) {
    return (
      options.countsByPath?.[endpoint] ?? {
        status: 0,
        stdout: '0',
        stderr: '',
      }
    )
  }
  return (
    options.branchesByEnv?.[endpoint] ?? {
      status: 0,
      stdout: '[]',
      stderr: '',
    }
  )
}

function makeSpawnHandler(options: GhFixtureOptions = {}) {
  return (command: string, args: readonly string[]): MockSpawnResult => {
    options.spawnCalls?.push(args)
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
    if (args[0] === 'api') {
      return args[1] === '-X'
        ? handleGhMutation(args, options)
        : handleGhGet(args, options)
    }
    throw new Error(`Unexpected spawnSync call: ${command} ${args.join(' ')}`)
  }
}

test('allowedBranches and exported constants reflect policy defaults and exceptions', () => {
  assert.deepEqual(DEFAULT_ALLOWED_BRANCHES, ['main'])
  assert.deepEqual(ALLOWED_BRANCH_EXCEPTIONS['vowen-cli'], ['main', 'v1.x'])
  assert.deepEqual(allowedBranches('vowen-cli'), ['main', 'v1.x'])
  assert.deepEqual(allowedBranches('vowen-js'), ['main'])
  assert.ok(PUBLISH_ENV_NAMES.includes('publish-npm'))
  assert.ok(LEGACY_ENV_NAMES.includes('npm-publish'))
})

test('parseEnvProbes parses valid probes and rejects invalid shapes', () => {
  assert.equal(parseEnvProbes('{not json'), undefined)
  assert.equal(parseEnvProbes('{"name":"publish:npm"}'), undefined)
  assert.deepEqual(
    parseEnvProbes(
      JSON.stringify([
        undefined,
        { name: 123, restricted: true },
        { name: 'publish:npm', restricted: true },
        { name: 'publish:cargo', restricted: 'yes' },
      ]),
    ),
    [
      { name: 'publish:npm', restricted: true },
      { name: 'publish:cargo', restricted: false },
    ],
  )
})

test('environmentFindings detects unrestricted, legacy, and missing canonical npm-publish envs', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.deepEqual(environmentFindings(repo, undefined), [])

  // npm-publish without publish-npm emits missing + legacy, sorted by env
  const missingFindings = environmentFindings(repo, [
    { name: 'preview', restricted: false },
    { name: 'publish:cargo', restricted: true },
    { name: 'release:github', restricted: false },
    { name: 'npm-publish', restricted: true },
  ])
  assert.deepEqual(missingFindings, [
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'npm-publish',
      kind: 'legacy',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'publish-npm',
      kind: 'missing',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'release:github',
      kind: 'unrestricted',
    },
  ])

  // When publish-npm already exists alongside npm-publish, missing is not emitted
  const existingCanonical = environmentFindings(repo, [
    { name: 'npm-publish', restricted: false },
    { name: 'publish-npm', restricted: false },
  ])
  assert.deepEqual(existingCanonical, [
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'npm-publish',
      kind: 'legacy',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'publish-npm',
      kind: 'unrestricted',
    },
  ])
})

test('planFixes orders restrict/missing actions before legacy deletions', () => {
  const plan = planFixes([
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'publish',
      kind: 'legacy',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'npm-publish',
      kind: 'legacy',
    },
    {
      repo: 'vowen-cli',
      owner: 'example-org',
      env: 'publish-npm',
      kind: 'missing',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'release:github',
      kind: 'unrestricted',
    },
  ])
  assert.deepEqual(plan, [
    {
      repo: 'vowen-cli',
      owner: 'example-org',
      env: 'publish-npm',
      action: 'restrict',
      branches: ['main', 'v1.x'],
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'release:github',
      action: 'restrict',
      branches: ['main'],
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'publish',
      action: 'delete',
      branches: [],
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      env: 'npm-publish',
      action: 'delete',
      branches: [],
    },
  ])
})

test('main skips cleanly when roster missing, gh unauthed, or roster JSON invalid', t => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Missing roster via captured runMain entrypoint
  setupMainEnv(t)
  removeRoster()
  state.spawnSync = makeSpawnHandler()
  assert.deepEqual(state.runMainCalls[0]!.fn(), {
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
  writeRoster('{bad-json')
  state.spawnSync = makeSpawnHandler()
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.ok(
    state.warns.some(w => w.includes('could not read vowen-repos.json')),
  )
})

test('main handles unmatched --repo selector, clean sweep, and unavailable gh response', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org' }],
    }),
  )

  // Unmatched selector
  setupMainEnv(t, ['--repo', 'missing'])
  state.spawnSync = makeSpawnHandler()
  const unmatchedRes = main()
  assert.equal(unmatchedRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.match(state.fails[0]!, /--repo matched no roster entry: missing/)

  // Clean sweep
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    envsByRepo: {
      'vowen-js': {
        status: 0,
        stdout: JSON.stringify([{ name: 'publish-npm', restricted: true }]),
        stderr: '',
      },
    },
  })
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.deepEqual(state.warns, [])

  // HTTP 404 on environments read -> unavailable -> skipped
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    envsByRepo: {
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

  // Status 0 with undefined stdout -> parseEnvProbes(undefined) -> requireSettingsValue throws
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    envsByRepo: {
      'vowen-js': {
        status: 0,
        stdout: undefined,
        stderr: '',
      },
    },
  })
  assert.throws(() => main(), /GitHub settings response is invalid/)
})

test('main reports all three finding kinds without --fix', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-cli', owner: 'example-org' }],
    }),
  )

  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    envsByRepo: {
      'vowen-cli': {
        status: 0,
        stdout: JSON.stringify([
          { name: 'npm-publish', restricted: false },
          { name: 'publish:cargo', restricted: false },
        ]),
        stderr: '',
      },
    },
  })
  const res = main()
  assert.equal(res.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(state.warns.some(w => w.includes('3 environment finding(s)')))
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-cli/npm-publish: legacy pre-rename environment'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'vowen-cli/publish-npm: canonical npm publish environment is missing',
      ),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'vowen-cli/publish:cargo: no deployment branch policy — must be restricted to main, v1.x',
      ),
    ),
  )
})

test('main --fix restricts missing/unrestricted envs (skipping existing branches) and deletes empty legacy envs', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-cli', owner: 'example-org' }],
    }),
  )

  setupMainEnv(t, ['--fix'])
  const spawnCalls: Array<readonly string[]> = []
  let sweepCount = 0
  state.spawnSync = (command, args) => {
    if (
      command === 'gh' &&
      args[0] === 'api' &&
      args[1] === 'repos/example-org/vowen-cli/environments'
    ) {
      sweepCount += 1
      return {
        status: 0,
        stdout:
          sweepCount === 1
            ? JSON.stringify([
                { name: 'npm-publish', restricted: false },
                { name: 'publish:cargo', restricted: false },
              ])
            : JSON.stringify([
                { name: 'publish-npm', restricted: true },
                { name: 'publish:cargo', restricted: true },
              ]),
        stderr: '',
      }
    }
    return makeSpawnHandler({
      spawnCalls,
      branchesByEnv: {
        // Already carries 'main'; 'v1.x' needs POST.
        'repos/example-org/vowen-cli/environments/publish-npm/deployment-branch-policies':
          {
            status: 0,
            stdout: JSON.stringify(['main']),
            stderr: '',
          },
        // Non-array JSON tests Array.isArray fallback to []
        'repos/example-org/vowen-cli/environments/publish:cargo/deployment-branch-policies':
          {
            status: 0,
            stdout: '{"unexpected":true}',
            stderr: '',
          },
      },
    })(command, args)
  }

  const res = main()
  assert.deepEqual(res, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(
    state.logs.some(l => l.includes('applying the law to 3 finding(s)')),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes('vowen-cli/publish-npm: restricted to main, v1.x'),
    ),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes('vowen-cli/publish:cargo: restricted to main, v1.x'),
    ),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes('vowen-cli/npm-publish: legacy environment deleted'),
    ),
  )
  // Verify 'main' was NOT re-posted for publish-npm since it already existed
  assert.equal(
    spawnCalls.some(
      a =>
        a[1] === '-X' &&
        a[2] === 'POST' &&
        a[3]?.includes('/publish-npm/') &&
        a.includes('name=main'),
    ),
    false,
  )
  assert.equal(
    spawnCalls.some(
      a =>
        a[1] === '-X' &&
        a[2] === 'POST' &&
        a[3]?.includes('/publish-npm/') &&
        a.includes('name=v1.x'),
    ),
    true,
  )
})

test('main --fix handles blocked npm migration, PUT/POST failures, invalid branch JSON, and delete refusals/failures', t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-js', owner: 'example-org' },
        { name: 'vowen-rust', owner: 'example-org' },
        { name: 'vowen-go', owner: 'example-org' },
      ],
    }),
  )

  // Case 1: publish:npm PUT fails -> blocks npm-publish deletion on vowen-js;
  // vowen-rust has branch JSON parse error + POST failure;
  // vowen-go has legacy env with secrets/unreadable counts.
  setupMainEnv(t, ['--fix'])
  state.spawnSync = makeSpawnHandler({
    envsByRepo: {
      'vowen-js': {
        status: 0,
        stdout: JSON.stringify([{ name: 'npm-publish', restricted: false }]),
        stderr: '',
      },
      'vowen-rust': {
        status: 0,
        stdout: JSON.stringify([
          { name: 'publish:cargo', restricted: false },
          { name: 'cargo-publish', restricted: false },
        ]),
        stderr: '',
      },
      'vowen-go': {
        status: 0,
        stdout: JSON.stringify([{ name: 'release', restricted: false }]),
        stderr: '',
      },
    },
    putPolicyByPath: {
      'repos/example-org/vowen-js/environments/publish-npm': {
        status: 1,
        stdout: '',
        stderr: 'put failed',
      },
    },
    branchesByEnv: {
      'repos/example-org/vowen-rust/environments/publish:cargo/deployment-branch-policies':
        {
          status: 0,
          stdout: '{invalid',
          stderr: '',
        },
    },
    postBranchByPath: {
      'repos/example-org/vowen-rust/environments/publish:cargo/deployment-branch-policies':
        {
          status: 1,
          stdout: '',
          stderr: 'post failed',
        },
    },
    countsByPath: {
      // Unreadable secrets (404 -> undefined) and non-numeric variables (NaN -> undefined)
      'repos/example-org/vowen-rust/environments/cargo-publish/secrets': {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      'repos/example-org/vowen-rust/environments/cargo-publish/variables': {
        status: 0,
        stdout: 'not-a-number',
        stderr: '',
      },
      // Occupied secrets (0 vs 2) -> refused, and test delete failure below
      'repos/example-org/vowen-go/environments/release/secrets': {
        status: 0,
        stdout: '0',
        stderr: '',
      },
      'repos/example-org/vowen-go/environments/release/variables': {
        status: 0,
        stdout: '0',
        stderr: '',
      },
    },
    deleteByPath: {
      'repos/example-org/vowen-go/environments/release': {
        status: 1,
        stdout: '',
        stderr: 'delete failed',
      },
    },
  })

  const res = main()
  assert.equal(res.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-js/publish-npm: policy PUT failed'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'vowen-js/npm-publish: NOT deleted — publish-npm was not restricted',
      ),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-rust/publish:cargo: adding branch main failed'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'vowen-rust/cargo-publish: NOT deleted — environment holds secrets/variables',
      ),
    ),
  )
  assert.ok(
    state.warns.some(w => w.includes('vowen-go/release: delete failed')),
  )
})
