import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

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

const STATE_SYMBOL = Symbol.for('vowen.test.releaseTagsAreImmutable.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-tags-immutable-'),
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
const sym = Symbol.for('vowen.test.releaseTagsAreImmutable.state')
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
const sym = Symbol.for('vowen.test.releaseTagsAreImmutable.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.releaseTagsAreImmutable.state')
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
const sym = Symbol.for('vowen.test.releaseTagsAreImmutable.state')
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
      parent.endsWith('/.vowen/scripts/check/release-tags-are-immutable.mts')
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
  await import('../../../../.vowen/scripts/check/release-tags-are-immutable.mts')
const { REPOSITORY_ADMIN_BYPASS } =
  await import('../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts')

const {
  ADMIN_BYPASS_RULE,
  ALL_REFS_INCLUDE,
  MANAGED_RULESET_NAME,
  REQUIRED_TAG_RULES,
  RULE_DELETION,
  RULE_NON_FAST_FORWARD,
  RULE_UPDATE,
  VERSION_TAG_INCLUDE,
  includeCoversVersionTags,
  main,
  parseManagedRulesetId,
  parseRulesetDetail,
  parseTagRulesetIds,
  planFixes,
  readRulesetBypassActors,
  readRulesetRefIncludes,
  readRulesetRuleTypes,
  reportTagRulesetFindings,
  rulesetPayload,
  tagAdminBypassFinding,
  tagRuleFindings,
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
  process.argv = ['node', 'release-tags-are-immutable.mts', ...argv]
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

function canonicalTagRulesetJson(id = 42): string {
  return JSON.stringify({
    id,
    name: MANAGED_RULESET_NAME,
    target: 'tag',
    enforcement: 'active',
    bypass_actors: [REPOSITORY_ADMIN_BYPASS],
    conditions: { ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] } },
    rules: [
      { type: RULE_DELETION },
      { type: RULE_NON_FAST_FORWARD },
      { type: RULE_UPDATE },
    ],
  })
}

function baseSpawnSyncHandler(
  overrides: {
    authStatus?: number
    custom?: (
      command: string,
      args: readonly string[],
      options?: Record<string, unknown>,
    ) => MockSpawnSyncResult | undefined
    permissions?: { admin: boolean; push: boolean; pull: boolean }
  } = {},
): (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => MockSpawnSyncResult {
  const perms = overrides.permissions ?? {
    admin: true,
    push: true,
    pull: true,
  }
  return (command, args, options) => {
    if (overrides.custom) {
      const customRes = overrides.custom(command, args, options)
      if (customRes !== undefined) {
        return customRes
      }
    }
    if (command === 'git' && args.includes('remote.origin.url')) {
      return {
        status: 0,
        stdout: 'https://github.com/example-org/vowen.git\n',
        stderr: '',
      }
    }
    if (command === 'gh' && args[0] === 'auth' && args[1] === 'status') {
      return { status: overrides.authStatus ?? 0, stdout: '', stderr: '' }
    }
    if (command === 'gh' && args[0] === 'api' && args[1] === 'user') {
      return {
        status: 0,
        stdout: JSON.stringify({ type: 'User', login: 'dev-user' }),
        stderr: '',
      }
    }
    if (command === 'gh' && args[0] === 'api' && args[1] === '--include') {
      return {
        status: 0,
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({ permissions: perms })}`,
        stderr: '',
      }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
}

test('entrypoint guard captures SCRIPT_META and invokes main via runMain', () => {
  assert.equal(state.runMainCalls.length, 1)
  const call = state.runMainCalls[0]!
  assert.equal(
    call.meta.describe,
    'audit that vowen member version tags cannot be moved or deleted',
  )
  assert.match(call.meta.help, /--require-readable/)
  assert.match(call.meta.help, /--fix/)
  assert.equal(call.meta.json, 'result')
  assert.equal(typeof call.fn, 'function')
})

test('parseTagRulesetIds parses valid tag ids, skips non-tags, and rejects malformed inputs', () => {
  assert.equal(parseTagRulesetIds('{bad'), undefined)
  assert.equal(parseTagRulesetIds('{}'), undefined)
  assert.equal(parseTagRulesetIds('null'), undefined)
  assert.deepEqual(
    parseTagRulesetIds(
      JSON.stringify([
        null,
        { id: 1, target: 'branch' },
        { id: 7, target: 'tag' },
        { id: 12, target: 'tag' },
      ]),
    ),
    [7, 12],
  )
  assert.equal(
    parseTagRulesetIds(JSON.stringify([{ id: 'bad', target: 'tag' }])),
    undefined,
  )
})

test('readRulesetBypassActors, readRulesetRefIncludes, and readRulesetRuleTypes parse shapes safely', () => {
  assert.equal(readRulesetBypassActors(undefined), undefined)
  assert.equal(readRulesetBypassActors({}), undefined)
  assert.deepEqual(readRulesetBypassActors([]), [])
  assert.deepEqual(readRulesetBypassActors([REPOSITORY_ADMIN_BYPASS]), [
    REPOSITORY_ADMIN_BYPASS,
  ])
  assert.equal(
    readRulesetBypassActors([
      REPOSITORY_ADMIN_BYPASS,
      { actor_id: '5', actor_type: 'RepositoryRole', bypass_mode: 'always' },
    ]),
    undefined,
  )
  assert.equal(readRulesetBypassActors([null]), undefined)

  assert.deepEqual(readRulesetRefIncludes(undefined), [])
  assert.deepEqual(
    readRulesetRefIncludes({ ref_name: { include: 'nope' } }),
    [],
  )
  assert.deepEqual(
    readRulesetRefIncludes({
      ref_name: { include: [VERSION_TAG_INCLUDE, 42, ALL_REFS_INCLUDE, null] },
    }),
    [VERSION_TAG_INCLUDE, ALL_REFS_INCLUDE],
  )

  assert.deepEqual(readRulesetRuleTypes(undefined), [])
  assert.deepEqual(readRulesetRuleTypes('nope'), [])
  assert.deepEqual(
    readRulesetRuleTypes([
      null,
      { type: RULE_DELETION },
      { type: 123 },
      { type: RULE_UPDATE },
    ]),
    [RULE_DELETION, RULE_UPDATE],
  )
})

test('parseRulesetDetail parses valid rulesets and rejects malformed payloads', () => {
  assert.equal(parseRulesetDetail('{bad'), undefined)
  assert.equal(parseRulesetDetail('null'), undefined)
  assert.equal(parseRulesetDetail('[]'), undefined)
  assert.equal(parseRulesetDetail('"str"'), undefined)
  assert.equal(parseRulesetDetail(JSON.stringify({ target: 'tag' })), undefined)
  assert.equal(
    parseRulesetDetail(JSON.stringify({ enforcement: 'active' })),
    undefined,
  )

  assert.deepEqual(
    parseRulesetDetail(
      JSON.stringify({
        target: 'tag',
        enforcement: 'active',
        name: 123,
      }),
    ),
    {
      target: 'tag',
      enforcement: 'active',
      include: [],
      ruleTypes: [],
      name: '',
      bypassActors: undefined,
    },
  )

  const parsed = parseRulesetDetail(canonicalTagRulesetJson(11))
  assert.deepEqual(parsed, {
    target: 'tag',
    enforcement: 'active',
    include: [VERSION_TAG_INCLUDE],
    ruleTypes: [RULE_DELETION, RULE_NON_FAST_FORWARD, RULE_UPDATE],
    name: MANAGED_RULESET_NAME,
    bypassActors: [REPOSITORY_ADMIN_BYPASS],
  })
})

test('includeCoversVersionTags matches literal pattern or ~ALL only', () => {
  assert.equal(includeCoversVersionTags([VERSION_TAG_INCLUDE]), true)
  assert.equal(includeCoversVersionTags([ALL_REFS_INCLUDE]), true)
  assert.equal(includeCoversVersionTags(['refs/tags/*']), false)
  assert.equal(includeCoversVersionTags([]), false)
})

test('tagRuleFindings picks best qualifying ruleset and reports missing sorted rules', () => {
  const repo = { owner: 'example-org', name: 'pkg-a' }
  assert.deepEqual(tagRuleFindings(repo, undefined), [])

  // Non-qualifying rulesets are ignored (wrong target, disabled, non-covering include)
  const findings = tagRuleFindings(repo, [
    {
      target: 'branch',
      enforcement: 'active',
      include: [ALL_REFS_INCLUDE],
      ruleTypes: [...REQUIRED_TAG_RULES],
      name: 'branch-rs',
      bypassActors: [],
    },
    {
      target: 'tag',
      enforcement: 'disabled',
      include: [VERSION_TAG_INCLUDE],
      ruleTypes: [...REQUIRED_TAG_RULES],
      name: 'disabled-rs',
      bypassActors: [],
    },
    {
      target: 'tag',
      enforcement: 'active',
      include: ['refs/tags/*'],
      ruleTypes: [...REQUIRED_TAG_RULES],
      name: 'broad-glob-rs',
      bypassActors: [],
    },
    {
      target: 'tag',
      enforcement: 'active',
      include: [VERSION_TAG_INCLUDE],
      ruleTypes: [RULE_UPDATE],
      name: 'partial-1',
      bypassActors: [],
    },
    {
      target: 'tag',
      enforcement: 'active',
      include: [ALL_REFS_INCLUDE],
      ruleTypes: [RULE_DELETION, RULE_UPDATE],
      name: 'partial-2',
      bypassActors: [],
    },
  ])
  assert.deepEqual(findings, [
    { owner: 'example-org', repo: 'pkg-a', rule: RULE_NON_FAST_FORWARD },
  ])

  // Multiple partial rulesets never union; picking partial-1 vs equal count leaves missing sorted
  const allMissing = tagRuleFindings(repo, [])
  assert.deepEqual(
    allMissing.map(f => f.rule),
    [RULE_DELETION, RULE_NON_FAST_FORWARD, RULE_UPDATE],
  )

  // Full coverage passes
  assert.deepEqual(
    tagRuleFindings(repo, [
      {
        target: 'tag',
        enforcement: 'active',
        include: [VERSION_TAG_INCLUDE],
        ruleTypes: [...REQUIRED_TAG_RULES],
        name: MANAGED_RULESET_NAME,
        bypassActors: [REPOSITORY_ADMIN_BYPASS],
      },
    ]),
    [],
  )
})

test('tagAdminBypassFinding judges managed ruleset bypass actors', () => {
  const repo = { owner: 'example-org', name: 'pkg-a' }
  assert.equal(tagAdminBypassFinding(repo, undefined), undefined)
  assert.equal(tagAdminBypassFinding(repo, []), undefined)
  assert.equal(
    tagAdminBypassFinding(repo, [
      {
        target: 'tag',
        enforcement: 'active',
        include: [VERSION_TAG_INCLUDE],
        ruleTypes: [...REQUIRED_TAG_RULES],
        name: MANAGED_RULESET_NAME,
        bypassActors: undefined,
      },
    ]),
    undefined,
  )
  assert.equal(
    tagAdminBypassFinding(repo, [
      {
        target: 'tag',
        enforcement: 'active',
        include: [VERSION_TAG_INCLUDE],
        ruleTypes: [...REQUIRED_TAG_RULES],
        name: MANAGED_RULESET_NAME,
        bypassActors: [REPOSITORY_ADMIN_BYPASS],
      },
    ]),
    undefined,
  )
  assert.deepEqual(
    tagAdminBypassFinding(repo, [
      {
        target: 'tag',
        enforcement: 'active',
        include: [VERSION_TAG_INCLUDE],
        ruleTypes: [...REQUIRED_TAG_RULES],
        name: MANAGED_RULESET_NAME,
        bypassActors: [
          REPOSITORY_ADMIN_BYPASS,
          { actor_id: 9, actor_type: 'Team', bypass_mode: 'always' },
        ],
      },
    ]),
    { owner: 'example-org', repo: 'pkg-a', rule: ADMIN_BYPASS_RULE },
  )
  assert.deepEqual(
    tagAdminBypassFinding(repo, [
      {
        target: 'tag',
        enforcement: 'active',
        include: [VERSION_TAG_INCLUDE],
        ruleTypes: [...REQUIRED_TAG_RULES],
        name: MANAGED_RULESET_NAME,
        bypassActors: [],
      },
    ]),
    { owner: 'example-org', repo: 'pkg-a', rule: ADMIN_BYPASS_RULE },
  )
})

test('planFixes deduplicates per owner/repo and rulesetPayload returns canonical shape', () => {
  assert.deepEqual(
    planFixes([
      { owner: 'example-org', repo: 'a', rule: RULE_DELETION },
      { owner: 'example-org', repo: 'a', rule: RULE_UPDATE },
      { owner: 'other-org', repo: 'a', rule: ADMIN_BYPASS_RULE },
    ]),
    [
      { owner: 'example-org', repo: 'a' },
      { owner: 'other-org', repo: 'a' },
    ],
  )

  assert.deepEqual(rulesetPayload(), {
    name: MANAGED_RULESET_NAME,
    target: 'tag',
    enforcement: 'active',
    bypass_actors: [REPOSITORY_ADMIN_BYPASS],
    conditions: {
      ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
    },
    rules: [
      { type: RULE_DELETION },
      { type: RULE_NON_FAST_FORWARD },
      { type: RULE_UPDATE },
    ],
  })
})

test('parseManagedRulesetId handles invalid JSON, non-Repository sources, and matches', () => {
  assert.equal(parseManagedRulesetId('{bad'), undefined)
  assert.equal(parseManagedRulesetId('{}'), undefined)
  assert.equal(
    parseManagedRulesetId(
      JSON.stringify([
        null,
        { id: 1, name: MANAGED_RULESET_NAME, source_type: 'Organization' },
        { id: '2', name: MANAGED_RULESET_NAME, source_type: 'Repository' },
        { id: 3, name: 'other', source_type: 'Repository' },
      ]),
    ),
    'absent',
  )
  assert.equal(
    parseManagedRulesetId(
      JSON.stringify([
        { id: 99, name: MANAGED_RULESET_NAME, source_type: 'Repository' },
      ]),
    ),
    99,
  )
})

test('reportTagRulesetFindings formats all finding rules and sets strict exitCode', t => {
  setupMainEnv(t)
  reportTagRulesetFindings([])
  assert.equal(state.warns.length, 0)
  assert.equal(process.exitCode, undefined)

  reportTagRulesetFindings([
    { owner: 'example-org', repo: 'r1', rule: RULE_DELETION },
    { owner: 'example-org', repo: 'r2', rule: RULE_UPDATE },
    { owner: 'example-org', repo: 'r3', rule: ADMIN_BYPASS_RULE },
    { owner: 'example-org', repo: 'r4', rule: RULE_NON_FAST_FORWARD },
  ])
  assert.equal(process.exitCode, 1)
  assert.equal(state.warns.length, 5)
  assert.match(state.warns[0]!, /4 rule finding\(s\)/)
  assert.match(state.warns[1]!, /r1:.*deletion/)
  assert.match(state.warns[2]!, /r2:.*update/)
  assert.match(state.warns[3]!, /r3:.*Repository admin/)
  assert.match(state.warns[4]!, /r4:.*non_fast_forward/)
})

test('main handles missing roster, unauthenticated gh, invalid roster JSON, and unmatched --repo', async t => {
  // 1) Missing roster without --require-readable
  removeRoster()
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler()
  assert.deepEqual(await main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })

  // 2) Missing roster with --require-readable
  setupMainEnv(t, ['--require-readable'])
  assert.deepEqual(await main(), {
    exitCode: 1,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'drift' },
  })

  // 3) Unauthenticated gh without and with --require-readable
  writeRoster(
    JSON.stringify({ repos: [{ name: 'pkg-a', owner: 'example-org' }] }),
  )
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler({ authStatus: 1 })
  assert.deepEqual(await main(), {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })

  setupMainEnv(t, ['--require-readable'])
  assert.deepEqual(await main(), {
    exitCode: 1,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'drift' },
  })

  // 4) Unreadable/invalid roster JSON without and with --require-readable
  writeRoster('{not-json')
  setupMainEnv(t)
  state.spawnSync = baseSpawnSyncHandler()
  const invalidNoReq = await main()
  assert.equal(invalidNoReq.exitCode, 0)
  assert.ok(
    state.warns.some(w => w.includes('could not read vowen-repos.json')),
  )

  setupMainEnv(t, ['--require-readable'])
  const invalidReq = await main()
  assert.equal(invalidReq.exitCode, 1)

  // 5) Unmatched --repo selector
  writeRoster(
    JSON.stringify({ repos: [{ name: 'pkg-a', owner: 'example-org' }] }),
  )
  setupMainEnv(t, ['--repo', 'missing-repo'])
  const unmatchedRes = await main()
  assert.equal(unmatchedRes.exitCode, 1)
  assert.ok(state.fails.some(f => f.includes('missing-repo')))
})

test('main read-only audit sweeps concurrently, checks details, and handles unreadable and error cases', async t => {
  // 5 repos to exercise concurrency pool (> 3 workers) + varied outcomes
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'ok-repo', owner: 'example-org' },
        { name: 'drift-repo', owner: 'example-org' },
        { name: 'bypass-drift', owner: 'example-org' },
        { name: 'unreadable-listing', owner: 'example-org' },
        { name: 'unreadable-detail', owner: 'example-org' },
        { name: 'missing-bypass', owner: 'example-org' },
      ],
    }),
  )

  setupMainEnv(t, ['--require-readable'])
  state.spawnSync = baseSpawnSyncHandler()
  state.spawn = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint === 'repos/example-org/ok-repo/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 1, target: 'tag' }]),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/ok-repo/rulesets/1') {
      return { code: 0, stdout: canonicalTagRulesetJson(1), stderr: '' }
    }
    if (endpoint === 'repos/example-org/drift-repo/rulesets') {
      return { code: 0, stdout: '[]', stderr: '' }
    }
    if (endpoint === 'repos/example-org/bypass-drift/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 4, target: 'tag' }]),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/bypass-drift/rulesets/4') {
      return {
        code: 0,
        stdout: JSON.stringify({
          id: 4,
          name: MANAGED_RULESET_NAME,
          target: 'tag',
          enforcement: 'active',
          bypass_actors: [],
          conditions: {
            ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
          },
          rules: [
            { type: RULE_DELETION },
            { type: RULE_NON_FAST_FORWARD },
            { type: RULE_UPDATE },
          ],
        }),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/unreadable-listing/rulesets') {
      return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
    }
    if (endpoint === 'repos/example-org/unreadable-detail/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 2, target: 'tag' }]),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/unreadable-detail/rulesets/2') {
      return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
    }
    if (endpoint === 'repos/example-org/missing-bypass/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 3, target: 'tag' }]),
        stderr: '',
      }
    }
    if (endpoint === 'repos/example-org/missing-bypass/rulesets/3') {
      return {
        code: 0,
        stdout: JSON.stringify({
          id: 3,
          name: MANAGED_RULESET_NAME,
          target: 'tag',
          enforcement: 'active',
          conditions: {
            ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
          },
          rules: [
            { type: RULE_DELETION },
            { type: RULE_NON_FAST_FORWARD },
            { type: RULE_UPDATE },
          ],
        }),
        stderr: '',
      }
    }
    return { code: 0, stdout: '', stderr: '' }
  }

  const res = await main()
  assert.equal(res.exitCode, 1)
  assert.ok(
    state.warns.some(w =>
      w.includes('example-org/unreadable-listing ruleset visibility unknown'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('example-org/unreadable-detail ruleset visibility unknown'),
    ),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes('example-org/missing-bypass ruleset visibility unknown'),
    ),
  )
  assert.ok(
    state.warns.some(w => w.includes('drift-repo: no active tag ruleset')),
  )
  assert.ok(
    state.warns.some(w =>
      w.includes(
        `bypass-drift: ${MANAGED_RULESET_NAME} must allow only Repository admin`,
      ),
    ),
  )

  // Clean passing sweep on single repo
  writeRoster(
    JSON.stringify({ repos: [{ name: 'ok-repo', owner: 'example-org' }] }),
  )
  setupMainEnv(t)
  const cleanRes = await main()
  assert.deepEqual(cleanRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })

  // Unreadable-only without --require-readable skips reportTagRulesetFindings and exits 0
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'missing-bypass', owner: 'example-org' }],
    }),
  )
  setupMainEnv(t)
  const skippedRes = await main()
  assert.deepEqual(skippedRes, {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })
  assert.equal(state.warns.length, 0)

  // Malformed listing JSON in ghTagRulesetDetails throws and propagates earliest worker error
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'bad-listing', owner: 'example-org' },
        { name: 'bad-detail', owner: 'example-org' },
      ],
    }),
  )
  setupMainEnv(t)
  state.spawn = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint === 'repos/example-org/bad-listing/rulesets') {
      return { code: 0, stdout: '{bad', stderr: '' }
    }
    if (endpoint === 'repos/example-org/bad-detail/rulesets') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 5, target: 'tag' }]),
        stderr: '',
      }
    }
    return { code: 0, stdout: '{bad', stderr: '' }
  }
  await assert.rejects(() => main(), /GitHub settings response is invalid/)

  // Malformed detail JSON in ghTagRulesetDetails also rejects
  writeRoster(
    JSON.stringify({ repos: [{ name: 'bad-detail', owner: 'example-org' }] }),
  )
  setupMainEnv(t)
  await assert.rejects(() => main(), /GitHub settings response is invalid/)
})

test('main --fix exercises POST, PUT, failure paths, unreadable filtering, and sync sweep errors', async t => {
  writeRoster(
    JSON.stringify({ repos: [{ name: 'pkg-a', owner: 'example-org' }] }),
  )

  // 1) POST create when managed ruleset is absent, then re-sweep passes
  setupMainEnv(t, ['--fix'])
  let created = false
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === 'repos/example-org/pkg-a/rulesets') {
        return {
          status: 0,
          stdout: created
            ? JSON.stringify([
                {
                  id: 42,
                  target: 'tag',
                  name: MANAGED_RULESET_NAME,
                  source_type: 'Repository',
                },
              ])
            : '[]',
          stderr: '',
        }
      }
      if (
        args[0] === 'api' &&
        args[1] === '-X' &&
        args[2] === 'POST' &&
        args[3] === 'repos/example-org/pkg-a/rulesets'
      ) {
        created = true
        return { status: 0, stdout: '{}', stderr: '' }
      }
      if (
        args[0] === 'api' &&
        args[1] === 'repos/example-org/pkg-a/rulesets/42'
      ) {
        return { status: 0, stdout: canonicalTagRulesetJson(42), stderr: '' }
      }
      return undefined
    },
  })
  assert.deepEqual(await main(), {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(state.logs.some(l => l.includes(`${MANAGED_RULESET_NAME} created`)))

  // 2) PUT converge when managed ruleset exists with missing rule & extra bypass actor
  setupMainEnv(t, ['--fix'])
  let converged = false
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === 'repos/example-org/pkg-a/rulesets') {
        return {
          status: 0,
          stdout: JSON.stringify([
            {
              id: 42,
              target: 'tag',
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
        args[2] === 'PUT' &&
        args[3] === 'repos/example-org/pkg-a/rulesets/42'
      ) {
        converged = true
        return { status: 0, stdout: undefined, stderr: '' }
      }
      if (
        args[0] === 'api' &&
        args[1] === 'repos/example-org/pkg-a/rulesets/42'
      ) {
        return {
          status: 0,
          stdout: converged
            ? canonicalTagRulesetJson(42)
            : JSON.stringify({
                id: 42,
                name: MANAGED_RULESET_NAME,
                target: 'tag',
                enforcement: 'active',
                bypass_actors: [],
                conditions: {
                  ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
                },
                rules: [{ type: RULE_DELETION }],
              }),
          stderr: '',
        }
      }
      return undefined
    },
  })
  assert.deepEqual(await main(), {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(
    state.logs.some(l => l.includes(`${MANAGED_RULESET_NAME} converged`)),
  )

  // 3) applyFix failure branches: unreadable listing (404), POST failed, PUT failed
  for (const scenario of [
    'unreadable-listing',
    'post-fail',
    'put-fail',
  ] as const) {
    setupMainEnv(t, ['--fix'])
    let listCalls = 0
    state.spawnSync = baseSpawnSyncHandler({
      custom: (_cmd, args) => {
        if (
          args[0] === 'api' &&
          args[1] === 'repos/example-org/pkg-a/rulesets'
        ) {
          listCalls += 1
          const jq = args[3] ?? ''
          if (jq.includes('source_type')) {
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
          return { status: 0, stdout: '[]', stderr: '' }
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
    const res = await main()
    assert.equal(res.exitCode, 1)
    assert.ok(listCalls >= 2)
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

  // 4) sweepSync unreadable listing and unreadable detail + unreadable repo with partial rules filtered out of fixableFindings
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'unreadable-list', owner: 'example-org' },
        { name: 'unreadable-detail', owner: 'example-org' },
        { name: 'partial-unreadable-bypass', owner: 'example-org' },
      ],
    }),
  )
  setupMainEnv(t, ['--fix', '--require-readable'])
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      const endpoint = args[1] ?? ''
      if (endpoint === 'repos/example-org/unreadable-list/rulesets') {
        return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
      }
      if (endpoint === 'repos/example-org/unreadable-detail/rulesets') {
        return {
          status: 0,
          stdout: JSON.stringify([{ id: 7, target: 'tag' }]),
          stderr: '',
        }
      }
      if (endpoint === 'repos/example-org/unreadable-detail/rulesets/7') {
        return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
      }
      if (endpoint === 'repos/example-org/partial-unreadable-bypass/rulesets') {
        return {
          status: 0,
          stdout: JSON.stringify([{ id: 8, target: 'tag' }]),
          stderr: '',
        }
      }
      if (
        endpoint === 'repos/example-org/partial-unreadable-bypass/rulesets/8'
      ) {
        return {
          status: 0,
          stdout: JSON.stringify({
            id: 8,
            name: MANAGED_RULESET_NAME,
            target: 'tag',
            enforcement: 'active',
            conditions: {
              ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
            },
            rules: [{ type: RULE_DELETION }],
          }),
          stderr: '',
        }
      }
      return undefined
    },
  })
  const partialRes = await main()
  assert.equal(partialRes.exitCode, 1)
  assert.ok(!state.logs.some(l => l.includes('applying the law')))

  // 5) sweepSync malformed listing & malformed detail JSON throw
  writeRoster(
    JSON.stringify({ repos: [{ name: 'pkg-a', owner: 'example-org' }] }),
  )
  setupMainEnv(t, ['--fix'])
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === 'repos/example-org/pkg-a/rulesets') {
        return { status: 0, stdout: '{bad', stderr: '' }
      }
      return undefined
    },
  })
  await assert.rejects(() => main(), /GitHub settings response is invalid/)

  setupMainEnv(t, ['--fix'])
  state.spawnSync = baseSpawnSyncHandler({
    custom: (_cmd, args) => {
      if (args[0] === 'api' && args[1] === 'repos/example-org/pkg-a/rulesets') {
        return {
          status: 0,
          stdout: JSON.stringify([{ id: 42, target: 'tag' }]),
          stderr: '',
        }
      }
      if (
        args[0] === 'api' &&
        args[1] === 'repos/example-org/pkg-a/rulesets/42'
      ) {
        return { status: 0, stdout: '{bad', stderr: '' }
      }
      return undefined
    },
  })
  await assert.rejects(() => main(), /GitHub settings response is invalid/)
})
