import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/github/settings/sweep.mts',
    import.meta.url,
  ),
)
const MEMBER_CI_URL = new URL(
  '../../../../../.vowen/scripts/check/member-ci-fires-on-push.mts',
  import.meta.url,
).href

interface RepoEntry {
  owner: string
  name: string
}

interface MockState {
  assertUserCalls: number
  assertUserImpl: () => { login: string; role: string }
  filterReposImpl: (
    repos: readonly RepoEntry[],
    options?: { requireAdmin?: boolean },
  ) => { selected: RepoEntry[]; skipped: RepoEntry[] }
  loggedErrors: string[]
  loggedLines: string[]
  reposPath: string
  requestGithubImpl: (
    endpoint: string,
    options: { method?: string },
  ) => Promise<Buffer>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  selectReposImpl: (
    repos: readonly RepoEntry[],
    selectors: readonly string[],
  ) => { selected: RepoEntry[]; unmatched: string[] }
}

const MOCK_KEY = Symbol.for('vowen.test.githubSettingsSweepMocks')
const mockState: MockState = {
  assertUserCalls: 0,
  assertUserImpl: () => ({ login: 'dev', role: 'admin' }),
  filterReposImpl: repos => ({ selected: [...repos], skipped: [] }),
  loggedErrors: [],
  loggedLines: [],
  reposPath: '',
  requestGithubImpl: async () => Buffer.from('{}'),
  runMainCalls: [],
  scriptArgs: [],
  selectReposImpl: repos => ({ selected: [...repos], unmatched: [] }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sweep-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:sweep-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubSettingsSweepMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:sweep-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubSettingsSweepMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              log(msg) { state.loggedLines.push(String(msg)) },
              error(msg) { state.loggedErrors.push(String(msg)) },
            }
          }
        `,
      }
    }
    if (url === 'mock:sweep-local-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubSettingsSweepMocks')]
          export function assertLocalSettingsUser() {
            state.assertUserCalls += 1
            return state.assertUserImpl()
          }
          export function selectLocalSettingsRepos(repos, selectors) {
            return state.selectReposImpl(repos, selectors)
          }
          export function filterSettingsRepos(repos, options) {
            return state.filterReposImpl(repos, options)
          }
        `,
      }
    }
    if (url === 'mock:sweep-member-ci') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { parseVowenRepos } from ${JSON.stringify(MEMBER_CI_URL)}
          const state = globalThis[Symbol.for('vowen.test.githubSettingsSweepMocks')]
          export function vowenReposPath() {
            return state.reposPath
          }
        `,
      }
    }
    if (url === 'mock:sweep-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubSettingsSweepMocks')]
          export function requestGithubDispatchApi(endpoint, options) {
            return state.requestGithubImpl(endpoint, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/settings/sweep.mts')
    ) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sweep-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sweep-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sweep-script-output' }
      }
      if (specifier === '../../checks/local-settings.mts') {
        return { shortCircuit: true, url: 'mock:sweep-local-settings' }
      }
      if (specifier === '../../check/member-ci-fires-on-push.mts') {
        return { shortCircuit: true, url: 'mock:sweep-member-ci' }
      }
      if (specifier === '../../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:sweep-github-dispatch' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { auditGithubSecuritySettings, main } =
  await import('../../../../../.vowen/scripts/github/settings/sweep.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.assertUserCalls = 0
  mockState.assertUserImpl = () => ({ login: 'dev', role: 'admin' })
  mockState.filterReposImpl = repos => ({ selected: [...repos], skipped: [] })
  mockState.loggedErrors = []
  mockState.loggedLines = []
  mockState.reposPath = ''
  mockState.requestGithubImpl = async () => Buffer.from('{}')
  mockState.scriptArgs = []
  mockState.selectReposImpl = repos => ({ selected: [...repos], unmatched: [] })
}

function compliantRepoPayload(reviewerId = 5) {
  return Buffer.from(
    JSON.stringify({
      security_and_analysis: {
        secret_scanning_delegated_alert_dismissal: { status: 'disabled' },
        secret_scanning_delegated_bypass: { status: 'enabled' },
        secret_scanning_delegated_bypass_options: {
          reviewers: [
            { reviewer_type: 'ROLE', reviewer_id: reviewerId, mode: 'ALWAYS' },
          ],
        },
      },
    }),
  )
}

function createRosterFile(t: test.TestContext, content: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-sweep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filePath = path.join(dir, 'vowen-repos.json')
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

test('module registers SCRIPT_META with runMain when isMainModule is true', async t => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]!
  assert.equal(call.meta.json, 'result')
  assert.match(
    call.meta.describe,
    /audits vowen GitHub delegated secret dismissal/,
  )
  assert.match(
    call.meta.help,
    /Usage: node \.vowen\/scripts\/github\/settings\/sweep\.mts/,
  )

  mockState.reposPath = createRosterFile(
    t,
    JSON.stringify({ repos: [{ owner: 'example-org', name: 'repo-a' }] }),
  )
  mockState.scriptArgs = ['--json']
  mockState.requestGithubImpl = async () => compliantRepoPayload()

  const result = (await call.fn()) as { exitCode: number }
  assert.equal(result.exitCode, 0)
})

test('auditGithubSecuritySettings uses builtin reviewer, handles API read errors, and handles resolver errors', async () => {
  resetMocks()
  mockState.requestGithubImpl = async endpoint => {
    if (endpoint === 'repos/org/ok') {
      return compliantRepoPayload(5)
    }
    if (endpoint === 'repos/org/bad-json') {
      return Buffer.from('{not-json')
    }
    throw new Error('network error')
  }

  const builtinResults = await auditGithubSecuritySettings([
    { owner: 'org', name: 'ok' },
    { owner: 'org', name: 'bad-json' },
    { owner: 'org', name: 'unreachable' },
  ])

  assert.equal(builtinResults.length, 3)
  assert.equal(builtinResults[0]?.status, 'pass')
  assert.equal(
    builtinResults[0]?.roleEvidence.reason,
    'GitHub delegated bypass uses the repository administrator role (ROLE:5).',
  )
  assert.equal(builtinResults[1]?.status, 'unknown')
  assert.match(builtinResults[1]?.error ?? '', /GitHub settings are unreadable/)
  assert.equal(builtinResults[2]?.status, 'unknown')
  assert.match(builtinResults[2]?.error ?? '', /repos\/org\/unreachable/)

  mockState.requestGithubImpl = async () => compliantRepoPayload(5)
  const resolverErrorResults = await auditGithubSecuritySettings(
    [{ owner: 'org', name: 'ok' }],
    {
      resolveAdminReviewers: async () => {
        throw new Error('lookup failed')
      },
    },
  )
  assert.equal(resolverErrorResults[0]?.status, 'unknown')
  assert.match(
    resolverErrorResults[0]?.roleEvidence.reason ?? '',
    /Administrator role resolution failed/,
  )
})

test('main rejects invalid CLI arguments', async () => {
  for (const badArgs of [
    ['--unknown-flag'],
    ['positional'],
    ['--repo', ''],
    ['--repo', ' , '],
    ['--repo', '-bad'],
    ['--repo', 'valid,-bad'],
  ]) {
    resetMocks()
    const result = await main(badArgs)
    assert.equal(result.exitCode, 1)
    assert.match(result.error ?? '', /Invalid GitHub settings audit arguments/)
    assert.equal(mockState.loggedErrors.length, 1)
  }
})

test('main rejects missing or malformed vowen roster files', async t => {
  const invalidRosters = [
    JSON.stringify({ repos: 'not-array' }),
    JSON.stringify({ repos: [null] }),
    JSON.stringify({ repos: [{ owner: 123, name: 'repo-a' }] }),
    JSON.stringify({ repos: [] }),
    JSON.stringify({ repos: [{ owner: 'org' }] }),
    JSON.stringify({ repos: [{ owner: '-bad', name: 'repo-a' }] }),
    JSON.stringify({ repos: [{ owner: 'org', name: 'bad/name' }] }),
    JSON.stringify({ repos: [{ owner: 'org', name: '...' }] }),
  ]

  for (const content of invalidRosters) {
    resetMocks()
    mockState.reposPath = createRosterFile(t, content)
    const result = await main([])
    assert.equal(result.exitCode, 1)
    assert.match(result.error ?? '', /Vowen roster is unreadable or invalid/)
  }

  resetMocks()
  mockState.reposPath = path.join(
    os.tmpdir(),
    'nonexistent-vowen-roster-12345.json',
  )
  const missingResult = await main([])
  assert.equal(missingResult.exitCode, 1)
  assert.match(
    missingResult.error ?? '',
    /Vowen roster is unreadable or invalid/,
  )
})

test('main rejects unmatched repo selectors', async t => {
  resetMocks()
  mockState.reposPath = createRosterFile(
    t,
    JSON.stringify({ repos: [{ owner: 'example-org', name: 'repo-a' }] }),
  )
  mockState.selectReposImpl = () => ({
    selected: [],
    unmatched: ['missing-repo'],
  })

  const result = await main(['--repo', 'missing-repo'])
  assert.equal(result.exitCode, 1)
  assert.match(result.error ?? '', /missing-repo/)
  assert.equal(mockState.loggedErrors.length, 1)
})

test('main reports pass, partial, skipped, unknown, and drift statuses accurately', async t => {
  const twoRepoRoster = JSON.stringify({
    repos: [
      { owner: 'example-org', name: 'repo-a' },
      { owner: 'example-org', name: 'repo-b' },
    ],
  })

  // pass
  resetMocks()
  mockState.reposPath = createRosterFile(t, twoRepoRoster)
  mockState.requestGithubImpl = async () => compliantRepoPayload()
  const passResult = await main(['--json', '--quiet'])
  assert.equal(passResult.exitCode, 0)
  assert.equal((passResult.data as { status: string }).status, 'pass')
  assert.equal(mockState.loggedErrors.length, 0)

  // partial (1 audited pass, 1 skipped)
  resetMocks()
  mockState.reposPath = createRosterFile(t, twoRepoRoster)
  mockState.filterReposImpl = repos => ({
    selected: [repos[0]!],
    skipped: [repos[1]!],
  })
  mockState.requestGithubImpl = async () => compliantRepoPayload()
  const partialResult = await main([])
  assert.equal(partialResult.exitCode, 0)
  assert.equal((partialResult.data as { status: string }).status, 'partial')
  assert.deepEqual(
    (partialResult.data as { skippedRepositories: string[] })
      .skippedRepositories,
    ['example-org/repo-b'],
  )

  // skipped (0 audited, 2 skipped)
  resetMocks()
  mockState.reposPath = createRosterFile(t, twoRepoRoster)
  mockState.filterReposImpl = repos => ({ selected: [], skipped: [...repos] })
  const skippedResult = await main([])
  assert.equal(skippedResult.exitCode, 0)
  assert.equal((skippedResult.data as { status: string }).status, 'skipped')

  // unknown (API failure logs finding, result.error, and roleEvidence.reason when present)
  resetMocks()
  mockState.reposPath = createRosterFile(t, twoRepoRoster)
  mockState.requestGithubImpl = async endpoint => {
    if (endpoint.endsWith('repo-a')) {
      throw new Error('api down')
    }
    return compliantRepoPayload(99)
  }
  const unknownResult = await main([], {
    resolveAdminReviewers: async () => ({
      adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 5 }],
      reason: 'Custom role evidence note.',
    }),
  })
  assert.equal(unknownResult.exitCode, 1)
  assert.equal((unknownResult.data as { status: string }).status, 'unknown')
  assert.ok(
    mockState.loggedErrors.some(line =>
      line.includes('GitHub settings are unreadable'),
    ),
  )
  assert.ok(
    mockState.loggedErrors.some(line =>
      line.includes('Custom role evidence note.'),
    ),
  )

  // drift takes precedence over unknown
  resetMocks()
  mockState.reposPath = createRosterFile(t, twoRepoRoster)
  mockState.requestGithubImpl = async endpoint => {
    if (endpoint.endsWith('repo-a')) {
      return Buffer.from(
        JSON.stringify({
          security_and_analysis: {
            secret_scanning_delegated_alert_dismissal: { status: 'enabled' },
            secret_scanning_delegated_bypass: { status: 'enabled' },
            secret_scanning_delegated_bypass_options: { reviewers: [] },
          },
        }),
      )
    }
    throw new Error('api down')
  }
  const driftResult = await main([])
  assert.equal(driftResult.exitCode, 1)
  assert.equal((driftResult.data as { status: string }).status, 'drift')
})

test('CLI entrypoint runs --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-sweep-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-sweep-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:gh-sweep-cli-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'sweep.mts')
})
