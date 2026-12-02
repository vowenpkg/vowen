import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

interface MockSpawnResult {
  status: number | null
  stdout?: string | undefined
  stderr?: string | undefined
}

interface MockState {
  fails: string[]
  infos: string[]
  logs: string[]
  repoRoot: string
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnResult
  warns: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.actionsSecretsAreDeclared.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-actions-secrets-'),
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

writeRoster(
  JSON.stringify({
    repos: [
      { name: 123, owner: 'example-org', publishes: ['js'] },
      { name: 'vowen-js', owner: 'example-org', publishes: ['js', 42] },
      { name: 'vowen-bin', owner: 'example-org', publishes: ['binary'] },
      {
        name: 'vowen-ext',
        owner: 'example-org',
        publishes: ['browser-extension'],
      },
      {
        name: 'vowen-vscode',
        owner: 'example-org',
        publishes: ['vscode-extension'],
      },
      {
        name: 'vowen-packageurl-js',
        owner: 'example-org',
        publishes: ['rust'],
      },
      { name: 'vowen-docs', owner: 'example-org' },
    ],
  }),
)

const state: MockState = {
  fails: [],
  infos: [],
  logs: [],
  repoRoot: tempRepoRoot,
  spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
  warns: [],
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.actionsSecretsAreDeclared.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
export function spawn() {
  throw new Error('Unexpected async spawn in test')
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.actionsSecretsAreDeclared.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.actionsSecretsAreDeclared.state')
export function getScriptLogger() {
  return {
    info(m) { globalThis[sym].infos.push(String(m)) },
    log(m) { globalThis[sym].logs.push(String(m)) },
    warn(m) { globalThis[sym].warns.push(String(m)) },
    error(m) { globalThis[sym].fails.push(String(m)) },
    fail(m) { globalThis[sym].fails.push(String(m)) },
  }
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      parent.includes('/.vowen/scripts/check/actions-secrets-are-declared.mts')
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
    }
    if (
      parent.endsWith('/.vowen/scripts/process/child-process.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    if (
      (parent.endsWith('/.vowen/scripts/checks/local-settings.mts') ||
        parent.endsWith('/.vowen/scripts/process/script-output.mts')) &&
      specifier === '../process/script-output.mts'
    ) {
      return { shortCircuit: true, url: scriptOutputMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

const mod =
  await import('../../../../.vowen/scripts/check/actions-secrets-are-declared.mts')

const {
  DECLARED_CI_SECRETS,
  DECLARED_CI_VARIABLES,
  DEFAULT_EXPECTED,
  DEFAULT_EXPECTED_VARIABLES,
  RETIRED_SECRETS,
  SECRET_EXPECTATIONS,
  SUPERSEDED_SECRETS,
  VARIABLE_EXPECTATIONS,
  expectedSecrets,
  expectedVariables,
  inventoryFindings,
  main,
  parseNameList,
  undeclaredRemedy,
} = mod

const scriptPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/actions-secrets-are-declared.mts',
    import.meta.url,
  ),
)

function resetMessages(): void {
  state.fails = []
  state.infos = []
  state.logs = []
  state.warns = []
}

interface SpawnOverrides {
  authStatus?: number
  originUrl?: string
  repoPermissions?: Record<string, boolean>
  secrets?: MockSpawnResult
  variables?: MockSpawnResult
}

function handleGhApi(
  args: readonly string[],
  overrides: SpawnOverrides,
): MockSpawnResult {
  const endpoint = String(args[1])
  if (endpoint === 'user') {
    return {
      status: 0,
      stdout: JSON.stringify({ type: 'User', login: 'alice' }),
      stderr: '',
    }
  }
  if (endpoint === '--include') {
    const permissions = overrides.repoPermissions ?? {
      admin: true,
      push: true,
      pull: true,
    }
    return {
      status: 0,
      stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({ permissions })}`,
      stderr: '',
    }
  }
  if (endpoint.endsWith('/actions/secrets')) {
    return (
      overrides.secrets ?? {
        status: 0,
        stdout: JSON.stringify([
          'VOWEN_RELEASE_CLIENT_ID',
          'VOWEN_RELEASE_APP_PRIVATE_KEY',
        ]),
        stderr: '',
      }
    )
  }
  if (endpoint.endsWith('/actions/variables')) {
    return (
      overrides.variables ?? {
        status: 0,
        stdout: JSON.stringify([]),
        stderr: '',
      }
    )
  }
  throw new Error(`Unexpected gh api call: ${args.join(' ')}`)
}

function defaultSpawnHandler(overrides: SpawnOverrides = {}) {
  return (command: string, args: readonly string[]): MockSpawnResult => {
    if (command === 'git') {
      assert.deepEqual(args, ['config', '--get', 'remote.origin.url'])
      return {
        status: 0,
        stdout: overrides.originUrl ?? 'git@github.com:example-org/vowen.git\n',
        stderr: '',
      }
    }
    assert.equal(command, 'gh')
    if (args[0] === 'auth' && args[1] === 'status') {
      return { status: overrides.authStatus ?? 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'api') {
      return handleGhApi(args, overrides)
    }
    throw new Error(`Unexpected spawnSync call: ${command} ${args.join(' ')}`)
  }
}

function setupMainEnv(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const hasCI = Object.hasOwn(process.env, 'CI')
  const prevCI = process.env['CI']
  delete process.env['CI']
  process.argv = ['node', scriptPath, ...argv]
  process.exitCode = undefined
  resetMessages()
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

test('derives SECRET_EXPECTATIONS from vowen-repos.json and exposes defaults', () => {
  assert.deepEqual(DEFAULT_EXPECTED, [])
  assert.deepEqual(DEFAULT_EXPECTED_VARIABLES, [])
  assert.deepEqual(VARIABLE_EXPECTATIONS, {})
  assert.ok(DECLARED_CI_SECRETS.includes('SOCKET_API_TOKEN'))
  assert.ok(DECLARED_CI_VARIABLES.includes('ODAI_RUNNER'))
  assert.equal(SUPERSEDED_SECRETS['SOCKET_API_KEY'], 'SOCKET_API_TOKEN')
  assert.deepEqual(RETIRED_SECRETS, ['ANTHROPIC_API_KEY'])

  assert.deepEqual(SECRET_EXPECTATIONS['vowen-js'], [
    'VOWEN_RELEASE_CLIENT_ID',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
  ])
  assert.deepEqual(expectedSecrets('vowen-bin'), [
    'VOWEN_RELEASE_CLIENT_ID',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
  ])
  assert.deepEqual(expectedSecrets('vowen-ext'), [
    'VOWEN_RELEASE_CLIENT_ID',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
  ])
  assert.deepEqual(expectedSecrets('vowen-vscode'), [
    'VOWEN_RELEASE_CLIENT_ID',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
    'DRY_RUN',
    'OPEN_VSX_TOKEN',
    'VS_MARKETPLACE_TOKEN',
  ])
  assert.deepEqual(expectedSecrets('vowen-packageurl-js'), ['VALTOWN_TOKEN'])
  assert.equal(expectedSecrets('vowen-docs'), DEFAULT_EXPECTED)
  assert.equal(expectedVariables('vowen-js'), DEFAULT_EXPECTED_VARIABLES)
})

test('deriveSecretExpectations degrades to PER_REPO_SECRET_EXTRAS when roster is unreadable or lacks repos', t => {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-actions-secrets-fallback-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const emptyRepoRoot = path.join(dir, 'empty-repo')
  mkdirSync(emptyRepoRoot, { recursive: true })
  const hookPath = path.join(dir, 'hook.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes('/.vowen/scripts/check/actions-secrets-are-declared.mts') &&
      specifier === '../paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent('export const REPO_ROOT = ' + JSON.stringify(process.env.TEST_REPO_ROOT)),
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const checkCode = `import { SECRET_EXPECTATIONS } from ${JSON.stringify(new URL('../../../../.vowen/scripts/check/actions-secrets-are-declared.mts', import.meta.url).href)}; process.stdout.write(JSON.stringify(SECRET_EXPECTATIONS))`
  const hookUrl = new URL(`file://${hookPath}`).href

  const missingRes = nodeSpawnSync(
    process.execPath,
    ['--import', hookUrl, '--input-type=module', '-e', checkCode],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: emptyRepoRoot },
    },
  )
  assert.equal(missingRes.status, 0, missingRes.stderr)
  assert.deepEqual(JSON.parse(missingRes.stdout), {
    'vowen-packageurl-js': ['VALTOWN_TOKEN'],
    'vowen-vscode': ['DRY_RUN', 'OPEN_VSX_TOKEN', 'VS_MARKETPLACE_TOKEN'],
  })

  const emptyRosterPath = path.join(
    emptyRepoRoot,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
  mkdirSync(path.dirname(emptyRosterPath), { recursive: true })
  writeFileSync(emptyRosterPath, JSON.stringify({}), 'utf8')

  const emptyReposRes = nodeSpawnSync(
    process.execPath,
    ['--import', hookUrl, '--input-type=module', '-e', checkCode],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: emptyRepoRoot },
    },
  )
  assert.equal(emptyReposRes.status, 0, emptyReposRes.stderr)
  assert.deepEqual(JSON.parse(emptyReposRes.stdout), {})
})

test('parseNameList handles valid arrays, mixed entries, non-arrays, and invalid JSON', () => {
  assert.equal(parseNameList('{bad'), undefined)
  assert.equal(parseNameList('{"a":1}'), undefined)
  assert.equal(parseNameList('null'), undefined)
  assert.equal(parseNameList('"str"'), undefined)
  assert.deepEqual(parseNameList('[]'), [])
  assert.deepEqual(parseNameList('["A", 1, null, true, "B", {}]'), ['A', 'B'])
})

test('undeclaredRemedy distinguishes retired, superseded, and unknown secrets', () => {
  assert.match(undeclaredRemedy('ANTHROPIC_API_KEY'), /RETIRED vowen-wide/)
  assert.match(undeclaredRemedy('SOCKET_API_KEY'), /SOCKET_API_TOKEN/)
  assert.match(
    undeclaredRemedy('CUSTOM_SECRET'),
    /not in the credential inventory/,
  )
  assert.match(undeclaredRemedy('toString'), /not in the credential inventory/)
})

test('inventoryFindings detects undeclared and missing names across surfaces and handles undefined live', () => {
  const repo = { owner: 'example-org', name: 'vowen-js' }
  assert.deepEqual(inventoryFindings(repo, 'secret', undefined, ['REQ']), [])

  const declaredSecret = DECLARED_CI_SECRETS[0]!
  const secretFindings = inventoryFindings(
    repo,
    'secret',
    [declaredSecret, 'Z_EXTRA', 'A_EXTRA'],
    ['REQ_B', 'REQ_A'],
  )
  assert.deepEqual(secretFindings, [
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'secret',
      name: 'A_EXTRA',
      kind: 'undeclared',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'secret',
      name: 'REQ_A',
      kind: 'missing',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'secret',
      name: 'REQ_B',
      kind: 'missing',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'secret',
      name: 'Z_EXTRA',
      kind: 'undeclared',
    },
  ])

  const declaredVar = DECLARED_CI_VARIABLES[0]!
  const varFindings = inventoryFindings(
    repo,
    'variable',
    [declaredVar, 'ROGUE_VAR'],
    ['MISSING_VAR'],
  )
  assert.deepEqual(varFindings, [
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'variable',
      name: 'MISSING_VAR',
      kind: 'missing',
    },
    {
      repo: 'vowen-js',
      owner: 'example-org',
      surface: 'variable',
      name: 'ROGUE_VAR',
      kind: 'undeclared',
    },
  ])
})

test('main returns unknown when vowen-repos.json is missing', t => {
  setupMainEnv(t)
  removeRoster()
  t.after(() => {
    writeRoster(
      JSON.stringify({
        repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
      }),
    )
  })
  state.spawnSync = defaultSpawnHandler()

  const result = main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.deepEqual(state.warns, [])
  assert.deepEqual(state.fails, [])
})

test('main returns unknown when gh is not authenticated', t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
    }),
  )
  state.spawnSync = defaultSpawnHandler({ authStatus: 1 })

  const result = main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.deepEqual(state.warns, [])
})

test('main warns and skips when vowen-repos.json is malformed', t => {
  setupMainEnv(t)
  writeRoster('{not-json')
  state.spawnSync = defaultSpawnHandler()

  const result = main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.equal(state.warns.length, 1)
  assert.match(state.warns[0]!, /could not read vowen-repos\.json/)
})

test('main fails with exitCode 1 when --repo selector matches no repository', t => {
  setupMainEnv(t, ['--repo', 'missing-repo'])
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
    }),
  )
  state.spawnSync = defaultSpawnHandler()

  const result = main()
  assert.equal(process.exitCode, 1)
  assert.equal(result.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /missing-repo/)
})

test('main passes cleanly when every audited repo matches expected credentials', t => {
  setupMainEnv(t, ['--repo=vowen-js'])
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-js', owner: 'example-org', publishes: ['js'] },
        { name: 'vowen-docs', owner: 'example-org' },
      ],
    }),
  )
  state.spawnSync = defaultSpawnHandler({
    secrets: {
      status: 0,
      stdout: JSON.stringify([
        'VOWEN_RELEASE_CLIENT_ID',
        'VOWEN_RELEASE_APP_PRIVATE_KEY',
        'SOCKET_API_TOKEN',
      ]),
      stderr: '',
    },
    variables: {
      status: 0,
      stdout: JSON.stringify(['ODAI_RUNNER']),
      stderr: '',
    },
  })

  const result = main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.deepEqual(state.warns, [])
  assert.deepEqual(state.fails, [])
})

test('main logs undeclared and missing findings and sets exitCode 1 in strict mode', t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
    }),
  )
  state.spawnSync = defaultSpawnHandler({
    secrets: {
      status: 0,
      stdout: JSON.stringify([
        'ANTHROPIC_API_KEY',
        'SOCKET_API_KEY',
        'ROGUE_SECRET',
      ]),
      stderr: '',
    },
    variables: {
      status: 0,
      stdout: JSON.stringify(['PUBLIC_CRED']),
      stderr: '',
    },
  })

  const result = main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(result, {
    exitCode: 1,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'drift' },
  })
  assert.equal(state.warns.length, 7)
  assert.match(state.warns[0]!, /6 inventory finding\(s\)/)
  assert.ok(
    state.warns.some(w =>
      w.includes('undeclared secret ANTHROPIC_API_KEY — RETIRED vowen-wide'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'undeclared secret SOCKET_API_KEY — superseded by the declared secret SOCKET_API_TOKEN',
      ),
    ),
  )
  assert.ok(state.warns.some(w => w.includes('undeclared secret ROGUE_SECRET')))
  assert.ok(
    state.warns.some(w =>
      w.includes('missing secret VOWEN_RELEASE_CLIENT_ID — declared expected'),
    ),
  )
  assert.ok(
    state.warns.some(w => w.includes('undeclared variable PUBLIC_CRED')),
  )
})

test('main treats permission-refused gh api calls as unavailable without fabricating findings', t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
    }),
  )
  state.spawnSync = defaultSpawnHandler({
    secrets: {
      status: 1,
      stdout: '',
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
    },
    variables: {
      status: 1,
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)',
    },
  })

  const result = main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })
  assert.deepEqual(state.warns, [])
})

test('main throws when gh api returns unparseable or missing stdout or HTTP 500', t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-js', owner: 'example-org', publishes: ['js'] }],
    }),
  )

  state.spawnSync = defaultSpawnHandler({
    secrets: { status: 0, stdout: undefined, stderr: '' },
  })
  assert.throws(() => main(), /GitHub settings response is invalid/)

  state.spawnSync = defaultSpawnHandler({
    secrets: {
      status: 1,
      stdout: '',
      stderr: 'gh: Internal Server Error (HTTP 500)',
    },
  })
  assert.throws(() => main(), /GitHub settings command failed/)
})

test('CLI --describe --json prints script metadata without running audit', () => {
  const res = nodeSpawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  const parsed = JSON.parse(res.stdout) as {
    name?: string
    description?: string
  }
  assert.equal(parsed.name, 'actions-secrets-are-declared.mts')
  assert.match(parsed.description ?? '', /GitHub Actions secret/)
})
