import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface CrateReleaseInfoCall {
  crate: string
  json: boolean
  version: string
}

interface RegistryMockState {
  captureCalls: CaptureCall[]
  crateReleaseCalls: CrateReleaseInfoCall[]
  crateReleaseHandler: (
    opts: CrateReleaseInfoCall,
  ) => Promise<{ sha: string; version: string }>
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  warnings: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.cargoRegistryMocks')

const mockState: RegistryMockState = {
  captureCalls: [],
  crateReleaseCalls: [],
  crateReleaseHandler: async opts => ({
    sha: 'a'.repeat(40),
    version: opts.version,
  }),
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  warnings: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoRegistryMocks')]
          export const rootPath = '/mock-repo'
          export const logger = {
            warn: msg => state.warnings.push(msg),
          }
          export async function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args, cwd })
            return state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:cargo-registry-crate-release-sha') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoRegistryMocks')]
          export async function crateReleaseInfo(opts) {
            state.crateReleaseCalls.push(opts)
            return state.crateReleaseHandler(opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/registry.mts')
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-registry-shared' }
      }
      if (specifier === '../../crate-release-sha.mts') {
        return {
          shortCircuit: true,
          url: 'mock:cargo-registry-crate-release-sha',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  classifyCrateLatest,
  classifyPublishedCrateVersion,
  crateNameStatus,
  fetchCargoNightlyVersionChecked,
  fetchPreviousSameMajorCrateSource,
  fetchPublishedAt,
  fetchPublishedCrateChecksum,
  fetchPublishedVersion,
  fetchPublishedVersionChecked,
  isAlreadyPublished,
  publishedCrateVersionStatus,
} = await import('../../../../../.vowen/scripts/registry/cargo/registry.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.captureCalls.length = 0
  mockState.crateReleaseCalls.length = 0
  mockState.warnings.length = 0
  mockState.crateReleaseHandler = async opts => ({
    sha: 'a'.repeat(40),
    version: opts.version,
  })
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
}

test('classifyPublishedCrateVersion handles published, available, and unknown cases', () => {
  assert.equal(classifyPublishedCrateVersion(1, '{}', 200), 'unknown')
  assert.equal(classifyPublishedCrateVersion(0, '{}', 500), 'unknown')
  assert.equal(classifyPublishedCrateVersion(0, 'not-json', 200), 'unknown')
  assert.equal(
    classifyPublishedCrateVersion(0, JSON.stringify({ errors: [{}] }), 404),
    'available',
  )
  assert.equal(
    classifyPublishedCrateVersion(0, JSON.stringify({}), 404),
    'unknown',
  )
  assert.equal(
    classifyPublishedCrateVersion(
      0,
      JSON.stringify({ version: { num: '1.0.0' } }),
    ),
    'published',
  )
  assert.equal(
    classifyPublishedCrateVersion(0, JSON.stringify({ version: '1.0.0' }), 200),
    'unknown',
  )
})

test('publishedCrateVersionStatus and isAlreadyPublished handle published, available, and unknown', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ version: { num: '1.0.0' } })}\n200`,
  })
  assert.equal(await publishedCrateVersionStatus('demo', '1.0.0'), 'published')
  assert.equal(await isAlreadyPublished('demo', '1.0.0'), true)
  assert.deepEqual(mockState.captureCalls[0], {
    args: [
      '-sS',
      '-m',
      '20',
      '-H',
      'User-Agent: vowen-publish (github.com/example-org/vowen)',
      '-w',
      '\\n%{http_code}',
      'https://crates.io/api/v1/crates/demo/1.0.0',
    ],
    cmd: 'curl',
    cwd: '/mock-repo',
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ errors: [{ detail: 'Not Found' }] })}\n404`,
  })
  assert.equal(await publishedCrateVersionStatus('demo', '1.0.0'), 'available')
  assert.equal(await isAlreadyPublished('demo', '1.0.0'), false)

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'no-status-line',
  })
  assert.equal(await publishedCrateVersionStatus('demo', '1.0.0'), 'unknown')
  assert.equal(mockState.warnings.length, 1)
  await assert.rejects(
    () => isAlreadyPublished('demo', '1.0.0'),
    /Crates\.io state is unknown/,
  )
})

test('fetchPublishedCrateChecksum handles 200, 404, and all error paths', async () => {
  resetMocks()
  const digest = 'ABCDEF01'.repeat(8)
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ version: { checksum: digest } })}\n200`,
  })
  assert.equal(
    await fetchPublishedCrateChecksum('demo', '1.0.0'),
    digest.toLowerCase(),
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"errors":[]}\n404',
  })
  assert.equal(await fetchPublishedCrateChecksum('demo', '1.0.0'), undefined)

  mockState.runCaptureHandler = async () => ({ code: 28, stdout: '' })
  await assert.rejects(
    () => fetchPublishedCrateChecksum('demo', '1.0.0'),
    /Could not read crates\.io checksum/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'rate limited\n429',
  })
  await assert.rejects(
    () => fetchPublishedCrateChecksum('demo', '1.0.0'),
    /Crates\.io returned HTTP 429/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{bad-json\n200',
  })
  await assert.rejects(
    () => fetchPublishedCrateChecksum('demo', '1.0.0'),
    /malformed data/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ version: { checksum: 'short' } })}\n200`,
  })
  await assert.rejects(
    () => fetchPublishedCrateChecksum('demo', '1.0.0'),
    /no valid archive checksum/,
  )
})

test('classifyCrateLatest, fetchPublishedVersionChecked, and fetchPublishedVersion handle all shapes', async () => {
  assert.deepEqual(classifyCrateLatest(1, '{}', 200), { reachable: false })
  assert.deepEqual(classifyCrateLatest(0, '{}', 503), { reachable: false })
  assert.deepEqual(classifyCrateLatest(0, 'bad', 200), { reachable: false })
  assert.deepEqual(
    classifyCrateLatest(0, JSON.stringify({ errors: [{}] }), 404),
    { latest: undefined, reachable: true },
  )
  assert.deepEqual(classifyCrateLatest(0, JSON.stringify({}), 404), {
    reachable: false,
  })
  assert.deepEqual(
    classifyCrateLatest(
      0,
      JSON.stringify({
        crate: { max_stable_version: '2.0.0', newest_version: '2.1.0-rc.1' },
      }),
    ),
    { latest: '2.0.0', reachable: true },
  )
  assert.deepEqual(
    classifyCrateLatest(
      0,
      JSON.stringify({
        crate: { max_stable_version: '', newest_version: '0.1.0-alpha.1' },
      }),
      200,
    ),
    { latest: '0.1.0-alpha.1', reachable: true },
  )
  assert.deepEqual(classifyCrateLatest(0, JSON.stringify({ crate: {} }), 200), {
    latest: undefined,
    reachable: true,
  })
  assert.deepEqual(
    classifyCrateLatest(0, JSON.stringify({ crate: null }), 200),
    { reachable: false },
  )

  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ crate: { max_stable_version: '1.4.0' } })}\n200`,
  })
  assert.deepEqual(await fetchPublishedVersionChecked('demo'), {
    latest: '1.4.0',
    reachable: true,
  })
  assert.equal(await fetchPublishedVersion('demo'), '1.4.0')

  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  assert.equal(await fetchPublishedVersion('demo'), undefined)
})

test('fetchCargoNightlyVersionChecked paginates, sorts, and handles error/404 cases', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"errors":[]}\n404',
  })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    latest: undefined,
    reachable: true,
  })

  mockState.runCaptureHandler = async () => ({
    code: 1,
    stdout: '{"errors":[]}\n404',
  })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'err\n500' })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'bad\n200' })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"versions":"nope"}\n200',
  })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    reachable: false,
  })

  const fullPage = Array.from({ length: 100 }, (_, index) => ({
    num:
      index === 0
        ? '1.2.0-nightly.20261101.2'
        : index === 1
          ? '1.2.0-nightly.20261101.0'
          : '1.1.0-nightly.20261001.1',
  }))
  let pageCalls = 0
  mockState.runCaptureHandler = async (_cmd, args) => {
    pageCalls += 1
    const url = args.at(-1)!
    if (url.endsWith('page=1')) {
      return {
        code: 0,
        stdout: `${JSON.stringify({ versions: fullPage })}\n200`,
      }
    }
    return {
      code: 0,
      stdout: `${JSON.stringify({
        versions: [
          { num: 123 },
          { num: '1.2.0-nightly.20261102.1' },
          { num: '1.2.0-nightly.20261101.10' },
        ],
      })}\n200`,
    }
  }
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    latest: '1.2.0-nightly.20261102.1',
    reachable: true,
  })
  assert.equal(pageCalls, 2)

  // Exhaust all 100 pages -> unreachable
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({
      versions: Array.from({ length: 100 }, () => ({ num: '0.1.0' })),
    })}\n200`,
  })
  assert.deepEqual(await fetchCargoNightlyVersionChecked('demo', '1.2.0'), {
    reachable: false,
  })
})

test('fetchPreviousSameMajorCrateSource resolves previous version SHA and handles errors', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '{}\n404' })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: true,
    release: undefined,
  })

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'bad\n200' })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"versions":{}}\n200',
  })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: false,
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({
      versions: [
        { num: '1.2.0', yanked: true },
        { num: '0.9.0', yanked: false },
      ],
    })}\n200`,
  })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: true,
    release: undefined,
  })

  const expectedSha = 'b'.repeat(40)
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({
      versions: [
        { num: '1.1.0', yanked: false },
        { num: '1.2.0', yanked: false },
        { num: '1.3.0', yanked: true },
        { num: 42, yanked: false },
      ],
    })}\n200`,
  })
  mockState.crateReleaseHandler = async opts => ({
    sha: expectedSha,
    version: opts.version,
  })
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: true,
    release: { sha: expectedSha, version: '1.2.0' },
  })
  assert.deepEqual(mockState.crateReleaseCalls, [
    { crate: 'demo', json: true, version: '1.2.0' },
  ])

  mockState.crateReleaseHandler = async () => {
    throw new Error('tarball missing vcs info')
  }
  assert.deepEqual(await fetchPreviousSameMajorCrateSource('demo', '1.3.0'), {
    reachable: false,
  })
})

test('fetchPublishedAt handles 200, 404, and all error paths', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({
      version: { created_at: '2026-11-01T00:00:00Z' },
    })}\n200`,
  })
  assert.equal(await fetchPublishedAt('demo', '1.0.0'), '2026-11-01T00:00:00Z')

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"errors":[]}\n404',
  })
  assert.equal(await fetchPublishedAt('demo', '1.0.0'), undefined)

  mockState.runCaptureHandler = async () => ({ code: 7, stdout: '' })
  await assert.rejects(
    () => fetchPublishedAt('demo', '1.0.0'),
    /Could not read crates\.io publish time/,
  )

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'bad\n502' })
  await assert.rejects(
    () => fetchPublishedAt('demo', '1.0.0'),
    /Crates\.io returned HTTP 502/,
  )

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'bad\n200' })
  await assert.rejects(
    () => fetchPublishedAt('demo', '1.0.0'),
    /malformed publish time data/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ version: { created_at: '' } })}\n200`,
  })
  await assert.rejects(
    () => fetchPublishedAt('demo', '1.0.0'),
    /returned no publish time/,
  )
})

test('crateNameStatus classifies published, available, and unknown', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${JSON.stringify({ crate: { name: 'demo' } })}\n200`,
  })
  assert.equal(await crateNameStatus('demo'), 'published')

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"errors":[]}\n404',
  })
  assert.equal(await crateNameStatus('demo'), 'available')

  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  assert.equal(await crateNameStatus('demo'), 'unknown')

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '{}\n500' })
  assert.equal(await crateNameStatus('demo'), 'unknown')

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"crate":null}\n200',
  })
  assert.equal(await crateNameStatus('demo'), 'unknown')

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'bad-json\n200',
  })
  assert.equal(await crateNameStatus('demo'), 'unknown')
})
