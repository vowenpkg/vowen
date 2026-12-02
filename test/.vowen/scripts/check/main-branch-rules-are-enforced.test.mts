import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import type { RulesetSnapshot } from '../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'

interface MockSpawnSyncResult {
  status: number | null
  stdout?: string | undefined
  stderr?: string | undefined
}

interface MockSpawnAsyncResult {
  code: number | null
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
  spawn: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnAsyncResult
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnSyncResult
  warns: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.mainBranchRulesAreEnforced.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-main-branch-rules-'),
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
  spawn: () => ({ code: 0, stdout: '', stderr: '' }),
  spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
  warns: [],
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'
const sym = Symbol.for('vowen.test.mainBranchRulesAreEnforced.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
export function spawn(command, args, options) {
  const result = globalThis[sym].spawn(command, args, options)
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => true
  queueMicrotask(() => {
    if (result.stdout !== undefined) {
      child.stdout.emit('data', Buffer.from(String(result.stdout)))
    }
    if (result.stderr !== undefined) {
      child.stderr.emit('data', Buffer.from(String(result.stderr)))
    }
    child.emit('close', result.code ?? 0, null)
  })
  return child
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.mainBranchRulesAreEnforced.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.mainBranchRulesAreEnforced.state')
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
const sym = Symbol.for('vowen.test.mainBranchRulesAreEnforced.state')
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
        '/.vowen/scripts/check/main-branch-rules-are-enforced.mts',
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
  await import('../../../../.vowen/scripts/check/main-branch-rules-are-enforced.mts')

const { REPOSITORY_ADMIN_BYPASS, parseRulesetSnapshot } =
  await import('../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts')

const {
  ADMIN_BYPASS_RULE,
  CONFIGURED_BRANCH_RULESET_NAME,
  MANAGED_RULESET_NAME,
  RULE_CONFIGURED_BRANCH_APPROVAL_POLICY,
  RULE_DELETION,
  RULE_LINEAR_HISTORY,
  RULE_NON_FAST_FORWARD,
  RULE_PULL_REQUEST,
  RULE_PULL_REQUEST_POLICY,
  adminBypassFinding,
  branchRuleFindings,
  configuredBranchFindings,
  configuredBranchRulesetId,
  configuredBranchRulesetName,
  configuredBranchRulesetPayload,
  main,
  managedRulesetFindings,
  parseEffectiveRuleTypes,
  parseManagedRulesetId,
  parseRepoSettings,
  planFixes,
  reportRuleFindings,
  requiredRuleTypes,
  ruleFindingMessage,
  rulesetPayload,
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
  process.argv = ['node', 'main-branch-rules-are-enforced.mts', ...argv]
  process.exitCode = undefined
  state.fails = []
  state.logs = []
  state.warns = []
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode === 1 ? undefined : prevExitCode
    if (hasCI) {
      process.env['CI'] = prevCI
    } else {
      delete process.env['CI']
    }
  })
}

function canonicalManagedRulesetJson(id = 42): string {
  return JSON.stringify({
    id,
    name: MANAGED_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [REPOSITORY_ADMIN_BYPASS],
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [
      { type: RULE_DELETION },
      { type: RULE_NON_FAST_FORWARD },
      { type: RULE_LINEAR_HISTORY },
      {
        type: RULE_PULL_REQUEST,
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: false,
          require_code_owner_review: false,
          required_review_thread_resolution: true,
        },
      },
    ],
  })
}

function canonicalConfiguredBranchRulesetJson(branch: string, id = 99): string {
  return JSON.stringify({
    id,
    name: configuredBranchRulesetName(branch),
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: {
      ref_name: { include: [`refs/heads/${branch}`], exclude: [] },
    },
    rules: [
      { type: RULE_DELETION },
      { type: RULE_NON_FAST_FORWARD },
      {
        type: RULE_PULL_REQUEST,
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: true,
          require_last_push_approval: false,
          require_code_owner_review: false,
          required_review_thread_resolution: true,
        },
      },
    ],
  })
}

function baseSpawnSyncHandler(
  options: {
    authStatus?: number
    custom?: (
      command: string,
      args: readonly string[],
      opt?: Record<string, unknown>,
    ) => MockSpawnSyncResult | undefined
  } = {},
) {
  return (
    command: string,
    args: readonly string[],
    opt?: Record<string, unknown>,
  ): MockSpawnSyncResult => {
    const customRes = options.custom?.(command, args, opt)
    if (customRes !== undefined) {
      return customRes
    }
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
    return { status: 0, stdout: '', stderr: '' }
  }
}

interface RepoReaderOptions {
  branchesCount?: string
  defaultBranch?: string
  effectiveRules?: string
  repoSettingsJson?: string
  rulesetsListing?: string | (() => string | undefined)
  rulesetDetails?: Record<number, string>
}

function makeRepoReader(options: RepoReaderOptions = {}) {
  return async (args: readonly string[]): Promise<string | undefined> => {
    const endpoint = args[1] ?? ''
    if (endpoint.endsWith('/branches?per_page=1')) {
      return options.branchesCount ?? '1'
    }
    if (endpoint === 'repos/example-org/vowen-js') {
      return options.defaultBranch ?? 'main'
    }
    if (endpoint.endsWith('/rules/branches/main')) {
      return (
        options.effectiveRules ??
        JSON.stringify([...requiredRuleTypes(), RULE_PULL_REQUEST_POLICY])
      )
    }
    if (endpoint.endsWith('/contents/.config/repo/vowen.json')) {
      return Buffer.from(options.repoSettingsJson ?? '{}', 'utf8').toString(
        'base64',
      )
    }
    if (endpoint === 'repos/example-org/vowen-js/rulesets') {
      return typeof options.rulesetsListing === 'function'
        ? options.rulesetsListing()
        : (options.rulesetsListing ?? '[]')
    }
    const prefix = 'repos/example-org/vowen-js/rulesets/'
    if (endpoint.startsWith(prefix)) {
      const id = Number(endpoint.slice(prefix.length))
      return options.rulesetDetails?.[id]
    }
    return undefined
  }
}

test('parseRepoSettings validates JSON shape and branch names', () => {
  assert.equal(parseRepoSettings('{bad'), undefined)
  assert.equal(parseRepoSettings('null'), undefined)
  assert.equal(parseRepoSettings('[]'), undefined)
  assert.deepEqual(parseRepoSettings('{}'), { protectedBranches: [] })
  assert.equal(parseRepoSettings(JSON.stringify({ github: null })), undefined)
  assert.equal(parseRepoSettings(JSON.stringify({ github: [] })), undefined)
  assert.deepEqual(parseRepoSettings(JSON.stringify({ github: {} })), {
    protectedBranches: [],
  })
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: 'main' } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(JSON.stringify({ github: { protectedBranches: [''] } })),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['-bad'] } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['release/*'] } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['v?'] } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['a[b]'] } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['a\\b'] } }),
    ),
    undefined,
  )
  assert.equal(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['v1', 'v1'] } }),
    ),
    undefined,
  )
  assert.deepEqual(
    parseRepoSettings(
      JSON.stringify({ github: { protectedBranches: ['release', 'staging'] } }),
    ),
    { protectedBranches: ['release', 'staging'] },
  )
})

test('configuredBranchFindings validates exact target, enforcement, bypass, and PR policy', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.deepEqual(configuredBranchFindings(repo, 'release', undefined), [])
  assert.deepEqual(
    configuredBranchFindings(repo, 'release', 'absent').map(f => f.rule),
    [
      RULE_DELETION,
      RULE_NON_FAST_FORWARD,
      RULE_CONFIGURED_BRANCH_APPROVAL_POLICY,
    ],
  )

  const canonical = parseRulesetSnapshot(
    canonicalConfiguredBranchRulesetJson('release'),
  )!
  assert.deepEqual(configuredBranchFindings(repo, 'release', canonical), [])

  // Mismatched conditions (null ref_name) or extra bypass actor triggers all findings
  const noRefName: RulesetSnapshot = {
    ...canonical,
    conditions: { ref_name: null },
  }
  assert.equal(configuredBranchFindings(repo, 'release', noRefName).length, 3)

  const wrongBranch: RulesetSnapshot = {
    ...canonical,
    conditions: { ref_name: { include: ['refs/heads/other'], exclude: [] } },
  }
  assert.equal(configuredBranchFindings(repo, 'release', wrongBranch).length, 3)

  const hasBypass: RulesetSnapshot = {
    ...canonical,
    bypassActors: [REPOSITORY_ADMIN_BYPASS],
  }
  assert.equal(configuredBranchFindings(repo, 'release', hasBypass).length, 3)

  // Bad rules entries (null, array, missing type) and missing non_fast_forward / bad policy
  const partial: RulesetSnapshot = {
    ...canonical,
    rules: [null, [], { type: 123 }, { type: RULE_DELETION }],
  }
  assert.deepEqual(
    configuredBranchFindings(repo, 'release', partial).map(f => f.rule),
    [RULE_NON_FAST_FORWARD, RULE_CONFIGURED_BRANCH_APPROVAL_POLICY],
  )
})

test('parseEffectiveRuleTypes, branchRuleFindings, adminBypassFinding, and managedRulesetFindings', () => {
  const repo = { name: 'vowen-js', owner: 'example-org' }
  assert.equal(parseEffectiveRuleTypes('{bad'), undefined)
  assert.equal(parseEffectiveRuleTypes('{}'), undefined)
  assert.deepEqual(
    parseEffectiveRuleTypes(
      JSON.stringify(['deletion', 123, 'non_fast_forward']),
    ),
    ['deletion', 'non_fast_forward'],
  )

  assert.deepEqual(branchRuleFindings(repo, undefined), [])
  assert.deepEqual(
    branchRuleFindings(repo, [RULE_PULL_REQUEST]).map(f => f.rule),
    [
      RULE_DELETION,
      RULE_NON_FAST_FORWARD,
      RULE_PULL_REQUEST_POLICY,
      RULE_LINEAR_HISTORY,
    ],
  )
  assert.deepEqual(
    branchRuleFindings(repo, [
      ...requiredRuleTypes(),
      RULE_PULL_REQUEST_POLICY,
    ]),
    [],
  )

  assert.equal(adminBypassFinding(repo, undefined), undefined)
  assert.equal(adminBypassFinding(repo, [REPOSITORY_ADMIN_BYPASS]), undefined)
  assert.deepEqual(adminBypassFinding(repo, []), {
    repo: 'vowen-js',
    owner: 'example-org',
    rule: ADMIN_BYPASS_RULE,
  })

  assert.deepEqual(managedRulesetFindings(repo, undefined), [])
  assert.equal(managedRulesetFindings(repo, 'absent').length, 5)

  const canonical = parseRulesetSnapshot(canonicalManagedRulesetJson())!
  assert.deepEqual(managedRulesetFindings(repo, canonical), [])

  const disabledSnapshot: RulesetSnapshot = {
    ...canonical,
    enforcement: 'disabled',
  }
  assert.equal(managedRulesetFindings(repo, disabledSnapshot).length, 5)

  const badConditionsSnapshot: RulesetSnapshot = {
    ...canonical,
    conditions: null,
  }
  assert.equal(managedRulesetFindings(repo, badConditionsSnapshot).length, 5)
})

test('planFixes, rulesetPayload, configuredBranchRulesetPayload, and ruleset id parsers', () => {
  const fixes = planFixes([
    { repo: 'a', owner: 'o', rule: RULE_DELETION },
    { repo: 'a', owner: 'o', rule: RULE_NON_FAST_FORWARD },
    { repo: 'a', owner: 'o', branch: 'release', rule: RULE_DELETION },
  ])
  assert.equal(fixes.length, 2)
  assert.equal(fixes[0]!.branch, undefined)
  assert.equal(fixes[1]!.branch, 'release')

  const payload = rulesetPayload(requiredRuleTypes())
  assert.equal(payload.name, MANAGED_RULESET_NAME)
  assert.equal(payload.rules.length, 4)

  const branchPayload = configuredBranchRulesetPayload('release')
  assert.equal(
    branchPayload['name'],
    `${CONFIGURED_BRANCH_RULESET_NAME}:release`,
  )

  assert.equal(configuredBranchRulesetId('{bad', 'release'), undefined)
  assert.equal(configuredBranchRulesetId('{}', 'release'), undefined)
  assert.equal(
    configuredBranchRulesetId(
      JSON.stringify([
        null,
        {
          id: 5,
          name: configuredBranchRulesetName('release'),
          source_type: 'Organization',
        },
      ]),
      'release',
    ),
    'absent',
  )
  assert.equal(
    configuredBranchRulesetId(
      JSON.stringify([
        {
          id: 77,
          name: configuredBranchRulesetName('release'),
          source_type: 'Repository',
        },
      ]),
      'release',
    ),
    77,
  )

  assert.equal(parseManagedRulesetId('{bad'), undefined)
  assert.equal(parseManagedRulesetId('{}'), undefined)
  assert.equal(
    parseManagedRulesetId(
      JSON.stringify([
        { id: 1, name: MANAGED_RULESET_NAME, source_type: 'Organization' },
      ]),
    ),
    'absent',
  )
  assert.equal(
    parseManagedRulesetId(
      JSON.stringify([
        { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
      ]),
    ),
    42,
  )
})

test('ruleFindingMessage and reportRuleFindings format all rule variants', () => {
  const repo = 'vowen-js'
  const owner = 'example-org'
  const findings = [
    { repo, owner, branch: 'release', rule: RULE_DELETION },
    { repo, owner, rule: RULE_DELETION },
    { repo, owner, rule: ADMIN_BYPASS_RULE },
    { repo, owner, rule: RULE_PULL_REQUEST_POLICY },
    { repo, owner, rule: RULE_PULL_REQUEST },
    { repo, owner, rule: RULE_LINEAR_HISTORY },
    { repo, owner, rule: RULE_NON_FAST_FORWARD },
  ]
  const messages = findings.map(ruleFindingMessage)
  assert.match(messages[0]!, /\(release\): configured branch protection/)
  assert.match(messages[1]!, /no effective deletion rule/)
  assert.match(messages[2]!, /Repository-admin always-allow bypass/)
  assert.match(messages[3]!, /must require one approval/)
  assert.match(messages[4]!, /no effective pull_request rule/)
  assert.match(messages[5]!, /no effective required_linear_history rule/)
  assert.match(messages[6]!, /no effective non_fast_forward rule/)

  state.warns = []
  reportRuleFindings(findings)
  assert.equal(state.warns.length, findings.length + 1)
})

test('main skips cleanly on missing roster, unauthed gh, invalid roster JSON, and fails on unmatched selector', async t => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Missing roster via runMain entrypoint (also exercises ghAsync default reader)
  setupMainEnv(t)
  removeRoster()
  state.spawnSync = baseSpawnSyncHandler()
  const missingRes = await state.runMainCalls[0]!.fn()
  assert.deepEqual(missingRes, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })

  // Missing roster with --require-readable
  setupMainEnv(t, ['--require-readable'])
  state.spawnSync = baseSpawnSyncHandler()
  const missingReqRes = await main()
  assert.equal(missingReqRes.exitCode, 1)

  // Unauthed gh with and without --require-readable
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({ authStatus: 1 })
  assert.equal((await main()).exitCode, 0)

  setupMainEnv(t, ['--require-readable'])
  state.spawnSync = baseSpawnSyncHandler({ authStatus: 1 })
  assert.equal((await main()).exitCode, 1)

  // Invalid roster JSON with and without --require-readable
  writeRoster('{bad')
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler()
  assert.equal((await main()).exitCode, 0)
  assert.match(state.warns[0]!, /could not read vowen-repos\.json/)

  setupMainEnv(t, ['--require-readable'])
  state.spawnSync = baseSpawnSyncHandler()
  assert.equal((await main()).exitCode, 1)

  // Unmatched --repo selector
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )
  setupMainEnv(t, ['--repo', 'missing-repo'])
  state.spawnSync = baseSpawnSyncHandler()
  const unmatchedRes = await main()
  assert.equal(unmatchedRes.exitCode, 1)
  assert.match(state.fails[0]!, /--repo matched no roster entry: missing-repo/)
})

test('main passes using default ghAsync spawn reader when all rulesets are canonical', async t => {
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (
        args[0] === 'api' &&
        args[1] === 'repos/example-org/vowen-js/rulesets/42'
      ) {
        return {
          status: 0,
          stdout: canonicalManagedRulesetJson(42),
          stderr: '',
        }
      }
      return undefined
    },
  })
  state.spawn = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint.endsWith('/branches?per_page=1')) {
      return { code: 0, stdout: '1\n', stderr: '' }
    }
    if (endpoint === 'repos/example-org/vowen-js') {
      return { code: 0, stdout: 'main\n', stderr: '' }
    }
    if (endpoint === 'repos/example-org/vowen-js/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([
          { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
          {
            id: 99,
            name: configuredBranchRulesetName('release'),
            source_type: 'Repository',
          },
        ]),
        stderr: '',
      }
    }
    if (endpoint.endsWith('/contents/.config/repo/vowen.json')) {
      const encoded = Buffer.from(
        JSON.stringify({ github: { protectedBranches: ['release'] } }),
        'utf8',
      ).toString('base64')
      return { code: 0, stdout: encoded, stderr: '' }
    }
    if (endpoint.endsWith('/rules/branches/main')) {
      return {
        code: 0,
        stdout: JSON.stringify([
          ...requiredRuleTypes(),
          RULE_PULL_REQUEST_POLICY,
        ]),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/vowen-js/rulesets/99') {
      return {
        code: 0,
        stdout: canonicalConfiguredBranchRulesetJson('release', 99),
        stderr: '',
      }
    }
    return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
  }

  const res = await main()
  assert.deepEqual(res, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
})

test('main handles branchless repos, ghAsync 404s, unreadable sweeps, and --require-readable', async t => {
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )

  // Branchless repo where default_branch is empty -> marked unreadable
  setupMainEnv(t, ['--require-readable'])
  state.spawnSync = baseSpawnSyncHandler()
  state.spawn = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint.endsWith('/branches?per_page=1')) {
      return { code: 0, stdout: '0\n', stderr: '' }
    }
    if (endpoint === 'repos/example-org/vowen-js') {
      return { code: 0, stdout: '\n', stderr: '' }
    }
    if (endpoint === 'repos/example-org/vowen-js/rulesets') {
      return { code: 1, stdout: undefined, stderr: 'gh: Not Found (HTTP 404)' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  const branchlessRes = await main()
  assert.equal(branchlessRes.exitCode, 1)
  assert.ok(
    state.warns.some(w =>
      w.includes('example-org/vowen-js ruleset visibility unknown'),
    ),
  )

  // Unreadable without --require-readable -> skipped (exit 0)
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler()
  const skippedRes = await main({
    read: async args => {
      if (args[1]?.endsWith('/branches?per_page=1')) {
        return '1'
      }
      return undefined
    },
  })
  assert.deepEqual(skippedRes, {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })

  // Unreadable configured branch ruleset and ghConfiguredRuleset edge cases
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return {
          status: 0,
          stdout: canonicalManagedRulesetJson(42),
          stderr: '',
        }
      }
      return undefined
    },
  })
  const unreadableBranchRes = await main({
    read: async args => {
      const endpoint = args[1] ?? ''
      if (endpoint.endsWith('/branches?per_page=1')) {
        return '1'
      }
      if (endpoint === 'repos/example-org/vowen-js') {
        return 'main'
      }
      if (endpoint.endsWith('/rules/branches/main')) {
        return JSON.stringify([
          ...requiredRuleTypes(),
          RULE_PULL_REQUEST_POLICY,
        ])
      }
      if (endpoint.endsWith('/contents/.config/repo/vowen.json')) {
        return Buffer.from(
          JSON.stringify({ github: { protectedBranches: ['release'] } }),
          'utf8',
        ).toString('base64')
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets') {
        return JSON.stringify([
          { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
          {
            id: 99,
            name: configuredBranchRulesetName('release'),
            source_type: 'Repository',
          },
        ])
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets/99') {
        return undefined
      }
      return undefined
    },
  })
  assert.deepEqual(unreadableBranchRes, {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })
})

test('main handles ghManagedRuleset invalid listing/details and ghConfiguredRuleset mismatched ref_name', async t => {
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )

  // ghManagedRuleset: invalid JSON listing -> unreadable
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler()
  await main({ read: makeRepoReader({ rulesetsListing: '{bad' }) })

  // ghManagedRuleset: non-array listing -> unreadable
  setupMainEnv(t)
  await main({ read: makeRepoReader({ rulesetsListing: '{}' }) })

  // ghManagedRuleset: detail fetch returns undefined -> unreadable
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return {
          status: 1,
          stdout: '',
          stderr: 'gh: Not Found (HTTP 404)',
        }
      }
      return undefined
    },
  })
  await main({
    read: makeRepoReader({
      rulesetsListing: JSON.stringify([
        { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
      ]),
    }),
  })

  // ghManagedRuleset: detail fetch returns unparseable snapshot -> unreadable
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return { status: 0, stdout: '{}', stderr: '' }
      }
      return undefined
    },
  })
  await main({
    read: makeRepoReader({
      rulesetsListing: JSON.stringify([
        { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
      ]),
    }),
  })

  // ghConfiguredRuleset: unparseable snapshot, and snapshot whose include does not match branch -> treated as 'absent'
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return {
          status: 0,
          stdout: canonicalManagedRulesetJson(42),
          stderr: '',
        }
      }
      return undefined
    },
  })
  const mismatchRes = await main({
    read: makeRepoReader({
      repoSettingsJson: JSON.stringify({
        github: { protectedBranches: ['release', 'staging', 'dev'] },
      }),
      rulesetsListing: JSON.stringify([
        { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
        {
          id: 99,
          name: configuredBranchRulesetName('release'),
          source_type: 'Repository',
        },
        {
          id: 100,
          name: configuredBranchRulesetName('staging'),
          source_type: 'Repository',
        },
      ]),
      rulesetDetails: {
        99: JSON.stringify({
          id: 99,
          name: configuredBranchRulesetName('release'),
          target: 'branch',
          enforcement: 'active',
          bypass_actors: [],
          conditions: {
            ref_name: { include: ['refs/heads/other'], exclude: [] },
          },
          rules: [],
        }),
        100: '{}',
      },
    }),
  })
  assert.equal(mismatchRes.exitCode, 1)
  assert.ok(state.warns.some(w => w.includes('(release):')))

  // ghConfiguredRuleset: unparseable listing JSON -> undefined (unreadable)
  setupMainEnv(t)
  let rulesetListCalls = 0
  await main({
    read: makeRepoReader({
      repoSettingsJson: JSON.stringify({
        github: { protectedBranches: ['release'] },
      }),
      rulesetsListing: () => {
        rulesetListCalls += 1
        return rulesetListCalls === 1 ? '[]' : '{bad'
      },
    }),
  })

  // ghConfiguredRuleset: ruleset listing returns undefined on 2nd call -> unreadable
  setupMainEnv(t)
  rulesetListCalls = 0
  await main({
    read: makeRepoReader({
      repoSettingsJson: JSON.stringify({
        github: { protectedBranches: ['release'] },
      }),
      rulesetsListing: () => {
        rulesetListCalls += 1
        return rulesetListCalls === 1 ? '[]' : undefined
      },
    }),
  })

  // ghConfiguredRuleset: conditions null -> treated as 'absent'
  setupMainEnv(t)
  await main({
    read: makeRepoReader({
      repoSettingsJson: JSON.stringify({
        github: { protectedBranches: ['release'] },
      }),
      rulesetsListing: JSON.stringify([
        {
          id: 99,
          name: configuredBranchRulesetName('release'),
          source_type: 'Repository',
        },
      ]),
      rulesetDetails: {
        99: JSON.stringify({
          id: 99,
          name: configuredBranchRulesetName('release'),
          target: 'branch',
          enforcement: 'active',
          bypass_actors: [],
          conditions: null,
          rules: [],
        }),
      },
    }),
  })
})

test('main --fix exercises POST, PUT, failure paths, and configured branch remediation', async t => {
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-js', owner: 'example-org' }] }),
  )

  // 1) POST create both default-branch managed ruleset and configured branch ruleset, then re-sweep passes
  setupMainEnv(t, ['--fix'])
  let fixed = false
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === '-X' && args[2] === 'GET') {
        return { status: 0, stdout: '[]', stderr: '' }
      }
      if (args[0] === 'api' && args[1] === '-X' && args[2] === 'POST') {
        fixed = true
        return { status: 0, stdout: '{}', stderr: '' }
      }
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return {
          status: 0,
          stdout: canonicalManagedRulesetJson(42),
          stderr: '',
        }
      }
      return undefined
    },
  })
  const postRes = await main({
    read: async args => {
      const endpoint = args[1] ?? ''
      if (endpoint.endsWith('/branches?per_page=1')) {
        return '1'
      }
      if (endpoint === 'repos/example-org/vowen-js') {
        return 'main'
      }
      if (endpoint.endsWith('/contents/.config/repo/vowen.json')) {
        return Buffer.from(
          JSON.stringify({ github: { protectedBranches: ['release'] } }),
          'utf8',
        ).toString('base64')
      }
      if (endpoint.endsWith('/rules/branches/main')) {
        return JSON.stringify(
          fixed
            ? [...requiredRuleTypes(), RULE_PULL_REQUEST_POLICY]
            : [RULE_DELETION],
        )
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets') {
        return fixed
          ? JSON.stringify([
              { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
              {
                id: 99,
                name: configuredBranchRulesetName('release'),
                source_type: 'Repository',
              },
            ])
          : '[]'
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets/99') {
        return canonicalConfiguredBranchRulesetJson('release', 99)
      }
      return undefined
    },
  })
  assert.deepEqual(postRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(state.logs.some(l => l.includes(`${MANAGED_RULESET_NAME} created`)))

  // 2) PUT converge existing rulesets and cover PUT success + POST/PUT failures + unreadable listing in applyFix
  setupMainEnv(t, ['--fix'])
  let converged = false
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === '-X' && args[2] === 'GET') {
        return {
          status: 0,
          stdout: JSON.stringify([
            { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
            {
              id: 99,
              name: configuredBranchRulesetName('release'),
              source_type: 'Repository',
            },
          ]),
          stderr: '',
        }
      }
      if (args[0] === 'api' && args[1] === '-X' && args[2] === 'PUT') {
        converged = true
        return { status: 0, stdout: undefined, stderr: '' }
      }
      if (args[1] === 'repos/example-org/vowen-js/rulesets/42') {
        return {
          status: 0,
          stdout: converged
            ? canonicalManagedRulesetJson(42)
            : JSON.stringify({
                id: 42,
                name: MANAGED_RULESET_NAME,
                target: 'branch',
                enforcement: 'disabled',
                bypass_actors: [],
                conditions: {
                  ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] },
                },
                rules: [],
              }),
          stderr: '',
        }
      }
      return undefined
    },
  })
  const putRes = await main({
    read: async args => {
      const endpoint = args[1] ?? ''
      if (endpoint.endsWith('/branches?per_page=1')) {
        return '1'
      }
      if (endpoint === 'repos/example-org/vowen-js') {
        return 'main'
      }
      if (endpoint.endsWith('/contents/.config/repo/vowen.json')) {
        return Buffer.from(
          JSON.stringify({ github: { protectedBranches: ['release'] } }),
          'utf8',
        ).toString('base64')
      }
      if (endpoint.endsWith('/rules/branches/main')) {
        return JSON.stringify(
          converged ? [...requiredRuleTypes(), RULE_PULL_REQUEST_POLICY] : [],
        )
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets') {
        return JSON.stringify([
          { id: 42, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
          {
            id: 99,
            name: configuredBranchRulesetName('release'),
            source_type: 'Repository',
          },
        ])
      }
      if (endpoint === 'repos/example-org/vowen-js/rulesets/99') {
        return converged
          ? canonicalConfiguredBranchRulesetJson('release', 99)
          : JSON.stringify({
              id: 99,
              name: configuredBranchRulesetName('release'),
              target: 'branch',
              enforcement: 'disabled',
              bypass_actors: [],
              conditions: {
                ref_name: { include: ['refs/heads/release'], exclude: [] },
              },
              rules: [],
            })
      }
      return undefined
    },
  })
  assert.deepEqual(putRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(
    state.logs.some(l => l.includes(`${MANAGED_RULESET_NAME} converged`)),
  )

  // 3) applyFix failure paths: unreadable listing (404) for both branch and default-branch, plus failed POST and failed PUT
  for (const scenario of [
    'unreadable-listing',
    'post-fail',
    'put-fail',
  ] as const) {
    setupMainEnv(t, ['--fix'])
    state.spawnSync = baseSpawnSyncHandler({
      custom: (_cmd, args) => {
        if (args[0] === 'api' && args[1] === '-X' && args[2] === 'GET') {
          if (scenario === 'unreadable-listing') {
            return {
              status: 1,
              stdout: '',
              stderr: 'gh: Not Found (HTTP 404)',
            }
          }
          return {
            status: 0,
            stdout:
              scenario === 'post-fail'
                ? '[]'
                : JSON.stringify([
                    {
                      id: 42,
                      name: MANAGED_RULESET_NAME,
                      source_type: 'Repository',
                    },
                  ]),
            stderr: '',
          }
        }
        if (
          args[0] === 'api' &&
          args[1] === '-X' &&
          (args[2] === 'POST' || args[2] === 'PUT')
        ) {
          return { status: 1, stdout: '', stderr: 'write failed' }
        }
        return undefined
      },
    })
    const failRes = await main({
      read: makeRepoReader({
        repoSettingsJson: JSON.stringify({
          github: { protectedBranches: ['release'] },
        }),
        effectiveRules: '[]',
        rulesetsListing: '[]',
      }),
    })
    assert.equal(failRes.exitCode, 1)
    if (scenario === 'unreadable-listing') {
      assert.ok(
        state.warns.some(w =>
          w.includes('NOT fixed — ruleset list unreadable'),
        ),
      )
    } else if (scenario === 'post-fail') {
      assert.ok(
        state.warns.some(w =>
          w.includes(`POST of ${MANAGED_RULESET_NAME} failed`),
        ),
      )
    } else {
      assert.ok(
        state.warns.some(w =>
          w.includes(`PUT of ${MANAGED_RULESET_NAME} failed`),
        ),
      )
    }
  }
})
