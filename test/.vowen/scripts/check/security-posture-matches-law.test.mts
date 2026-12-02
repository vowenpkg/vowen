import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

import { CANONICAL_DEPENDABOT_YML } from '../../../../.vowen/scripts/prose/security-posture-law.mts'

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
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    input?: unknown
  }>
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnResult
  warns: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.securityPostureMatchesLaw.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-security-posture-'),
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
  spawnCalls: [],
  spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
  warns: [],
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.securityPostureMatchesLaw.state')
export function spawnSync(command, args, options) {
  const st = globalThis[sym]
  st.spawnCalls.push({ command, args, input: options?.input })
  return st.spawnSync(command, args, options)
}
export function spawn() {
  throw new Error('Unexpected async spawn in test')
}
export function execFile(command, args, options, callback) {
  const cb = typeof options === 'function' ? options : callback
  const opts = typeof options === 'function' ? undefined : options
  const st = globalThis[sym]
  st.spawnCalls.push({ command, args, input: opts?.input })
  const res = st.spawnSync(command, args, opts)
  const err = res.status === 0
    ? null
    : Object.assign(new Error('mock execFile failure'), { code: res.status })
  queueMicrotask(() => cb(err, res.stdout ?? '', res.stderr ?? ''))
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.securityPostureMatchesLaw.state')
export const REPO_ROOT = globalThis[sym].repoRoot
export const OWNS_RELOCATED_TESTS = true
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.securityPostureMatchesLaw.state')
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
const sym = Symbol.for('vowen.test.securityPostureMatchesLaw.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const CHILD_PROCESS_PARENTS = [
  '/.vowen/scripts/check/security-posture-matches-law.mts',
  '/.vowen/scripts/process/child-process.mts',
  '/.vowen/scripts/security/posture-gh-read.mts',
]

const MAIN_SPECIFIERS: Readonly<Record<string, string>> = {
  '../paths.mts': pathsMockUrl,
  '../process/script-output.mts': scriptOutputMockUrl,
  '../process/is-main-module.mts': isMainMockUrl,
  '../process/main/run.mts': runMainMockUrl,
}

function resolveMockUrl(specifier: string, parent: string): string | undefined {
  if (
    specifier === 'node:child_process' &&
    CHILD_PROCESS_PARENTS.some(suffix => parent.endsWith(suffix))
  ) {
    return childProcessMockUrl
  }
  if (
    parent.endsWith('/.vowen/scripts/check/security-posture-matches-law.mts')
  ) {
    return MAIN_SPECIFIERS[specifier]
  }
  if (
    specifier === '../paths.mts' &&
    (parent.endsWith('/.vowen/scripts/checks/local-settings.mts') ||
      parent.endsWith('/.vowen/scripts/lint-github-settings/detect.mts'))
  ) {
    return pathsMockUrl
  }
  if (
    specifier === '../process/script-output.mts' &&
    parent.endsWith('/.vowen/scripts/checks/local-settings.mts')
  ) {
    return scriptOutputMockUrl
  }
  return undefined
}

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const mockUrl = resolveMockUrl(specifier, context.parentURL ?? '')
    return mockUrl
      ? { shortCircuit: true, url: mockUrl }
      : nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/security-posture-matches-law.mts')

const {
  defaultSetupPayload,
  isNoOpFix,
  main,
  planRepoFix,
  secretScanningPayload,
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
  process.argv = ['node', 'security-posture-matches-law.mts', ...argv]
  process.exitCode = undefined
  state.fails = []
  state.logs = []
  state.spawnCalls = []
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

function base64Content(text: string): string {
  return JSON.stringify({
    content: Buffer.from(text, 'utf8').toString('base64'),
    encoding: 'base64',
  })
}

interface RepoApiSpec {
  automatedSecurityFixes?: MockSpawnResult | undefined
  codeScanningPatch?: MockSpawnResult | undefined
  defaultSetup?: MockSpawnResult | undefined
  dependabotDelete?: MockSpawnResult | undefined
  dependabotYml?: MockSpawnResult | undefined
  languages?: MockSpawnResult | undefined
  permissions?: { admin?: boolean; push?: boolean; pull?: boolean } | undefined
  repoGet?: MockSpawnResult | undefined
  repoPatch?: MockSpawnResult | undefined
  scanCodeqlYml?: MockSpawnResult | undefined
  secretScanning?: 'enabled' | 'disabled' | null | undefined
  visibility?: string | undefined
  vulnerabilityAlertsGet?: MockSpawnResult | undefined
  vulnerabilityAlertsPut?: MockSpawnResult | undefined
}

function buildSecurityAndAnalysis(
  secretScanning: RepoApiSpec['secretScanning'],
): Record<string, { status: string }> | null {
  if (secretScanning === null) {
    return null
  }
  const status = secretScanning === 'disabled' ? 'disabled' : 'enabled'
  return {
    secret_scanning: { status },
    secret_scanning_push_protection: { status },
  }
}

function handleRepoMetadataGet(spec: RepoApiSpec): MockSpawnResult {
  if (spec.repoGet) {
    return spec.repoGet
  }
  const visibility = 'visibility' in spec ? spec.visibility : 'public'
  return {
    status: 0,
    stdout: JSON.stringify({
      default_branch: 'main',
      security_and_analysis: buildSecurityAndAnalysis(spec.secretScanning),
      ...(visibility === undefined ? {} : { visibility }),
    }),
    stderr: '',
  }
}

function handleApiMutation(
  method: string,
  endpoint: string,
  specs: Record<string, RepoApiSpec>,
): MockSpawnResult | undefined {
  const parts = endpoint.split('/')
  const spec = specs[parts[2] ?? ''] ?? {}
  if (method === 'PATCH' && endpoint.endsWith('/code-scanning/default-setup')) {
    return spec.codeScanningPatch ?? { status: 0, stdout: '{}', stderr: '' }
  }
  if (method === 'PUT' && endpoint.endsWith('/vulnerability-alerts')) {
    return spec.vulnerabilityAlertsPut ?? { status: 0, stdout: '', stderr: '' }
  }
  if (method === 'DELETE' && endpoint.endsWith('/automated-security-fixes')) {
    return spec.dependabotDelete ?? { status: 0, stdout: '', stderr: '' }
  }
  if (method === 'PATCH' && parts.length === 3) {
    return spec.repoPatch ?? { status: 0, stdout: '{}', stderr: '' }
  }
  return undefined
}

const GET_ENDPOINT_DEFAULTS: ReadonlyArray<
  readonly [
    suffix: string,
    key: keyof RepoApiSpec,
    fallback: () => MockSpawnResult,
  ]
> = [
  [
    '/languages',
    'languages',
    () => ({
      status: 0,
      stdout: JSON.stringify({ TypeScript: 1200 }),
      stderr: '',
    }),
  ],
  [
    '/automated-security-fixes',
    'automatedSecurityFixes',
    () => ({
      status: 0,
      stdout: JSON.stringify({ enabled: false, paused: false }),
      stderr: '',
    }),
  ],
  [
    '/code-scanning/default-setup',
    'defaultSetup',
    () => ({
      status: 0,
      stdout: JSON.stringify({
        languages: ['actions', 'javascript-typescript'],
        query_suite: 'default',
        state: 'configured',
      }),
      stderr: '',
    }),
  ],
  [
    '/contents/.github/dependabot.yml',
    'dependabotYml',
    () => ({
      status: 0,
      stdout: base64Content(CANONICAL_DEPENDABOT_YML),
      stderr: '',
    }),
  ],
  [
    '/contents/.github/workflows/scan-codeql.yml',
    'scanCodeqlYml',
    () => ({
      status: 1,
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)',
    }),
  ],
  [
    '/vulnerability-alerts',
    'vulnerabilityAlertsGet',
    () => ({ status: 0, stdout: '', stderr: '' }),
  ],
]

function handleApiGet(
  endpoint: string,
  specs: Record<string, RepoApiSpec>,
): MockSpawnResult | undefined {
  const parts = endpoint.split('/')
  const spec = specs[parts[2] ?? ''] ?? {}
  if (parts.length === 3) {
    return handleRepoMetadataGet(spec)
  }
  for (const [suffix, key, fallback] of GET_ENDPOINT_DEFAULTS) {
    if (endpoint.endsWith(suffix)) {
      return (spec[key] as MockSpawnResult | undefined) ?? fallback()
    }
  }
  return undefined
}

function handleGhApi(
  args: readonly string[],
  specs: Record<string, RepoApiSpec>,
): MockSpawnResult | undefined {
  if (args[1] === 'user') {
    return {
      status: 0,
      stdout: JSON.stringify({ type: 'User', login: 'alice' }),
      stderr: '',
    }
  }
  if (args[1] === '--include') {
    const repoName = (args[2] ?? '').split('/').at(-1) ?? ''
    const permissions = specs[repoName]?.permissions ?? {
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
  if (args[1] === '-X') {
    return handleApiMutation(args[2] ?? '', args[3] ?? '', specs)
  }
  if (args.length === 2) {
    return handleApiGet(args[1] ?? '', specs)
  }
  return undefined
}

function makeSpawnHandler(specs: Record<string, RepoApiSpec> = {}) {
  return (command: string, args: readonly string[]): MockSpawnResult => {
    if (command === 'git') {
      return {
        status: 0,
        stdout: 'git@github.com:example-org/vowen.git\n',
        stderr: '',
      }
    }
    assert.equal(command, 'gh')
    const result = args[0] === 'api' ? handleGhApi(args, specs) : undefined
    if (result) {
      return result
    }
    throw new Error(`Unexpected spawnSync call: ${command} ${args.join(' ')}`)
  }
}

test('defaultSetupPayload and secretScanningPayload return canonical payloads', () => {
  const input = ['actions', 'javascript-typescript']
  const payload = defaultSetupPayload(input)
  assert.deepEqual(payload, {
    languages: ['actions', 'javascript-typescript'],
    query_suite: 'default',
    state: 'configured',
  })
  assert.notEqual(payload.languages, input)

  assert.deepEqual(secretScanningPayload(), {
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' },
    },
  })
})

test('planRepoFix and isNoOpFix build remediation plans and refusals', () => {
  const expected = {
    advisoryOnly: false,
    automatedSecurityFixes: false as const,
    codeqlLanguages: ['actions', 'javascript-typescript'],
    codeScanning: true,
    dependabotYml: CANONICAL_DEPENDABOT_YML,
    querySuite: 'default',
    secretScanning: true,
    visibility: 'public' as const,
    vulnerabilityAlerts: true as const,
  }

  const cleanPlan = planRepoFix({
    advisories: [],
    expected,
    findings: [],
    owner: 'example-org',
    repo: 'vowen-clean',
  })
  assert.equal(isNoOpFix(cleanPlan), true)
  assert.deepEqual(cleanPlan.refusals, [])

  const fullPlan = planRepoFix({
    advisories: [
      {
        detail: 'private repo',
        rule: 'private-scanning-is-advisory',
        severity: 'advisory',
      },
      {
        detail: 'other advisory',
        rule: 'public-code-scanning-configured',
        severity: 'advisory',
      },
    ],
    expected,
    findings: [
      {
        detail: 'dependabot drift',
        rule: 'dependabot-yml-is-canonical',
        severity: 'finding',
      },
      {
        detail: 'code scanning off',
        rule: 'public-code-scanning-configured',
        severity: 'finding',
      },
      {
        detail: 'auto fixes on',
        rule: 'automated-security-fixes-disabled',
        severity: 'finding',
      },
      {
        detail: 'secret scanning off',
        rule: 'public-secret-scanning-enabled',
        severity: 'finding',
      },
      {
        detail: 'alerts off',
        rule: 'vulnerability-alerts-enabled',
        severity: 'finding',
      },
    ],
    owner: 'example-org',
    repo: 'vowen-dirty',
  })
  assert.equal(isNoOpFix(fullPlan), false)
  assert.deepEqual(fullPlan.codeqlLanguages, [
    'actions',
    'javascript-typescript',
  ])
  assert.equal(fullPlan.disableAutomatedSecurityFixes, true)
  assert.equal(fullPlan.enableSecretScanning, true)
  assert.equal(fullPlan.enableVulnerabilityAlerts, true)
  assert.equal(fullPlan.refusals.length, 2)
  assert.match(fullPlan.refusals[0]!, /dependabot\.yml drift/)
  assert.match(fullPlan.refusals[1]!, /paid GHAS/)

  const advancedPlan = planRepoFix({
    advisories: [],
    codeScanning: { setup: 'advanced', state: 'not-configured' },
    expected,
    findings: [
      {
        detail: 'advanced broken',
        rule: 'one-js-extractor',
        severity: 'finding',
      },
      {
        detail: 'lang mismatch',
        rule: 'languages-match-presence',
        severity: 'finding',
      },
    ],
    owner: 'example-org',
    repo: 'vowen-adv',
  })
  assert.equal(advancedPlan.codeqlLanguages, undefined)
  assert.equal(isNoOpFix(advancedPlan), true)
  assert.equal(advancedPlan.refusals.length, 1)
  assert.match(advancedPlan.refusals[0]!, /advanced CodeQL setup/)

  assert.equal(isNoOpFix({ ...cleanPlan, codeqlLanguages: ['actions'] }), false)
  assert.equal(
    isNoOpFix({ ...cleanPlan, disableAutomatedSecurityFixes: true }),
    false,
  )
  assert.equal(isNoOpFix({ ...cleanPlan, enableSecretScanning: true }), false)
  assert.equal(
    isNoOpFix({ ...cleanPlan, enableVulnerabilityAlerts: true }),
    false,
  )
})

test('main skips when vowen-repos.json is missing or invalid, and fails on unmatched --repo', async t => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  setupMainEnv(t)
  removeRoster()
  state.spawnSync = makeSpawnHandler()
  const missingResult = await state.runMainCalls[0]!.fn()
  assert.deepEqual(missingResult, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.ok(
    state.logs.some(line =>
      line.includes(
        'skipped (no vowen-repos.json — fresh clone mid-bootstrap)',
      ),
    ),
  )

  setupMainEnv(t)
  writeRoster('{bad json')
  state.spawnSync = makeSpawnHandler()
  const invalidResult = await main()
  assert.deepEqual(invalidResult, {
    exitCode: 0,
    data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
  })
  assert.ok(
    state.warns.some(line => line.includes('could not read vowen-repos.json')),
  )

  setupMainEnv(t, ['--repo', 'nonexistent'])
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-a', owner: 'example-org' }] }),
  )
  state.spawnSync = makeSpawnHandler()
  const unmatchedResult = await main()
  assert.equal(unmatchedResult.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.fails.some(line =>
      line.includes('--repo matched no roster entry: nonexistent'),
    ),
  )
})

test('main returns early when all selected repos are skipped by filter', async t => {
  setupMainEnv(t, ['--fix'])
  writeRoster(
    JSON.stringify({ repos: [{ name: 'vowen-ro', owner: 'example-org' }] }),
  )
  state.spawnSync = makeSpawnHandler({
    'vowen-ro': { permissions: { admin: false, push: false, pull: true } },
  })
  const result = await main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
  })
  assert.equal(
    state.logs.some(line => line.includes('OK —')),
    false,
  )
})

test('main passes cleanly on compliant public repo and handles advisory-only private repo', async t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-pub', owner: 'example-org' },
        { name: 'vowen-priv', owner: 'example-org' },
      ],
    }),
  )
  state.spawnSync = makeSpawnHandler({
    'vowen-priv': {
      defaultSetup: {
        status: 1,
        stdout: '',
        stderr:
          'gh: Code security must be enabled for this repository (HTTP 403)',
      },
      languages: {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      secretScanning: null,
      visibility: 'private',
    },
  })
  const result = await main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 2, unknown: 0, status: 'skipped' },
  })
  assert.ok(state.logs.some(line => line.includes('vowen-priv: advisory —')))

  setupMainEnv(t, ['--repo', 'vowen-pub'])
  state.spawnSync = makeSpawnHandler()
  const passResult = await main()
  assert.deepEqual(passResult, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.ok(
    state.logs.some(line =>
      line.includes('OK — 1 repo(s) match the posture law.'),
    ),
  )
})

test('main handles unavailable repo probe and malformed probe response', async t => {
  setupMainEnv(t)
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-missing-vis', owner: 'example-org' },
        { name: 'vowen-clean', owner: 'example-org' },
      ],
    }),
  )
  state.spawnSync = makeSpawnHandler({
    'vowen-missing-vis': {
      visibility: undefined,
    },
  })
  const result = await main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: { checked: 0, skipped: 2, unknown: 0, status: 'skipped' },
  })

  setupMainEnv(t, ['--repo', 'vowen-bad-json'])
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-bad-json', owner: 'example-org' }],
    }),
  )
  state.spawnSync = makeSpawnHandler({
    'vowen-bad-json': {
      automatedSecurityFixes: {
        status: 0,
        stdout: '{"unexpected":true}',
        stderr: '',
      },
    },
  })
  await assert.rejects(
    () => main(),
    /GitHub settings response is malformed at repos\/example-org\/vowen-bad-json\/automated-security-fixes/,
  )
})

test('main reports findings without --fix and applies fixes and re-sweeps with --fix', async t => {
  writeRoster(
    JSON.stringify({
      repos: [
        { name: 'vowen-drift', owner: 'example-org' },
        { name: 'vowen-clean', owner: 'example-org' },
      ],
    }),
  )

  // Findings without --fix (report mode keeps exitCode 0)
  setupMainEnv(t)
  state.spawnSync = makeSpawnHandler({
    'vowen-drift': {
      automatedSecurityFixes: {
        status: 0,
        stdout: JSON.stringify({ enabled: true, paused: false }),
        stderr: '',
      },
      defaultSetup: {
        status: 0,
        stdout: JSON.stringify({ state: 'not-configured' }),
        stderr: '',
      },
      dependabotYml: {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      secretScanning: 'disabled',
      vulnerabilityAlertsGet: {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
    },
  })
  const reportRes = await main()
  assert.equal(reportRes.exitCode, 0)
  assert.ok(
    state.warns.some(w =>
      w.includes('5 finding(s) across 2 repo(s). Remediate with:'),
    ),
  )

  // --fix when no fixes are needed (plans.length === 0)
  setupMainEnv(t, ['--fix', '--repo', 'vowen-clean'])
  state.spawnSync = makeSpawnHandler()
  const noopFixRes = await main()
  assert.deepEqual(noopFixRes, {
    exitCode: 0,
    data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
  })
  assert.equal(
    state.logs.some(line => line.includes('applying the law')),
    false,
  )

  // --fix applies all 4 mutations and logs refusal, then re-sweeps
  setupMainEnv(t, ['--fix'])
  let patchAttempted = false
  state.spawnSync = (command, args) => {
    if (
      command === 'gh' &&
      args[0] === 'api' &&
      args[1] === '-X' &&
      args[3] === 'repos/example-org/vowen-drift/code-scanning/default-setup'
    ) {
      patchAttempted = true
    }
    const baseHandler = makeSpawnHandler({
      'vowen-clean': {
        visibility: undefined,
      },
      'vowen-drift': patchAttempted
        ? {
            // Re-sweep sees fixed state except dependabot.yml (which is refused)
            dependabotYml: {
              status: 1,
              stdout: '',
              stderr: 'gh: Not Found (HTTP 404)',
            },
          }
        : {
            automatedSecurityFixes: {
              status: 0,
              stdout: JSON.stringify({ enabled: true, paused: false }),
              stderr: '',
            },
            defaultSetup: {
              status: 0,
              stdout: JSON.stringify({ state: 'not-configured' }),
              stderr: '',
            },
            dependabotYml: {
              status: 1,
              stdout: '',
              stderr: 'gh: Not Found (HTTP 404)',
            },
            secretScanning: 'disabled',
            vulnerabilityAlertsGet: {
              status: 1,
              stdout: '',
              stderr: 'gh: Not Found (HTTP 404)',
            },
          },
    })
    return baseHandler(command, args)
  }
  const fixSuccessRes = await main()
  assert.equal(fixSuccessRes.exitCode, 0)
  assert.ok(
    state.logs.some(line => line.includes('applying the law to 1 repo(s)')),
  )
  assert.ok(state.logs.some(line => line.includes('vowen-drift: NOT fixed —')))
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-drift: code scanning configured —'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-drift: vulnerability alerts enabled'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-drift: automated-security-fixes disabled'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-drift: secret scanning + push protection enabled'),
    ),
  )
  assert.ok(
    state.warns.some(line =>
      line.includes('1 finding(s) across 1 repo(s). Remediate with:'),
    ),
  )

  // Verify PATCH calls sent JSON bodies via --input -
  const codeScanningPatchCall = state.spawnCalls.find(
    c =>
      c.args[1] === '-X' &&
      c.args[2] === 'PATCH' &&
      c.args[3]?.endsWith('/code-scanning/default-setup'),
  )
  assert.equal(
    codeScanningPatchCall?.input,
    JSON.stringify({
      languages: ['actions', 'javascript-typescript'],
      query_suite: 'default',
      state: 'configured',
    }),
  )
  const secretPatchCall = state.spawnCalls.find(
    c =>
      c.args[1] === '-X' &&
      c.args[2] === 'PATCH' &&
      c.args[3] === 'repos/example-org/vowen-drift',
  )
  assert.equal(secretPatchCall?.input, JSON.stringify(secretScanningPayload()))
})

test('main --fix logs failure messages when API mutations return unavailable failures', async t => {
  setupMainEnv(t, ['--fix', '--repo', 'vowen-fail'])
  writeRoster(
    JSON.stringify({
      repos: [{ name: 'vowen-fail', owner: 'example-org' }],
    }),
  )
  state.spawnSync = makeSpawnHandler({
    'vowen-fail': {
      automatedSecurityFixes: {
        status: 0,
        stdout: JSON.stringify({ enabled: true, paused: false }),
        stderr: '',
      },
      codeScanningPatch: {
        status: 1,
        stdout: '',
        stderr:
          'gh: Resource not accessible by personal access token (HTTP 403)',
      },
      defaultSetup: {
        status: 0,
        stdout: JSON.stringify({ state: 'not-configured' }),
        stderr: '',
      },
      dependabotDelete: {
        status: 1,
        stdout: '',
        stderr: 'gh: Must have admin rights to Repository. (HTTP 403)',
      },
      repoPatch: {
        status: 1,
        stdout: '',
        stderr:
          'gh: Resource not accessible by personal access token (HTTP 403)',
      },
      secretScanning: 'disabled',
      vulnerabilityAlertsGet: {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
      vulnerabilityAlertsPut: {
        status: 1,
        stdout: '',
        stderr: 'gh: Not Found (HTTP 404)',
      },
    },
  })
  const res = await main()
  assert.equal(res.exitCode, 0)
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-fail: code-scanning PATCH failed'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-fail: vulnerability-alerts PUT failed'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-fail: automated-security-fixes DELETE failed'),
    ),
  )
  assert.ok(
    state.logs.some(line =>
      line.includes('vowen-fail: secret-scanning PATCH failed'),
    ),
  )
})
