import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  RegistryConfig,
  RegistryToolConfig,
  RegistryUpdatePolicy,
} from '../../../../../../.vowen/scripts/setup/security/lib/update-registry.mts'

interface HttpResponseMock {
  ok: boolean
  text: () => Promise<string>
}

interface ParsedPurlMock {
  name?: string
  namespace?: string
  type?: string
  version?: string
}

interface UpdateRegistryMockState {
  httpCalls: string[]
  httpHandler: (url: string) => Promise<HttpResponseMock> | HttpResponseMock
  logs: string[]
  parsePurlHandler: (value: string) => ParsedPurlMock
}

const MOCK_KEY = Symbol.for('vowen.test.updateRegistryMocks')

function defaultParsePurl(value: string): ParsedPurlMock {
  const withoutScheme = value.replace(/^pkg:/u, '')
  const [type, ...restParts] = withoutScheme.split('/')
  const remainder = restParts.join('/')
  const atIdx = remainder.lastIndexOf('@')
  const coords = atIdx === -1 ? remainder : remainder.slice(0, atIdx)
  const version = atIdx === -1 ? undefined : remainder.slice(atIdx + 1)
  const slashIdx = coords.indexOf('/')
  if (slashIdx !== -1) {
    return {
      name: coords.slice(slashIdx + 1),
      namespace: coords.slice(0, slashIdx),
      type,
      version,
    }
  }
  return { name: coords, type, version }
}

const mockState: UpdateRegistryMockState = {
  httpCalls: [],
  httpHandler: () => ({ ok: false, text: async () => '' }),
  logs: [],
  parsePurlHandler: defaultParsePurl,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const localHelpersUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/local-helpers.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:update-registry-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { errorMessage } from ${JSON.stringify(localHelpersUrl)}
          const state = globalThis[Symbol.for('vowen.test.updateRegistryMocks')]
          export function getDefaultLogger() {
            return {
              log(message) {
                state.logs.push(String(message))
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:update-registry-package-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateRegistryMocks')]
          export function parsePackageUrl(value) {
            return state.parsePurlHandler(value)
          }
        `,
      }
    }
    if (url === 'mock:update-registry-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateRegistryMocks')]
          export async function httpRequest(url) {
            state.httpCalls.push(url)
            return await state.httpHandler(url)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/update-registry.mts',
      )
    ) {
      if (specifier === './local-helpers.mts') {
        return {
          shortCircuit: true,
          url: 'mock:update-registry-local-helpers',
        }
      }
      if (specifier === './package-url.mts') {
        return {
          shortCircuit: true,
          url: 'mock:update-registry-package-url',
        }
      }
      if (specifier === './http/request.mts') {
        return { shortCircuit: true, url: 'mock:update-registry-http' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { updateNpmRegistryTool, updatePypiRegistryTool } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/update-registry.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.httpCalls.length = 0
  mockState.httpHandler = () => ({ ok: false, text: async () => '' })
  mockState.logs.length = 0
  mockState.parsePurlHandler = defaultParsePurl
}

function makePolicy(overrides: Partial<RegistryUpdatePolicy> = {}): {
  bypassCalls: Array<{
    publishedAt: string
    tool: RegistryToolConfig
    version: string
  }>
  policy: RegistryUpdatePolicy
} {
  const bypassCalls: Array<{
    publishedAt: string
    tool: RegistryToolConfig
    version: string
  }> = []
  return {
    bypassCalls,
    policy: {
      soakSkipReason: overrides.soakSkipReason ?? (() => undefined),
      updateSoakBypass:
        overrides.updateSoakBypass ??
        ((tool, version, publishedAt) => {
          bypassCalls.push({ publishedAt, tool, version })
        }),
    },
  }
}

function jsonResponse(payload: unknown): HttpResponseMock {
  return {
    ok: true,
    text: async () => JSON.stringify(payload),
  }
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

test('updateNpmRegistryTool handles config skips, registry errors, soak skips, and updates', async () => {
  resetMocks()
  const { bypassCalls, policy } = makePolicy()
  const config: RegistryConfig = {
    tools: {
      noPurl: { version: '1.0.0' },
      pypiTool: { purl: 'pkg:pypi/zizmor@1.0.0', version: '1.0.0' },
      scoped: {
        integrity: 'sha512-old',
        purl: 'pkg:npm/@scope/scanner@1.0.0',
        version: '1.0.0',
      },
      unscoped: {
        integrity: 'sha512-old',
        purl: 'pkg:npm/ecc-agentshield@1.5.0',
        version: '1.5.0',
      },
    },
  }

  assert.deepEqual(await updateNpmRegistryTool(config, 'missing', policy), {
    reason: 'not in config',
    skipped: true,
    tool: 'missing',
    updated: false,
  })
  assert.deepEqual(await updateNpmRegistryTool(config, 'noPurl', policy), {
    reason: 'not in config',
    skipped: true,
    tool: 'noPurl',
    updated: false,
  })
  assert.deepEqual(await updateNpmRegistryTool(config, 'pypiTool', policy), {
    reason: 'not an npm purl',
    skipped: true,
    tool: 'pypiTool',
    updated: false,
  })

  // HTTP error
  mockState.httpHandler = () => ({ ok: false, text: async () => 'err' })
  const httpErr = await updateNpmRegistryTool(config, 'unscoped', policy)
  assert.equal(httpErr.failed, true)
  assert.equal(httpErr.skipped, true)
  assert.match(httpErr.reason, /registry error: request failed:/u)

  // Missing release metadata
  mockState.httpHandler = () =>
    jsonResponse({
      'dist-tags': { latest: '1.6.0' },
      time: {},
      versions: {},
    })
  const missingMeta = await updateNpmRegistryTool(config, 'unscoped', policy)
  assert.equal(missingMeta.failed, true)
  assert.match(
    missingMeta.reason,
    /registry metadata omitted ecc-agentshield@1\.6\.0/u,
  )

  // Already current
  mockState.httpHandler = () =>
    jsonResponse({
      'dist-tags': { latest: '1.5.0' },
      time: { '1.5.0': '2026-10-01T00:00:00Z' },
      versions: { '1.5.0': { dist: { integrity: 'sha512-old' } } },
    })
  assert.deepEqual(await updateNpmRegistryTool(config, 'unscoped', policy), {
    reason: 'already current',
    skipped: false,
    tool: 'unscoped',
    updated: false,
  })

  // Soak skip
  const soakPolicy = makePolicy({
    soakSkipReason: ({ latestVersion }) =>
      `soak period active for ${latestVersion}`,
  })
  mockState.httpHandler = () =>
    jsonResponse({
      'dist-tags': { latest: '1.6.0' },
      time: { '1.6.0': '2026-11-28T00:00:00Z' },
      versions: { '1.6.0': { dist: { integrity: 'sha512-new' } } },
    })
  assert.deepEqual(
    await updateNpmRegistryTool(config, 'unscoped', soakPolicy.policy),
    {
      reason: 'soak period active for 1.6.0',
      skipped: true,
      tool: 'unscoped',
      updated: false,
    },
  )

  // Successful unscoped update
  const unscopedResult = await updateNpmRegistryTool(config, 'unscoped', policy)
  assert.deepEqual(unscopedResult, {
    reason: '1.5.0 -> 1.6.0',
    skipped: false,
    tool: 'unscoped',
    updated: true,
  })
  assert.equal(config.tools['unscoped']?.version, '1.6.0')
  assert.equal(config.tools['unscoped']?.purl, 'pkg:npm/ecc-agentshield@1.6.0')
  assert.equal(config.tools['unscoped']?.integrity, 'sha512-new')
  assert.equal(bypassCalls.length, 1)

  // Successful scoped update
  mockState.httpHandler = () =>
    jsonResponse({
      'dist-tags': { latest: '2.0.0' },
      time: { '2.0.0': '2026-11-15T12:00:00Z' },
      versions: { '2.0.0': { dist: { integrity: 'sha512-scoped' } } },
    })
  const scopedResult = await updateNpmRegistryTool(config, 'scoped', policy)
  assert.deepEqual(scopedResult, {
    reason: '1.0.0 -> 2.0.0',
    skipped: false,
    tool: 'scoped',
    updated: true,
  })
  assert.equal(
    mockState.httpCalls.at(-1),
    'https://registry.npmjs.org/%40scope%2Fscanner',
  )
  assert.equal(config.tools['scoped']?.purl, 'pkg:npm/@scope/scanner@2.0.0')
  assert.ok(mockState.logs.includes('=== Checking unscoped ==='))
})

test('updatePypiRegistryTool handles skips, errors, wheels, checksums, and updates', async () => {
  resetMocks()
  const { bypassCalls, policy } = makePolicy()

  const config: RegistryConfig = {
    tools: {
      checksumsOnly: {
        checksums: { old: 'deadbeef' },
        purl: 'pkg:pypi/zizmor@1.0.0',
        version: '1.0.0',
      },
      noAssets: {
        purl: 'pkg:pypi/zizmor@1.0.0',
        version: '1.0.0',
      },
      noPurl: { version: '1.0.0' },
      npmTool: {
        platforms: { 'darwin-arm64': { asset: 'a', integrity: 'b' } },
        purl: 'pkg:npm/foo@1.0.0',
        version: '1.0.0',
      },
      platformsAndChecksums: {
        checksums: { old: 'deadbeef' },
        platforms: {
          'darwin-arm64': { asset: 'old', integrity: 'old' },
          'darwin-x64': { asset: 'old', integrity: 'old' },
          'linux-arm64': { asset: 'old', integrity: 'old' },
          'linux-x64': { asset: 'old', integrity: 'old' },
          'win32-x64': { asset: 'old', integrity: 'old' },
        },
        purl: 'pkg:pypi/zizmor@1.0.0',
        version: '1.0.0',
      },
      platformsOnly: {
        platforms: {
          'darwin-arm64': { asset: 'old', integrity: 'old' },
        },
        purl: 'pkg:pypi/zizmor@1.0.0',
        version: '1.0.0',
      },
    },
  }

  assert.deepEqual(await updatePypiRegistryTool(config, 'missing', policy), {
    reason: 'not in config',
    skipped: true,
    tool: 'missing',
    updated: false,
  })
  assert.deepEqual(await updatePypiRegistryTool(config, 'noPurl', policy), {
    reason: 'not in config',
    skipped: true,
    tool: 'noPurl',
    updated: false,
  })
  assert.deepEqual(await updatePypiRegistryTool(config, 'npmTool', policy), {
    reason: 'not a pypi purl',
    skipped: true,
    tool: 'npmTool',
    updated: false,
  })

  // Missing purl.type defaults to '' -> not a pypi purl
  mockState.parsePurlHandler = () => ({ name: 'zizmor' })
  assert.deepEqual(await updatePypiRegistryTool(config, 'noAssets', policy), {
    reason: 'not a pypi purl',
    skipped: true,
    tool: 'noAssets',
    updated: false,
  })
  mockState.parsePurlHandler = defaultParsePurl

  assert.deepEqual(await updatePypiRegistryTool(config, 'noAssets', policy), {
    reason: 'no platform assets or checksum map to update',
    skipped: true,
    tool: 'noAssets',
    updated: false,
  })

  // HTTP failure
  mockState.httpHandler = () => ({ ok: false, text: async () => 'bad' })
  const httpErr = await updatePypiRegistryTool(config, 'platformsOnly', policy)
  assert.equal(httpErr.failed, true)
  assert.match(httpErr.reason, /PyPI error: request failed:/u)

  // Missing release entry in project.releases
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.1.0' },
      releases: {},
    })
  const omittedRelease = await updatePypiRegistryTool(
    config,
    'platformsOnly',
    policy,
  )
  assert.equal(omittedRelease.failed, true)
  assert.match(omittedRelease.reason, /PyPI metadata omitted zizmor@1\.1\.0/u)

  // Already current
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.0.0' },
      releases: {
        '1.0.0': [
          {
            digests: { sha256: sha256Hex('w') },
            filename: 'zizmor-1.0.0-py3-none-macosx_11_0_arm64.whl',
            upload_time_iso_8601: '2026-10-01T00:00:00Z',
            url: 'https://files.pythonhosted.org/arm64.whl',
          },
        ],
      },
    })
  assert.deepEqual(
    await updatePypiRegistryTool(config, 'platformsOnly', policy),
    {
      reason: 'already current',
      skipped: false,
      tool: 'platformsOnly',
      updated: false,
    },
  )

  // Soak skip
  const soakPolicy = makePolicy({
    soakSkipReason: ({ latestVersion }) => `soak skip ${latestVersion}`,
  })
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.2.0' },
      releases: {
        '1.2.0': [
          {
            digests: { sha256: sha256Hex('w') },
            filename: 'zizmor-1.2.0-py3-none-macosx_11_0_arm64.whl',
            upload_time_iso_8601: '2026-11-28T00:00:00Z',
            url: 'https://files.pythonhosted.org/arm64.whl',
          },
        ],
      },
    })
  assert.deepEqual(
    await updatePypiRegistryTool(config, 'platformsOnly', soakPolicy.policy),
    {
      reason: 'soak skip 1.2.0',
      skipped: true,
      tool: 'platformsOnly',
      updated: false,
    },
  )

  // Full update with all 5 platforms, checksums, and non-wheel file ignored
  const armHash = sha256Hex('arm')
  const x64Hash = sha256Hex('x64')
  const lArmHash = sha256Hex('larm')
  const lX64Hash = sha256Hex('lx64')
  const winHash = sha256Hex('win')
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.2.0' },
      releases: {
        '1.2.0': [
          {
            digests: { sha256: sha256Hex('sdist') },
            filename: 'zizmor-1.2.0.tar.gz',
            upload_time_iso_8601: '2026-11-20T10:00:00Z',
            url: 'https://files.pythonhosted.org/zizmor-1.2.0.tar.gz',
          },
          {
            digests: { sha256: armHash },
            filename: 'zizmor-1.2.0-cp312-macosx_11_0_arm64.whl',
            upload_time_iso_8601: '2026-11-19T08:00:00Z',
            url: 'https://files.pythonhosted.org/darwin-arm64.whl',
          },
          {
            digests: { sha256: x64Hash },
            filename: 'zizmor-1.2.0-cp312-macosx_10_12_x86_64.whl',
            upload_time_iso_8601: '2026-11-20T08:00:00Z',
            url: 'https://files.pythonhosted.org/darwin-x64.whl',
          },
          {
            digests: { sha256: lArmHash },
            filename: 'zizmor-1.2.0-cp312-manylinux_2_17_aarch64.whl',
            upload_time_iso_8601: '2026-11-20T09:00:00Z',
            url: 'https://files.pythonhosted.org/linux-arm64.whl',
          },
          {
            digests: { sha256: lX64Hash },
            filename: 'zizmor-1.2.0-cp312-manylinux_2_17_x86_64.whl',
            upload_time_iso_8601: '2026-11-20T09:30:00Z',
            url: 'https://files.pythonhosted.org/linux-x64.whl',
          },
          {
            digests: { sha256: winHash },
            filename: 'zizmor-1.2.0-cp312-win_amd64.whl',
            upload_time_iso_8601: '2026-11-20T09:45:00Z',
            url: 'https://files.pythonhosted.org/win32-x64.whl',
          },
        ],
      },
    })

  const fullResult = await updatePypiRegistryTool(
    config,
    'platformsAndChecksums',
    policy,
  )
  assert.deepEqual(fullResult, {
    reason: '1.0.0 -> 1.2.0',
    skipped: false,
    tool: 'platformsAndChecksums',
    updated: true,
  })
  const updatedTool = config.tools['platformsAndChecksums']!
  assert.equal(updatedTool.version, '1.2.0')
  assert.equal(updatedTool.purl, 'pkg:pypi/zizmor@1.2.0')
  assert.equal(updatedTool.versionDate, '2026-11-19')
  assert.equal(
    updatedTool.platforms?.['darwin-arm64']?.integrity,
    `sha256-${Buffer.from(armHash, 'hex').toString('base64')}`,
  )
  assert.equal(updatedTool.checksums?.['zizmor-1.2.0.tar.gz'], undefined)
  assert.equal(
    updatedTool.checksums?.['zizmor-1.2.0-cp312-win_amd64.whl'],
    winHash,
  )
  assert.equal(bypassCalls.length, 1)

  // platformsOnly (no checksums) and checksumsOnly (no platforms)
  const platformsOnlyResult = await updatePypiRegistryTool(
    config,
    'platformsOnly',
    policy,
  )
  assert.equal(platformsOnlyResult.updated, true)
  assert.equal(config.tools['platformsOnly']?.checksums, undefined)

  const checksumsOnlyResult = await updatePypiRegistryTool(
    config,
    'checksumsOnly',
    policy,
  )
  assert.equal(checksumsOnlyResult.updated, true)
  assert.equal(config.tools['checksumsOnly']?.platforms, undefined)

  // Missing wheel for a configured platform
  config.tools['missingWheel'] = {
    platforms: { 'win32-x64': { asset: 'old', integrity: 'old' } },
    purl: 'pkg:pypi/zizmor@1.0.0',
    version: '1.0.0',
  }
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.3.0' },
      releases: {
        '1.3.0': [
          {
            digests: { sha256: armHash },
            filename: 'zizmor-1.3.0-cp312-macosx_11_0_arm64.whl',
            upload_time_iso_8601: '2026-11-21T00:00:00Z',
            url: 'https://files.pythonhosted.org/arm64.whl',
          },
        ],
      },
    })
  const missingWheel = await updatePypiRegistryTool(
    config,
    'missingWheel',
    policy,
  )
  assert.equal(missingWheel.failed, true)
  assert.match(missingWheel.reason, /PyPI release omitted the win32-x64 wheel/u)

  // Unknown platform key without pattern in PYPI_WHEEL_PATTERNS
  config.tools['unknownPlatform'] = {
    platforms: {
      ['freebsd-x64' as 'win32-x64']: { asset: 'old', integrity: 'old' },
    },
    purl: 'pkg:pypi/zizmor@1.0.0',
    version: '1.0.0',
  }
  const unknownPlatform = await updatePypiRegistryTool(
    config,
    'unknownPlatform',
    policy,
  )
  assert.equal(unknownPlatform.failed, true)
  assert.match(
    unknownPlatform.reason,
    /PyPI release omitted the freebsd-x64 wheel/u,
  )

  // Checksums requested but release has no .whl files
  config.tools['noWheels'] = {
    checksums: { old: 'deadbeef' },
    purl: 'pkg:pypi/zizmor@1.0.0',
    version: '1.0.0',
  }
  mockState.httpHandler = () =>
    jsonResponse({
      info: { version: '1.3.0' },
      releases: {
        '1.3.0': [
          {
            digests: { sha256: sha256Hex('sdist') },
            filename: 'zizmor-1.3.0.tar.gz',
            upload_time_iso_8601: '2026-11-21T00:00:00Z',
            url: 'https://files.pythonhosted.org/zizmor-1.3.0.tar.gz',
          },
        ],
      },
    })
  const noWheels = await updatePypiRegistryTool(config, 'noWheels', policy)
  assert.equal(noWheels.failed, true)
  assert.match(noWheels.reason, /PyPI release omitted wheel files for zizmor/u)
})
