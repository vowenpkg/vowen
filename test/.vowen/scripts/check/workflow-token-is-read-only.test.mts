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

const STATE_SYMBOL = Symbol.for('vowen.test.workflowTokenIsReadOnly.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-token-'),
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
const sym = Symbol.for('vowen.test.workflowTokenIsReadOnly.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
export function spawn() {
  throw new Error('Unexpected async spawn in test')
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.workflowTokenIsReadOnly.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.workflowTokenIsReadOnly.state')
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
const sym = Symbol.for('vowen.test.workflowTokenIsReadOnly.state')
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
      parent.endsWith('/.vowen/scripts/check/workflow-token-is-read-only.mts')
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
  await import('../../../../.vowen/scripts/check/workflow-token-is-read-only.mts')

const {
  main,
  parseTokenProbe,
  planRepoFix,
  tokenFindings,
  workflowsMissingPermissions,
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
  process.argv = ['node', 'workflow-token-is-read-only.mts', ...argv]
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
  branchesByRepo?: Record<string, MockSpawnResult>
  contentsByPath?: Record<string, MockSpawnResult>
  listingByRepo?: Record<string, MockSpawnResult>
  onPut?: (endpoint: string, args: readonly string[]) => MockSpawnResult
  probeByRepo?: Record<string, MockSpawnResult>
}

function handleGhRepoApi(
  repoName: string,
  suffix: string,
  options: SpawnHandlerOptions,
): MockSpawnResult {
  if (suffix === 'actions/permissions/workflow') {
    return (
      options.probeByRepo?.[repoName] ?? {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'read',
          can_approve_pull_request_reviews: false,
        }),
        stderr: '',
      }
    )
  }
  if (suffix === 'branches?per_page=1') {
    return (
      options.branchesByRepo?.[repoName] ?? {
        status: 0,
        stdout: '1\n',
        stderr: '',
      }
    )
  }
  if (suffix === 'contents/.github/workflows') {
    return (
      options.listingByRepo?.[repoName] ?? {
        status: 0,
        stdout: '[]',
        stderr: '',
      }
    )
  }
  if (suffix.startsWith('contents/')) {
    const fileKey = `${repoName}:${suffix.slice('contents/'.length)}`
    return (
      options.contentsByPath?.[fileKey] ?? {
        status: 0,
        stdout: 'name: CI\npermissions:\n  contents: read\n',
        stderr: '',
      }
    )
  }
  throw new Error(`Unexpected gh api suffix: ${suffix}`)
}

function handleGhApiCall(
  args: readonly string[],
  options: SpawnHandlerOptions,
): MockSpawnResult {
  if (args[1] === 'user') {
    return {
      status: 0,
      stdout: JSON.stringify({ type: 'User', login: 'alice' }),
      stderr: '',
    }
  }
  if (args[1] === '--include') {
    return {
      status: 0,
      stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({
        permissions: { admin: true, push: true, pull: true },
      })}`,
      stderr: '',
    }
  }
  const endpoint = args.find(a => a.startsWith('repos/')) ?? ''
  if (args.includes('PUT')) {
    return options.onPut
      ? options.onPut(endpoint, args)
      : { status: 0, stdout: '{}', stderr: '' }
  }
  const repoMatch = /^repos\/[^/]+\/([^/]+)\/(.+)$/.exec(endpoint)
  if (!repoMatch) {
    throw new Error(`Unexpected gh api endpoint: ${args.join(' ')}`)
  }
  return handleGhRepoApi(repoMatch[1]!, repoMatch[2]!, options)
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
    if (args[0] === 'api') {
      return handleGhApiCall(args, options)
    }
    throw new Error(`Unexpected spawnSync call: ${command} ${args.join(' ')}`)
  }
}

test('parseTokenProbe validates workflow token payload strictly', () => {
  assert.equal(parseTokenProbe('{bad json'), undefined)
  assert.equal(parseTokenProbe('null'), undefined)
  assert.equal(parseTokenProbe('[]'), undefined)
  assert.equal(parseTokenProbe('123'), undefined)
  assert.equal(parseTokenProbe('{}'), undefined)
  assert.equal(
    parseTokenProbe(
      JSON.stringify({
        default_workflow_permissions: 'admin',
        can_approve_pull_request_reviews: false,
      }),
    ),
    undefined,
  )
  assert.equal(
    parseTokenProbe(
      JSON.stringify({
        default_workflow_permissions: 'read',
        can_approve_pull_request_reviews: 'false',
      }),
    ),
    undefined,
  )
  assert.deepEqual(
    parseTokenProbe(
      JSON.stringify({
        default_workflow_permissions: 'read',
        can_approve_pull_request_reviews: false,
      }),
    ),
    {
      defaultWorkflowPermissions: 'read',
      canApprovePullRequestReviews: false,
    },
  )
  assert.deepEqual(
    parseTokenProbe(
      JSON.stringify({
        default_workflow_permissions: 'write',
        can_approve_pull_request_reviews: true,
      }),
    ),
    {
      defaultWorkflowPermissions: 'write',
      canApprovePullRequestReviews: true,
    },
  )
})

test('tokenFindings detects write-token and can-approve independently', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.deepEqual(tokenFindings(repo, undefined), [])
  assert.deepEqual(
    tokenFindings(repo, {
      defaultWorkflowPermissions: 'read',
      canApprovePullRequestReviews: false,
    }),
    [],
  )
  assert.deepEqual(
    tokenFindings(repo, {
      defaultWorkflowPermissions: 'write',
      canApprovePullRequestReviews: false,
    }),
    [{ repo: 'vowen-js', owner: 'example-org', kind: 'write-token' }],
  )
  assert.deepEqual(
    tokenFindings(repo, {
      defaultWorkflowPermissions: 'read',
      canApprovePullRequestReviews: true,
    }),
    [{ repo: 'vowen-js', owner: 'example-org', kind: 'can-approve' }],
  )
  assert.deepEqual(
    tokenFindings(repo, {
      defaultWorkflowPermissions: 'write',
      canApprovePullRequestReviews: true,
    }),
    [
      { repo: 'vowen-js', owner: 'example-org', kind: 'write-token' },
      { repo: 'vowen-js', owner: 'example-org', kind: 'can-approve' },
    ],
  )
})

test('workflowsMissingPermissions finds files lacking top-level permissions and sorts them', () => {
  assert.deepEqual(workflowsMissingPermissions([]), [])
  assert.deepEqual(
    workflowsMissingPermissions([
      {
        path: '.github/workflows/ok.yml',
        text: 'name: ok\r\npermissions : read-all\r\njobs: {}\r\n',
      },
      {
        path: '.github/workflows/z.yml',
        text: 'name: z\njobs:\n  build:\n    permissions:\n      contents: read\n',
      },
      {
        path: '.github/workflows/a.yaml',
        text: 'name: a\non: push\n',
      },
    ]),
    ['.github/workflows/a.yaml', '.github/workflows/z.yml'],
  )
})

test('planRepoFix handles clean, approve-only, refused, and safe-flip plans', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.equal(planRepoFix(repo, [], undefined), undefined)

  assert.deepEqual(
    planRepoFix(
      repo,
      [{ repo: 'vowen-js', owner: 'example-org', kind: 'can-approve' }],
      undefined,
    ),
    {
      repo: 'vowen-js',
      owner: 'example-org',
      setCanApproveFalse: true,
      setDefaultRead: false,
      refusal: undefined,
    },
  )

  assert.deepEqual(
    planRepoFix(
      repo,
      [{ repo: 'vowen-js', owner: 'example-org', kind: 'write-token' }],
      undefined,
    ),
    {
      repo: 'vowen-js',
      owner: 'example-org',
      setCanApproveFalse: false,
      setDefaultRead: false,
      refusal: { reason: 'workflows-unreadable', files: [] },
    },
  )

  assert.deepEqual(
    planRepoFix(
      repo,
      [
        { repo: 'vowen-js', owner: 'example-org', kind: 'write-token' },
        { repo: 'vowen-js', owner: 'example-org', kind: 'can-approve' },
      ],
      [{ path: '.github/workflows/ci.yml', text: 'name: CI\n' }],
    ),
    {
      repo: 'vowen-js',
      owner: 'example-org',
      setCanApproveFalse: true,
      setDefaultRead: false,
      refusal: {
        reason: 'missing-permissions-key',
        files: ['.github/workflows/ci.yml'],
      },
    },
  )

  assert.deepEqual(
    planRepoFix(
      repo,
      [
        { repo: 'vowen-js', owner: 'example-org', kind: 'write-token' },
        { repo: 'vowen-js', owner: 'example-org', kind: 'can-approve' },
      ],
      [{ path: '.github/workflows/ci.yml', text: 'permissions: read-all\n' }],
    ),
    {
      repo: 'vowen-js',
      owner: 'example-org',
      setCanApproveFalse: true,
      setDefaultRead: true,
      refusal: undefined,
    },
  )
})

test('main skips cleanly when roster is missing, gh is unauthed, or roster JSON is invalid', t => {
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
  writeRoster('{invalid')
  state.spawnSync = makeSpawnHandler()
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.equal(state.warns.length, 1)
  assert.match(state.warns[0]!, /could not read vowen-repos\.json/)
})

test('main fails on unmatched --repo selector and passes on clean sweep', t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-js', owner: 'example-org' },
        { name: 'vowen-cli', owner: 'example-org' },
      ],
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

  // Clean sweep
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler()
  assert.deepEqual(main(), {
    exitCode: 0,
    data: { checked: 2, skipped: 0, unknown: 0, status: 'pass' },
  })
})

test('main reports findings without --fix and handles unavailable or malformed probes', t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-lib', owner: 'example-org' },
        { name: 'vowen-cli', owner: 'example-org' },
      ],
    }),
  )

  // Drift without --fix
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    probeByRepo: {
      'vowen-lib': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'write',
          can_approve_pull_request_reviews: false,
        }),
        stderr: '',
      },
      'vowen-cli': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'read',
          can_approve_pull_request_reviews: true,
        }),
        stderr: '',
      },
    },
  })
  const driftRes = main()
  assert.equal(driftRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(state.warns.some(w => w.includes('2 workflow-token finding(s)')))
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-lib: default_workflow_permissions is not "read"'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-cli: can_approve_pull_request_reviews is true'),
    ),
  )

  // Single-repo unavailable probe (HTTP 404 -> skipped)
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-lib', owner: 'example-org' }],
    }),
  )
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    probeByRepo: {
      'vowen-lib': {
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

  // Probe with status 0 and undefined stdout -> requireSettingsValue throws
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    probeByRepo: {
      'vowen-lib': { status: 0, stdout: undefined, stderr: '' },
    },
  })
  assert.throws(() => main(), /GitHub settings response is invalid/)

  // Probe with HTTP 500 -> assertSettingsCommandResult throws
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    probeByRepo: {
      'vowen-lib': {
        status: 1,
        stdout: '',
        stderr: 'gh: Internal Server Error (HTTP 500)',
      },
    },
  })
  assert.throws(() => main(), /GitHub settings command failed/)
})

test('main --fix applies safe remediations, skips clean repos and non-yaml files, and handles empty repos', t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-clean', owner: 'example-org' },
        { name: 'vowen-cli', owner: 'example-org' },
        { name: 'vowen-lib', owner: 'example-org' },
        { name: 'vowen-empty', owner: 'example-org' },
      ],
    }),
  )

  setupMainEnv(t, ['--fix'])
  const putCalls: Array<{ endpoint: string; args: readonly string[] }> = []
  const fixedRepos = new Set<string>()
  const baseHandler = makeSpawnHandler({
    branchesByRepo: {
      'vowen-empty': { status: 0, stdout: '0\n', stderr: '' },
    },
    listingByRepo: {
      'vowen-lib': {
        status: 0,
        stdout: JSON.stringify([
          '.github/workflows/README.md',
          '.github/workflows/ci.yml',
          '.github/workflows/release.yaml',
        ]),
        stderr: '',
      },
    },
    contentsByPath: {
      'vowen-lib:.github/workflows/ci.yml': {
        status: 0,
        stdout: 'name: CI\npermissions:\n  contents: read\n',
        stderr: '',
      },
      'vowen-lib:.github/workflows/release.yaml': {
        status: 0,
        stdout: 'name: Release\npermissions: read-all\n',
        stderr: '',
      },
    },
    onPut(endpoint, args) {
      putCalls.push({ endpoint, args })
      const repoName = endpoint.split('/')[2]!
      fixedRepos.add(repoName)
      return { status: 0, stdout: '{}', stderr: '' }
    },
  })

  state.spawnSync = (command, args) => {
    if (
      command === 'gh' &&
      args[0] === 'api' &&
      !args.includes('PUT') &&
      args.some(a => a.endsWith('/actions/permissions/workflow'))
    ) {
      const endpoint = args.find(a => a.startsWith('repos/'))!
      const repoName = endpoint.split('/')[2]!
      if (fixedRepos.has(repoName) || repoName === 'vowen-clean') {
        return {
          status: 0,
          stdout: JSON.stringify({
            default_workflow_permissions: 'read',
            can_approve_pull_request_reviews: false,
          }),
          stderr: '',
        }
      }
      if (repoName === 'vowen-cli') {
        return {
          status: 0,
          stdout: JSON.stringify({
            default_workflow_permissions: 'read',
            can_approve_pull_request_reviews: true,
          }),
          stderr: '',
        }
      }
      if (repoName === 'vowen-lib') {
        return {
          status: 0,
          stdout: JSON.stringify({
            default_workflow_permissions: 'write',
            can_approve_pull_request_reviews: true,
          }),
          stderr: '',
        }
      }
      return {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'write',
          can_approve_pull_request_reviews: false,
        }),
        stderr: '',
      }
    }
    return baseHandler(command, args)
  }

  const res = main()
  assert.deepEqual(res, {
    exitCode: 0,
    data: { checked: 4, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.equal(putCalls.length, 3)
  assert.ok(
    state.logs.some(l =>
      l.includes('vowen-cli: applied can_approve_pull_request_reviews=false'),
    ),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes(
        'vowen-lib: applied default_workflow_permissions=read, can_approve_pull_request_reviews=false',
      ),
    ),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes('vowen-empty: applied default_workflow_permissions=read'),
    ),
  )
})

test('main --fix handles refusals, unreadable workflow files, and failed PUTs', t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-unreadable-list', owner: 'example-org' },
        { name: 'vowen-unreadable-file', owner: 'example-org' },
        { name: 'vowen-missing-key', owner: 'example-org' },
        { name: 'vowen-put-fails', owner: 'example-org' },
      ],
    }),
  )

  setupMainEnv(t, ['--fix'])
  const putEndpoints: string[] = []
  state.spawnSync = makeSpawnHandler({
    probeByRepo: {
      'vowen-unreadable-list': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'write',
          can_approve_pull_request_reviews: false,
        }),
        stderr: '',
      },
      'vowen-unreadable-file': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'write',
          can_approve_pull_request_reviews: false,
        }),
        stderr: '',
      },
      'vowen-missing-key': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'write',
          can_approve_pull_request_reviews: true,
        }),
        stderr: '',
      },
      'vowen-put-fails': {
        status: 0,
        stdout: JSON.stringify({
          default_workflow_permissions: 'read',
          can_approve_pull_request_reviews: true,
        }),
        stderr: '',
      },
    },
    listingByRepo: {
      'vowen-unreadable-list': {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      'vowen-unreadable-file': {
        status: 0,
        stdout: JSON.stringify(['.github/workflows/ci.yml']),
        stderr: '',
      },
      'vowen-missing-key': {
        status: 0,
        stdout: JSON.stringify(['.github/workflows/ci.yml']),
        stderr: '',
      },
    },
    contentsByPath: {
      'vowen-unreadable-file:.github/workflows/ci.yml': {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      'vowen-missing-key:.github/workflows/ci.yml': {
        status: 0,
        stdout: 'name: CI\non: push\n',
        stderr: '',
      },
    },
    onPut(endpoint) {
      putEndpoints.push(endpoint)
      if (endpoint.includes('/vowen-put-fails/')) {
        return { status: 1, stdout: '', stderr: 'PUT failed' }
      }
      return { status: 0, stdout: '{}', stderr: '' }
    },
  })

  const res = main()
  assert.equal(res.exitCode, 1)
  assert.equal(process.exitCode, 1)
  // Only vowen-missing-key (can-approve half) and vowen-put-fails should attempt PUT
  assert.equal(putEndpoints.length, 2)
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-unreadable-list: write→read flip REFUSED'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-unreadable-file: write→read flip REFUSED'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        'vowen-missing-key: write→read flip REFUSED — these workflows lack a top-level permissions: key',
      ),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('vowen-put-fails: workflow-token settings PUT failed'),
    ),
  )
})

test('main --fix throws when workflow listing is malformed JSON or non-string array', t => {
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-lib', owner: 'example-org' }],
    }),
  )

  for (const badListing of ['{not json', JSON.stringify([123]), '{}']) {
    setupMainEnv(t, ['--fix'])
    state.spawnSync = makeSpawnHandler({
      probeByRepo: {
        'vowen-lib': {
          status: 0,
          stdout: JSON.stringify({
            default_workflow_permissions: 'write',
            can_approve_pull_request_reviews: false,
          }),
          stderr: '',
        },
      },
      listingByRepo: {
        'vowen-lib': {
          status: 0,
          stdout: badListing,
          stderr: '',
        },
      },
    })
    assert.throws(() => main(), /GitHub settings response is invalid/)
  }
})
