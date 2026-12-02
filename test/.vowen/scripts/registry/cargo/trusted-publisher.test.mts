import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { HttpResponseError } from '../../../../../.vowen/scripts/http-request/response-types.mts'
import { ScriptExit } from '../../../../../.vowen/scripts/process/script-result.mts'
import { cargoTokenProblem as realCargoTokenProblem } from '../../../../../.vowen/scripts/registry/cargo/placeholder.mts'
import type {
  GitHubConfigRow,
  TrustedPublisherTarget,
} from '../../../../../.vowen/scripts/registry/cargo/trusted-publisher.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'substep' | 'success' | 'warn'
  message: string
}

interface HttpCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface TrustPubMockState {
  HttpResponseError: typeof HttpResponseError
  cargoTokenProblem: typeof realCargoTokenProblem
  defaultRootPath: string
  httpJsonCalls: HttpCall[]
  httpJsonImpl: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
  httpRequestCalls: HttpCall[]
  httpRequestImpl: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
  logs: LogEntry[]
  readPackagesCalls: string[]
  readPackagesImpl: (
    cwd?: string,
  ) => Promise<Array<{ manifestPath: string; name: string; version: string }>>
  resolveTokenImpl: () => Promise<string | undefined>
  runCaptureCalls: CaptureCall[]
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stderr: string; stdout: string }>
  scriptArgs: string[]
}

const TEMP_DEFAULT_ROOT = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-cargo-trustpub-root-'),
)
const MOCK_KEY = Symbol.for('vowen.test.cargoTrustedPublisherMocks')

const mockState: TrustPubMockState = {
  HttpResponseError,
  cargoTokenProblem: realCargoTokenProblem,
  defaultRootPath: TEMP_DEFAULT_ROOT,
  httpJsonCalls: [],
  httpJsonImpl: async () => ({}),
  httpRequestCalls: [],
  httpRequestImpl: async () => ({ ok: true, status: 204 }),
  logs: [],
  readPackagesCalls: [],
  readPackagesImpl: async () => [],
  resolveTokenImpl: async () => undefined,
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stderr: '', stdout: '' }),
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TRUSTPUB_MODULE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../.vowen/scripts/registry/cargo/trusted-publisher.mts',
)
const TRUSTPUB_MODULE_URL = pathToFileURL(TRUSTPUB_MODULE_PATH).href
const TRUSTPUB_HTTP_MODULE_URL = pathToFileURL(
  path.resolve(
    path.dirname(TRUSTPUB_MODULE_PATH),
    'trusted-publisher-http.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-trustpub-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherMocks')]
          export const HttpResponseError = state.HttpResponseError
          export async function httpJson(url, options) {
            state.httpJsonCalls.push({ url, options })
            return await state.httpJsonImpl(url, options)
          }
          export async function httpRequest(url, options) {
            state.httpRequestCalls.push({ url, options })
            return await state.httpRequestImpl(url, options)
          }
        `,
      }
    }
    if (url === 'mock:cargo-trustpub-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherMocks')]
          export const rootPath = state.defaultRootPath
          export const logger = {
            error: message => state.logs.push({ level: 'error', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            info: message => state.logs.push({ level: 'info', message }),
            log: message => state.logs.push({ level: 'log', message }),
            substep: message => state.logs.push({ level: 'substep', message }),
            success: message => state.logs.push({ level: 'success', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
          }
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return await state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:cargo-trustpub-placeholder') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherMocks')]
          export const cargoTokenProblem = state.cargoTokenProblem
          export async function resolveCratesToken() {
            return await state.resolveTokenImpl()
          }
        `,
      }
    }
    if (url === 'mock:cargo-trustpub-cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherMocks')]
          export async function readPublishableCargoPackages(cwd) {
            state.readPackagesCalls.push(cwd)
            return await state.readPackagesImpl(cwd)
          }
        `,
      }
    }
    if (url === 'mock:cargo-trustpub-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      (context.parentURL === TRUSTPUB_MODULE_URL ||
        context.parentURL === TRUSTPUB_HTTP_MODULE_URL) &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cargo-trustpub-http' }
    }
    if (context.parentURL === TRUSTPUB_MODULE_URL) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-trustpub-shared' }
      }
      if (specifier === './placeholder.mts') {
        return { shortCircuit: true, url: 'mock:cargo-trustpub-placeholder' }
      }
      if (specifier === './shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-trustpub-cargo-shared' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-trustpub-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CARGO_PUBLISH_WORKFLOW_BASENAMES,
  TRUSTPUB_GITHUB_CONFIGS_URL,
  buildTrustedPublisherTarget,
  createGitHubConfig,
  deleteGitHubConfig,
  describeHttpFailure,
  environmentProblem,
  extractCratesIoErrorDetail,
  extractWorkflowEnvironment,
  formatConfig,
  formatSummary,
  isGitHubSlugShape,
  isValidWorkflowFilename,
  listGitHubConfigs,
  main,
  matchesTarget,
  parseArgs,
  pathFlagMisuse,
  pickCargoPublishWorkflow,
  readCargoPublishSurface,
  repoFlagMisuse,
  resolveInspectedRoot,
  resolveRepoSlug,
  runTrustedPublisher,
  unwrapEnvironmentValue,
} =
  await import('../../../../../.vowen/scripts/registry/cargo/trusted-publisher.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_DEFAULT_ROOT, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.httpJsonCalls.length = 0
  mockState.httpJsonImpl = async () => ({})
  mockState.httpRequestCalls.length = 0
  mockState.httpRequestImpl = async () => ({ ok: true, status: 204 })
  mockState.logs.length = 0
  mockState.readPackagesCalls.length = 0
  mockState.readPackagesImpl = async () => []
  mockState.resolveTokenImpl = async () => undefined
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureImpl = async () => ({ code: 0, stderr: '', stdout: '' })
  mockState.scriptArgs = []
}

function makeHttpResponseError(
  status: number,
  bodyText: string,
  statusText = 'Error',
): HttpResponseError {
  const body = Buffer.from(bodyText, 'utf8')
  return new HttpResponseError({
    arrayBuffer: () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body,
    headers: {},
    json: () => JSON.parse(bodyText),
    ok: false,
    status,
    statusText,
    text: () => bodyText,
  })
}

const SAMPLE_TARGET: TrustedPublisherTarget = {
  environment: 'publish:cargo',
  repositoryName: 'widgets',
  repositoryOwner: 'acme',
  workflowFilename: 'publish-cargo.yml',
}

test('unwrapEnvironmentValue handles empty, comments, expressions, quoted, and plain scalars', () => {
  assert.equal(unwrapEnvironmentValue(''), undefined)
  assert.equal(unwrapEnvironmentValue('   '), undefined)
  assert.equal(unwrapEnvironmentValue('# comment only'), undefined)
  assert.equal(
    unwrapEnvironmentValue(
      "${{ inputs.publish == true && 'publish:cargo' || '' }}",
    ),
    'publish:cargo',
  )
  assert.equal(unwrapEnvironmentValue('${{ "" || "prod-env" }}'), 'prod-env')
  assert.equal(unwrapEnvironmentValue('${{ "" || \'\' }}'), undefined)
  assert.equal(unwrapEnvironmentValue('${{ inputs.env }}'), undefined)
  assert.equal(unwrapEnvironmentValue("'cargo-publish'"), 'cargo-publish')
  assert.equal(
    unwrapEnvironmentValue('"publish:cargo" # trailing comment'),
    'publish:cargo',
  )
  assert.equal(unwrapEnvironmentValue("'   '"), undefined)
  assert.equal(unwrapEnvironmentValue('cargo-publish'), 'cargo-publish')
  assert.equal(
    unwrapEnvironmentValue('cargo-publish   # inline comment'),
    'cargo-publish',
  )
})

test('extractWorkflowEnvironment extracts inline, conditional, and block environment names', () => {
  assert.equal(
    extractWorkflowEnvironment(
      'jobs:\n  publish:\n    environment: publish-cargo\n',
    ),
    'publish-cargo',
  )
  assert.equal(
    extractWorkflowEnvironment(
      "jobs:\r\n  publish:\r\n    environment: ${{ inputs.publish == true && 'publish:cargo' || '' }}\r\n",
    ),
    'publish:cargo',
  )
  assert.equal(
    extractWorkflowEnvironment(
      [
        'jobs:',
        '  publish:',
        '    environment:',
        '',
        '      url: https://crates.io',
        '      name: cargo-publish',
      ].join('\n'),
    ),
    'cargo-publish',
  )
  assert.equal(
    extractWorkflowEnvironment(
      [
        'jobs:',
        '  publish:',
        '    environment:',
        '      url: https://crates.io',
        '    runs-on: ubuntu-latest',
      ].join('\n'),
    ),
    undefined,
  )
  assert.equal(
    extractWorkflowEnvironment(
      'jobs:\n  publish:\n    runs-on: ubuntu-latest\n',
    ),
    undefined,
  )
})

test('pickCargoPublishWorkflow selects deterministically from supported workflow basenames', () => {
  assert.deepEqual(CARGO_PUBLISH_WORKFLOW_BASENAMES, [
    'publish-cargo.yaml',
    'publish-cargo.yml',
  ])
  assert.equal(
    pickCargoPublishWorkflow(['ci.yml', 'publish-cargo.yml']),
    'publish-cargo.yml',
  )
  assert.equal(
    pickCargoPublishWorkflow(['publish-cargo.yml', 'publish-cargo.yaml']),
    'publish-cargo.yaml',
  )
  assert.equal(pickCargoPublishWorkflow(['ci.yml']), undefined)
})

test('isValidWorkflowFilename mirrors crates.io filename rules', () => {
  assert.equal(isValidWorkflowFilename(''), false)
  assert.equal(isValidWorkflowFilename(`${'a'.repeat(252)}.yml`), false)
  assert.equal(isValidWorkflowFilename(`${'a'.repeat(251)}.yml`), true)
  assert.equal(isValidWorkflowFilename('publish-cargo.txt'), false)
  assert.equal(
    isValidWorkflowFilename('.github/workflows/publish-cargo.yml'),
    false,
  )
  assert.equal(isValidWorkflowFilename('publish-cargo.yml'), true)
  assert.equal(isValidWorkflowFilename('publish-cargo.yaml'), true)
})

test('environmentProblem rejects empty, long, padded, control, and punctuation values', () => {
  assert.match(environmentProblem('') ?? '', /is empty/)
  assert.equal(
    environmentProblem('a'.repeat(256)),
    'is longer than 255 characters',
  )
  assert.equal(environmentProblem(' prod'), 'starts with whitespace')
  assert.equal(environmentProblem('prod '), 'ends with whitespace')
  assert.equal(environmentProblem('pro\x00d'), 'contains a control character')
  assert.equal(environmentProblem('pro\x7fd'), 'contains a control character')
  assert.equal(
    environmentProblem("pro'd"),
    "contains ', which crates.io rejects",
  )
  assert.equal(
    environmentProblem('pro;d'),
    'contains ;, which crates.io rejects',
  )
  assert.equal(environmentProblem('publish:cargo'), undefined)
})

test('matchesTarget and formatConfig compare and format configs cleanly', () => {
  const baseRow: GitHubConfigRow = {
    crate: 'my-crate',
    environment: 'publish:cargo',
    id: 7,
    repository_name: 'widgets',
    repository_owner: 'acme',
    workflow_filename: 'publish-cargo.yml',
  }
  assert.equal(matchesTarget(baseRow, SAMPLE_TARGET), true)
  assert.equal(
    matchesTarget(
      { ...baseRow, environment: null },
      { ...SAMPLE_TARGET, environment: undefined },
    ),
    true,
  )
  assert.equal(
    matchesTarget({ ...baseRow, repository_owner: 'other' }, SAMPLE_TARGET),
    false,
  )
  assert.equal(
    matchesTarget({ ...baseRow, environment: 'other' }, SAMPLE_TARGET),
    false,
  )
  assert.equal(
    formatConfig('my-crate', SAMPLE_TARGET),
    'my-crate → acme/widgets · publish-cargo.yml · environment publish:cargo',
  )
  assert.equal(
    formatConfig('my-crate', { ...SAMPLE_TARGET, environment: undefined }),
    'my-crate → acme/widgets · publish-cargo.yml · environment (none)',
  )
})

test('extractCratesIoErrorDetail and describeHttpFailure handle error bodies and statuses', () => {
  assert.equal(extractCratesIoErrorDetail('not-json'), undefined)
  assert.equal(extractCratesIoErrorDetail('{}'), undefined)
  assert.equal(
    extractCratesIoErrorDetail('{"errors":[{"detail":""}]}'),
    undefined,
  )
  assert.equal(
    extractCratesIoErrorDetail('{"errors":[{"detail":42}]}'),
    undefined,
  )
  assert.equal(
    extractCratesIoErrorDetail('{"errors":[{"detail":"missing scope"}]}'),
    'missing scope',
  )

  assert.match(
    describeHttpFailure(403, 'token lacks required permissions'),
    /crates\.io refused the token: token lacks required permissions/,
  )
  assert.match(
    describeHttpFailure(403, 'forbidden'),
    /crates\.io refused the request: forbidden/,
  )
  assert.match(
    describeHttpFailure(401, undefined),
    /crates\.io refused the request: HTTP 401/,
  )
  assert.match(
    describeHttpFailure(400, 'bad crate'),
    /crates\.io rejected the request: bad crate/,
  )
  assert.match(
    describeHttpFailure(404, 'not found'),
    /crates\.io has no such crate: not found/,
  )
  assert.match(
    describeHttpFailure(429, 'slow down'),
    /crates\.io rate-limited the request: slow down/,
  )
  assert.equal(
    describeHttpFailure(502, undefined),
    'crates.io returned HTTP 502: HTTP 502',
  )
})

test('listGitHubConfigs, createGitHubConfig, and deleteGitHubConfig wrap HTTP and validate IDs', async () => {
  resetMocks()
  const row: GitHubConfigRow = {
    crate: 'my-crate',
    environment: null,
    id: 11,
    repository_name: 'widgets',
    repository_owner: 'acme',
    workflow_filename: 'publish-cargo.yml',
  }
  mockState.httpJsonImpl = async url => {
    if (url.includes('?crate=')) {
      return { github_configs: [row] }
    }
    return { github_config: row }
  }
  assert.deepEqual(await listGitHubConfigs('my-crate', 'cio-token'), [row])
  assert.match(
    mockState.httpJsonCalls[0]?.url ?? '',
    new RegExp(
      `^${TRUSTPUB_GITHUB_CONFIGS_URL.replaceAll('/', '\\/')}\\?crate=my-crate$`,
    ),
  )

  mockState.httpJsonImpl = async () => ({})
  assert.deepEqual(await listGitHubConfigs('my-crate', 'cio-token'), [])

  mockState.httpJsonImpl = async () => ({ github_config: row })
  const created = await createGitHubConfig(
    'my-crate',
    { ...SAMPLE_TARGET, environment: undefined },
    'cio-token',
  )
  assert.deepEqual(created, row)
  const postBody = JSON.parse(
    String(mockState.httpJsonCalls[2]?.options?.['body']),
  ) as { github_config: { environment: unknown } }
  assert.equal(postBody.github_config.environment, null)

  mockState.httpJsonImpl = async () => ({})
  await assert.rejects(
    () => createGitHubConfig('my-crate', SAMPLE_TARGET, 'cio-token'),
    /returned no `github_config`/,
  )

  mockState.httpJsonImpl = async () => {
    throw makeHttpResponseError(
      404,
      JSON.stringify({ errors: [{ detail: 'Not Found' }] }),
    )
  }
  await assert.rejects(
    () => listGitHubConfigs('missing', 'cio-token'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /crates\.io has no such crate: Not Found/)
      assert.equal(
        (err as Error & { code?: string; status?: number }).code,
        'CRATES_HTTP_ERROR',
      )
      assert.equal(
        (err as Error & { code?: string; status?: number }).status,
        404,
      )
      return true
    },
  )

  mockState.httpJsonImpl = async () => {
    throw new Error('ECONNRESET')
  }
  await assert.rejects(
    () => createGitHubConfig('my-crate', SAMPLE_TARGET, 'cio-token'),
    /ECONNRESET/,
  )

  await assert.rejects(() => deleteGitHubConfig(0, 'cio-token'), TypeError)
  await assert.rejects(() => deleteGitHubConfig(1.5, 'cio-token'), TypeError)
  await assert.rejects(() => deleteGitHubConfig(-3, 'cio-token'), TypeError)

  await deleteGitHubConfig(42, 'cio-token')
  assert.equal(
    mockState.httpRequestCalls[0]?.url,
    `${TRUSTPUB_GITHUB_CONFIGS_URL}/42`,
  )
  assert.equal(mockState.httpRequestCalls[0]?.options?.['method'], 'DELETE')

  mockState.httpRequestImpl = async () => {
    throw makeHttpResponseError(
      401,
      JSON.stringify({ errors: [{ detail: 'unauthorized' }] }),
    )
  }
  await assert.rejects(
    () => deleteGitHubConfig(42, 'cio-token'),
    /crates\.io refused the request: unauthorized/,
  )
})

test('path, repo, and slug helpers detect misuse and resolve roots and slugs', async () => {
  resetMocks()
  assert.equal(
    resolveInspectedRoot(undefined, '/tmp/caller'),
    mockState.defaultRootPath,
  )
  assert.equal(
    resolveInspectedRoot('../other', '/tmp/caller'),
    path.resolve('/tmp/caller', '../other'),
  )

  assert.equal(isGitHubSlugShape('acme/widgets'), true)
  assert.equal(isGitHubSlugShape('a.b/c-d_e'), true)
  assert.equal(isGitHubSlugShape('../widgets'), false)
  assert.equal(isGitHubSlugShape('/acme/widgets'), false)
  assert.equal(isGitHubSlugShape('~/widgets'), false)
  assert.equal(isGitHubSlugShape('widgets'), false)

  assert.equal(repoFlagMisuse('acme/widgets'), undefined)
  assert.match(repoFlagMisuse('../widgets') ?? '', /a path-shaped value/)
  assert.match(repoFlagMisuse('/tmp/widgets') ?? '', /a path-shaped value/)
  assert.match(repoFlagMisuse('~/widgets') ?? '', /a path-shaped value/)
  assert.match(
    repoFlagMisuse('acme/widgets', { isExistingDir: true }) ?? '',
    /an existing directory/,
  )

  assert.equal(
    pathFlagMisuse('acme/widgets', { isExistingDir: true }),
    undefined,
  )
  assert.equal(
    pathFlagMisuse('../widgets', { isExistingDir: false }),
    undefined,
  )
  assert.match(
    pathFlagMisuse('acme/widgets', { isExistingDir: false }) ?? '',
    /slug-shaped, and no such directory/,
  )

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stderr: '',
    stdout: 'git@github.com:acme/widgets.git\n',
  })
  assert.equal(await resolveRepoSlug('/tmp/repo'), 'acme/widgets')

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stderr: '',
    stdout: 'https://gitlab.com/acme/widgets.git\n',
  })
  await assert.rejects(
    () => resolveRepoSlug('/tmp/repo'),
    /a non-GitHub remote/,
  )

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stderr: '',
    stdout: '   \n',
  })
  await assert.rejects(() => resolveRepoSlug('/tmp/repo'), /empty/)

  mockState.runCaptureImpl = async () => ({
    code: 128,
    stderr: 'fatal',
    stdout: '',
  })
  await assert.rejects(() => resolveRepoSlug('/tmp/repo'), /git exited 128/)
})

test('readCargoPublishSurface reads workflow files and rejects missing directories or workflows', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-workflows-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  await assert.rejects(
    () => readCargoPublishSurface(path.join(dir, 'missing')),
    /could not read the workflows directory/,
  )

  const workflowsDir = path.join(dir, '.github', 'workflows')
  mkdirSync(workflowsDir, { recursive: true })
  writeFileSync(path.join(workflowsDir, 'ci.yml'), 'name: ci\n')
  await assert.rejects(
    () => readCargoPublishSurface(workflowsDir),
    /this repo has no cargo-publish workflow/,
  )

  writeFileSync(
    path.join(workflowsDir, 'publish-cargo.yml'),
    "jobs:\n  publish:\n    environment: ${{ inputs.publish == true && 'publish:cargo' || '' }}\n",
  )
  assert.deepEqual(await readCargoPublishSurface(workflowsDir), {
    environment: 'publish:cargo',
    workflowFilename: 'publish-cargo.yml',
  })

  writeFileSync(
    path.join(workflowsDir, 'publish-cargo.yaml'),
    'jobs:\n  publish:\n    runs-on: ubuntu-latest\n',
  )
  assert.deepEqual(await readCargoPublishSurface(workflowsDir), {
    environment: undefined,
    workflowFilename: 'publish-cargo.yaml',
  })
})

test('buildTrustedPublisherTarget validates slug, workflow filename, and environment', () => {
  assert.throws(
    () =>
      buildTrustedPublisherTarget('noslash', {
        workflowFilename: 'publish-cargo.yml',
      }),
    /repository slug is malformed/,
  )
  assert.throws(
    () =>
      buildTrustedPublisherTarget('acme/widgets', {
        workflowFilename: 'bad/path.yml',
      }),
    /workflow filename is not storable/,
  )
  assert.throws(
    () =>
      buildTrustedPublisherTarget(
        'acme/widgets',
        { environment: 'ok', workflowFilename: 'publish-cargo.yml' },
        { environment: 'bad env ' },
      ),
    /environment name ends with whitespace/,
  )
  assert.deepEqual(
    buildTrustedPublisherTarget(
      'acme/widgets',
      { environment: 'old-env', workflowFilename: 'publish-cargo.yml' },
      { environment: 'new-env', workflow: 'publish-cargo.yaml' },
    ),
    {
      environment: 'new-env',
      repositoryName: 'widgets',
      repositoryOwner: 'acme',
      workflowFilename: 'publish-cargo.yaml',
    },
  )
})

test('formatSummary and runTrustedPublisher cover unchanged, planned, created, failed, and default HTTP handlers', async () => {
  resetMocks()
  assert.equal(
    formatSummary(
      [
        { crate: 'a', status: 'created' },
        { crate: 'b', status: 'planned' },
        { crate: 'c', status: 'unchanged' },
        { crate: 'd', status: 'skipped' },
        { crate: 'e', status: 'failed' },
      ],
      { apply: true },
    ),
    'Trusted-publisher apply summary: 1 created, 1 planned, 1 unchanged, 1 skipped, 1 failed.',
  )
  assert.equal(
    formatSummary([{ crate: 'b', status: 'planned' }], { apply: false }),
    'Trusted-publisher dry-run summary: 0 created, 1 planned, 0 unchanged, 0 skipped, 0 failed.',
  )

  const existingRow: GitHubConfigRow = {
    crate: 'crate-unchanged',
    environment: 'publish:cargo',
    id: 1,
    repository_name: 'widgets',
    repository_owner: 'acme',
    workflow_filename: 'publish-cargo.yml',
  }
  const dryResults = await runTrustedPublisher(
    ['crate-unchanged', 'crate-planned'],
    SAMPLE_TARGET,
    { apply: false, token: 'cio-token' },
    {
      listConfigs: async crate =>
        crate === 'crate-unchanged' ? [existingRow] : [],
    },
  )
  assert.deepEqual(dryResults, [
    { crate: 'crate-unchanged', status: 'unchanged' },
    { crate: 'crate-planned', status: 'planned' },
  ])

  mockState.logs.length = 0
  mockState.httpJsonImpl = async (url, options) => {
    if (options?.['method'] === 'POST') {
      return {
        github_config: {
          ...existingRow,
          crate: 'crate-created',
          id: 99,
        },
      }
    }
    if (url.includes('crate=crate-fail')) {
      throw makeHttpResponseError(
        400,
        JSON.stringify({ errors: [{ detail: 'not owner' }] }),
      )
    }
    return { github_configs: [] }
  }
  const applyResults = await runTrustedPublisher(
    ['crate-fail', 'crate-created'],
    SAMPLE_TARGET,
    { apply: true, token: 'cio-token' },
  )
  assert.equal(applyResults[0]?.crate, 'crate-fail')
  assert.equal(applyResults[0]?.status, 'failed')
  assert.match(applyResults[0]?.detail ?? '', /not owner/)
  assert.deepEqual(applyResults[1], {
    crate: 'crate-created',
    status: 'created',
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('config #99'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('crate-fail'),
    ),
  )
})

test('parseArgs parses flags and crates and aborts on missing values or unknown flags', () => {
  resetMocks()
  assert.deepEqual(
    parseArgs([
      'crate-a',
      '--apply',
      '--path',
      '../widgets',
      '--repo',
      'acme/widgets',
      '--workflow',
      'publish-cargo.yml',
      '--environment',
      'publish:cargo',
      'crate-b',
    ]),
    {
      apply: true,
      crates: ['crate-a', 'crate-b'],
      environment: 'publish:cargo',
      path: '../widgets',
      repo: 'acme/widgets',
      workflow: 'publish-cargo.yml',
    },
  )

  assert.throws(
    () => parseArgs(['--repo']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs(['--path', '--apply']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs(['--bogus']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('Flag --repo needs a value'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Unknown flag: --bogus'),
    ),
  )
})

test('main handles misuse preflight, auth preflight, empty workspaces, dry-run, apply, and failures', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-trustpub-main-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  // 1. --repo misuse (path-shaped and existing directory)
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--repo', '../widgets']
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /--repo takes a GitHub owner\/name/,
  )

  const slugDir = path.join(dir, 'acme', 'widgets')
  mkdirSync(slugDir, { recursive: true })
  const prevCwd = process.cwd()
  process.chdir(dir)
  try {
    resetMocks()
    process.exitCode = undefined
    mockState.scriptArgs = ['--repo', 'acme/widgets']
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.logs[0]?.message ?? '', /an existing directory/)
  } finally {
    process.chdir(prevCwd)
  }

  // 2. --path misuse (slug-shaped non-existent dir)
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--path', 'acme/widgets']
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /--path takes a directory/)

  // 3. --path pointing to an existing file + missing token
  const notADirFile = path.join(dir, 'file.txt')
  writeFileSync(notADirFile, 'x')
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--path', notADirFile]
  mockState.resolveTokenImpl = async () => undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /the token is missing/)

  // 4. invalid token
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = []
  mockState.resolveTokenImpl = async () => '! pbpaste | cargo login'
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /begins with '!'/)

  // 5. no publishable crates in workspace
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = [
    '--path',
    dir,
    '--repo',
    'acme/widgets',
    '--workflow',
    'publish-cargo.yml',
  ]
  mockState.resolveTokenImpl = async () => 'cio-valid-token'
  mockState.readPackagesImpl = async () => []
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /no crates to configure/)

  // 6. dry-run with explicit crate & overrides
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = [
    'my-crate',
    '--path',
    dir,
    '--repo',
    'acme/widgets',
    '--workflow',
    'publish-cargo.yml',
    '--environment',
    'publish:cargo',
  ]
  mockState.resolveTokenImpl = async () => 'cio-valid-token'
  mockState.httpJsonImpl = async () => ({ github_configs: [] })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('1 crate(s) [dry-run]'),
    ),
  )

  // 7. --apply deriving root, slug, ungated workflow surface, and workspace crates; one failure sets exitCode=1
  const workflowsDir = path.join(
    mockState.defaultRootPath,
    '.github',
    'workflows',
  )
  mkdirSync(workflowsDir, { recursive: true })
  writeFileSync(
    path.join(workflowsDir, 'publish-cargo.yml'),
    'jobs:\n  publish:\n    runs-on: ubuntu-latest\n',
  )
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['--apply']
  mockState.resolveTokenImpl = async () => 'cio-valid-token'
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stderr: '',
    stdout: 'https://github.com/acme/widgets.git\n',
  })
  mockState.readPackagesImpl = async () => [
    {
      manifestPath: path.join(mockState.defaultRootPath, 'Cargo.toml'),
      name: 'crate-one',
      version: '0.1.0',
    },
  ]
  mockState.httpJsonImpl = async (_url, options) => {
    if (options?.['method'] === 'POST') {
      throw makeHttpResponseError(
        403,
        JSON.stringify({
          errors: [{ detail: 'token lacks required permissions' }],
        }),
      )
    }
    return { github_configs: [] }
  }
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && l.message.includes('environment (none)'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('1 crate(s) [apply]'),
    ),
  )
})

test('CLI entrypoint responds to --describe --json, --help, and mocked runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-trustpub-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [TRUSTPUB_MODULE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'trusted-publisher.mts')
  assert.match(manifest.description, /crates\.io trusted publishing/)

  const helpRun = spawnSync(
    process.execPath,
    [TRUSTPUB_MODULE_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--apply/)

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const entryUrl = ${JSON.stringify(TRUSTPUB_MODULE_URL)}
const httpUrl = ${JSON.stringify(TRUSTPUB_HTTP_MODULE_URL)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export class HttpResponseError extends Error { constructor(r) { super('http'); this.response = r } }
          export async function httpJson() { return { github_configs: [] } }
          export async function httpRequest() { return { ok: true, status: 204 } }
        \`,
      }
    }
    if (url === 'mock:cli-placeholder') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function cargoTokenProblem() { return undefined }
          export async function resolveCratesToken() { return 'cio-cli-token' }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if ((context.parentURL === entryUrl || context.parentURL === httpUrl) && specifier === '../../http-request.mts') {
      return { shortCircuit: true, url: 'mock:cli-http' }
    }
    if (context.parentURL === entryUrl && specifier === './placeholder.mts') {
      return { shortCircuit: true, url: 'mock:cli-placeholder' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )
  const cliRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      TRUSTPUB_MODULE_PATH,
      '--path',
      dir,
      '--repo',
      'acme/widgets',
      '--workflow',
      'publish-cargo.yml',
      'demo-crate',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.match(cliRun.stdout, /demo-crate → acme\/widgets/)
})
