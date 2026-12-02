import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as UpdateSharedModule from '../../../../../../.vowen/scripts/setup/security/lib/update-shared.mts'

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-update-shared-test-'),
)
const defaultWorkspaceDir = path.join(tempRoot, 'default-workspace')
mkdirSync(defaultWorkspaceDir, { recursive: true })
writeFileSync(
  path.join(defaultWorkspaceDir, 'pnpm-workspace.yaml'),
  'minimumReleaseAge: 2880\n',
  'utf8',
)
const defaultConfigPath = path.join(defaultWorkspaceDir, 'external-tools.json')
writeFileSync(defaultConfigPath, JSON.stringify({ tools: {} }), 'utf8')

interface MockState {
  configPath: string
  env: Record<string, string | undefined>
  httpDownloadHandler: (
    url: string,
    destPath: string,
    options?: Record<string, unknown>,
  ) => Promise<void>
  httpRequestHandler: (url: string) => Promise<{
    ok: boolean
    text: () => Promise<string>
  }>
  logs: Array<{ level: string; message: string }>
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    exitCode: number
    stdout: string | Buffer
    stderr: string | Buffer
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.updateSharedMocks')
const UPDATE_SHARED_URL = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/update-shared.mts',
  ),
).href

const mockState: MockState = {
  configPath: defaultConfigPath,
  env: {},
  httpDownloadHandler: async (_url, destPath) => {
    writeFileSync(destPath, 'downloaded-content', 'utf8')
  },
  httpRequestHandler: async () => ({
    ok: true,
    text: async () => '',
  }),
  logs: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    exitCode: 0,
    stdout: '{}',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const baseUrl = url.split('?')[0]
    if (baseUrl === 'mock:update-shared-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateSharedMocks')]
          export function errorMessage(err) {
            return err instanceof Error ? err.message : String(err)
          }
          export function getDefaultLogger() {
            return {
              log: msg => state.logs.push({ level: 'log', message: String(msg) }),
              warn: msg => state.logs.push({ level: 'warn', message: String(msg) }),
              error: msg => state.logs.push({ level: 'error', message: String(msg) }),
              success: msg => state.logs.push({ level: 'success', message: String(msg) }),
            }
          }
        `,
      }
    }
    if (baseUrl === 'mock:update-shared-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateSharedMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (baseUrl === 'mock:update-shared-tool-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateSharedMocks')]
          export const SECURITY_TOOLS_CONFIG_PATH = state.configPath
        `,
      }
    }
    if (baseUrl === 'mock:update-shared-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateSharedMocks')]
          export function getEnvValue(key) {
            return state.env[key]
          }
        `,
      }
    }
    if (baseUrl === 'mock:update-shared-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateSharedMocks')]
          export function httpDownload(url, destPath, options) {
            return state.httpDownloadHandler(url, destPath, options)
          }
          export function httpRequest(url) {
            return state.httpRequestHandler(url)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const [parentBase, parentQuery] = (context.parentURL ?? '').split('?')
    const suffix = parentQuery ? `?${parentQuery}` : ''
    if (parentBase === UPDATE_SHARED_URL) {
      if (specifier === './local-helpers.mts') {
        return {
          shortCircuit: true,
          url: `mock:update-shared-local-helpers${suffix}`,
        }
      }
      if (specifier === './child-process.mts') {
        return {
          shortCircuit: true,
          url: `mock:update-shared-child-process${suffix}`,
        }
      }
      if (specifier === './tool-config.mts') {
        return {
          shortCircuit: true,
          url: `mock:update-shared-tool-config${suffix}`,
        }
      }
      if (specifier === '../../../paths/runtime.mts') {
        return {
          shortCircuit: true,
          url: `mock:update-shared-runtime${suffix}`,
        }
      }
      if (
        specifier === './http/download.mts' ||
        specifier === './http/request.mts'
      ) {
        return { shortCircuit: true, url: `mock:update-shared-http${suffix}` }
      }
    }
    return nextResolve(specifier, context)
  },
})

let mod!: typeof UpdateSharedModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.configPath = defaultConfigPath
  mockState.env = {}
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.httpDownloadHandler = async (_url, destPath) => {
    writeFileSync(destPath, 'downloaded-content', 'utf8')
  }
  mockState.httpRequestHandler = async () => ({
    ok: true,
    text: async () => '',
  })
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: '{}',
    stderr: '',
  })
}

test('SOAK_TIME_BYPASS honors all three env var spellings and loads default module', async () => {
  for (const key of [
    'VOWEN_SOAKTIME_BYPASS',
    'VOWEN_SOAK_TIME_BYPASS',
    'VOWEN_SOAK_BYPASS',
  ]) {
    const run = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { SOAK_TIME_BYPASS } from ${JSON.stringify(UPDATE_SHARED_URL)}; if (!SOAK_TIME_BYPASS) process.exit(1);`,
      ],
      {
        env: { ...process.env, [key]: '1' },
        encoding: 'utf8',
      },
    )
    assert.equal(run.status, 0, run.stderr)
  }

  resetMocks()
  mod = (await import(UPDATE_SHARED_URL)) as typeof UpdateSharedModule
  assert.equal(mod.SOAK_WINDOW_MS, 2880 * 60_000)
  assert.equal(mod.SOAK_TIME_BYPASS, false)
})

test('readSoakWindowMs handles missing field, unreadable file, and absent workspace file', () => {
  resetMocks()
  const workspaceFile = path.join(defaultWorkspaceDir, 'pnpm-workspace.yaml')
  const original = readFileSync(workspaceFile, 'utf8')
  try {
    // 1. Present without minimumReleaseAge
    writeFileSync(workspaceFile, 'packages: []\n', 'utf8')
    assert.equal(mod.readSoakWindowMs(), 10_080 * 60_000)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes('Could not read soak time (minimumReleaseAge)'),
      ),
    )

    // 2. Unreadable (directory instead of file -> readFileSync throws EISDIR)
    mockState.logs.length = 0
    rmSync(workspaceFile, { force: true })
    mkdirSync(workspaceFile)
    assert.equal(mod.readSoakWindowMs(), 10_080 * 60_000)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes('Could not read soak time (minimumReleaseAge)'),
      ),
    )

    // 3. Absent in all ancestors -> hits filesystem root and defaults
    mockState.logs.length = 0
    rmSync(workspaceFile, { recursive: true, force: true })
    assert.equal(mod.readSoakWindowMs(), 10_080 * 60_000)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes(
            'pnpm-workspace.yaml not found; defaulting soak time',
          ),
      ),
    )
  } finally {
    rmSync(workspaceFile, { recursive: true, force: true })
    writeFileSync(workspaceFile, original, 'utf8')
  }
})

test('formatSoakWindow formats singular, plural, and fractional day windows', () => {
  assert.equal(mod.formatSoakWindow(1440), '1440 minutes (1 day)')
  assert.equal(mod.formatSoakWindow(10_080), '10080 minutes (7 days)')
  assert.equal(mod.formatSoakWindow(1500), '1500 minutes (1.04 days)')
})

test('updateSoakWindowMs converts tool soak days to milliseconds', () => {
  assert.equal(mod.updateSoakWindowMs('zizmor'), 1 * 1440 * 60_000)
  assert.equal(mod.updateSoakWindowMs('unknown-tool'), 7 * 1440 * 60_000)
})

test('ghApiLatestRelease and ghApiCommit invoke gh cli and parse JSON', async () => {
  resetMocks()
  const releasePayload = {
    tag_name: 'v1.2.3',
    published_at: '2026-01-01T00:00:00Z',
    assets: [
      {
        name: 'tool.tar.gz',
        browser_download_url: 'https://example.test/tool.tar.gz',
      },
    ],
  }
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: JSON.stringify(releasePayload),
    stderr: '',
  })
  const rel1 = await mod.ghApiLatestRelease('owner/repo')
  assert.deepEqual(rel1, releasePayload)

  // Buffer stdout branch in ghApiLatestRelease
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: Buffer.from(JSON.stringify(releasePayload)),
    stderr: '',
  })
  const rel2 = await mod.ghApiLatestRelease('owner/repo')
  assert.deepEqual(rel2, releasePayload)

  const commitPayload = {
    sha: 'abc123',
    commit: { committer: { date: '2026-01-02T00:00:00Z' } },
  }
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: JSON.stringify(commitPayload),
    stderr: '',
  })
  const commit = await mod.ghApiCommit('owner/repo', 'main')
  assert.deepEqual(commit, commitPayload)
  assert.equal(mockState.spawnCalls.length, 3)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'gh',
    args: ['api', 'repos/owner/repo/releases/latest', '--cache', '1h'],
    options: { stdio: 'pipe' },
  })
  assert.deepEqual(mockState.spawnCalls[2], {
    command: 'gh',
    args: ['api', 'repos/owner/repo/commits/main'],
    options: { stdio: 'pipe' },
  })
})

test('isOlderThanSoakWindow, versionFromTag, retargetAssetName, and DEDICATED_BRANCH_TOOLS', () => {
  const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
  const recentDate = new Date(Date.now() - 1000).toISOString()
  assert.equal(mod.isOlderThanSoakWindow(oldDate), true)
  assert.equal(mod.isOlderThanSoakWindow(recentDate), false)
  assert.equal(mod.isOlderThanSoakWindow(recentDate, 500), true)

  assert.equal(mod.versionFromTag('v1.2.3'), '1.2.3')
  assert.equal(mod.versionFromTag('1.2.3'), '1.2.3')

  assert.equal(
    mod.retargetAssetName(
      'trivy_0.73.0_macOS-ARM64.tar.gz',
      'v0.73.0',
      'v0.74.0',
    ),
    'trivy_0.74.0_macOS-ARM64.tar.gz',
  )
  assert.equal(
    mod.retargetAssetName('uv-aarch64-apple-darwin.tar.gz', '0.13.0', '0.13.4'),
    'uv-aarch64-apple-darwin.tar.gz',
  )
  assert.equal(
    mod.retargetAssetName('tool-1.0.0.zip', 'v1.0.0', '1.0.0'),
    'tool-1.0.0.zip',
  )
  assert.equal(mod.retargetAssetName('tool.zip', '', '1.0.0'), 'tool.zip')

  assert.equal(mod.DEDICATED_BRANCH_TOOLS.has('agentshield'), true)
  assert.equal(mod.DEDICATED_BRANCH_TOOLS.has('zizmor'), true)
})

test('readConfig and writeConfig round-trip formatted JSON', async () => {
  resetMocks()
  const nextConfig: UpdateSharedModule.Config = {
    description: 'test tools',
    tools: {
      zizmor: { version: '1.32.0', tag: 'v1.32.0' },
    },
  }
  await mod.writeConfig(nextConfig)
  const raw = readFileSync(defaultConfigPath, 'utf8')
  assert.equal(raw.endsWith('\n'), true)
  assert.deepEqual(mod.readConfig(), nextConfig)
})

test('computeSha256, computeSha512Sri, downloadAndHash, and downloadAndSri', async () => {
  resetMocks()
  const payload = 'hello security tools'
  const sampleFile = path.join(tempRoot, 'sample.bin')
  writeFileSync(sampleFile, payload, 'utf8')

  const expectedSha256 = crypto
    .createHash('sha256')
    .update(payload)
    .digest('hex')
  const expectedSha512Hex = crypto
    .createHash('sha512')
    .update(payload)
    .digest('hex')
  const expectedSri = `sha512-${Buffer.from(expectedSha512Hex, 'hex').toString('base64')}`

  assert.equal(await mod.computeSha256(sampleFile), expectedSha256)
  assert.equal(await mod.computeSha512Sri(sampleFile), expectedSri)

  let downloadedPath = ''
  mockState.httpDownloadHandler = async (_url, destPath) => {
    downloadedPath = destPath
    writeFileSync(destPath, payload, 'utf8')
  }
  assert.equal(
    await mod.downloadAndHash('https://example.test/file'),
    expectedSha256,
  )
  assert.throws(() => readFileSync(downloadedPath))

  assert.equal(
    await mod.downloadAndSri('https://example.test/file'),
    expectedSri,
  )
  assert.throws(() => readFileSync(downloadedPath))

  mockState.httpDownloadHandler = async () => {
    throw new Error('network down')
  }
  await assert.rejects(
    () => mod.downloadAndHash('https://example.test/fail'),
    /network down/,
  )
  await assert.rejects(
    () => mod.downloadAndSri('https://example.test/fail'),
    /network down/,
  )
})

test('parseChecksumManifest parses valid lines and ignores invalid or empty-name lines', () => {
  const hex1 = 'a'.repeat(64)
  const hex2 = '0123456789abcdef'.repeat(4)
  const manifest = [
    '# comment header',
    'shortline',
    `${'z'.repeat(64)} invalid-hex.tar.gz`,
    `${hex1}  tool-darwin.tar.gz`,
    `${hex2} *tool-linux.tar.gz`,
    `${hex1} *`,
    '',
  ].join('\n')

  const parsed = mod.parseChecksumManifest(manifest)
  assert.equal(parsed.size, 2)
  assert.equal(
    parsed.get('tool-darwin.tar.gz'),
    `sha256-${Buffer.from(hex1, 'hex').toString('base64')}`,
  )
  assert.equal(
    parsed.get('tool-linux.tar.gz'),
    `sha256-${Buffer.from(hex2, 'hex').toString('base64')}`,
  )
})

test('fetchChecksumManifest handles missing asset, non-ok response, valid manifest, and errors', async () => {
  resetMocks()
  // No checksum asset
  const emptyMap = await mod.fetchChecksumManifest({
    tag_name: 'v1.0.0',
    published_at: '2026-01-01T00:00:00Z',
    assets: [
      {
        name: 'tool.tar.gz',
        browser_download_url: 'https://example.test/tool.tar.gz',
      },
    ],
  })
  assert.equal(emptyMap.size, 0)

  const releaseWithChecksums: UpdateSharedModule.GhRelease = {
    tag_name: 'v1.0.0',
    published_at: '2026-01-01T00:00:00Z',
    assets: [
      {
        name: 'checksums.txt',
        browser_download_url: 'https://example.test/checksums.txt',
      },
    ],
  }

  // Non-ok HTTP response
  mockState.httpRequestHandler = async () => ({
    ok: false,
    text: async () => '',
  })
  assert.equal((await mod.fetchChecksumManifest(releaseWithChecksums)).size, 0)

  // Ok HTTP response
  const digest = 'b'.repeat(64)
  mockState.httpRequestHandler = async () => ({
    ok: true,
    text: async () => `${digest}  tool.tar.gz\n`,
  })
  const okMap = await mod.fetchChecksumManifest(releaseWithChecksums)
  assert.equal(okMap.size, 1)
  assert.equal(
    okMap.get('tool.tar.gz'),
    `sha256-${Buffer.from(digest, 'hex').toString('base64')}`,
  )

  // Thrown error logs warning and returns empty map
  mockState.httpRequestHandler = async () => {
    throw new Error('timeout')
  }
  const errMap = await mod.fetchChecksumManifest(releaseWithChecksums)
  assert.equal(errMap.size, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('Could not read checksums.txt: timeout'),
    ),
  )
})
