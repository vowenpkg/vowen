import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface InstallerMockState {
  agentShieldResult: boolean
  apiTokenResult: { token: string | undefined }
  cargoCalls: unknown[]
  cargoResult: boolean
  checkSkillSpectorResult: boolean
  checkUvResult: boolean
  downloadNpmHandler: (opts: { binaryName: string; spec: string }) => Promise<{
    binaryPath: string
    installed: boolean
  }>
  errors: string[]
  ghAssetOriginOverride: boolean | undefined
  ghReleaseCalls: unknown[]
  ghReleaseResult: boolean
  ghReleaseWithTagCalls: unknown[]
  ghReleaseWithTagResult: boolean
  jactionlintResult: boolean
  logs: string[]
  managedFnoxPathValue: string
  parsePurlHandler: (value: string) => {
    name: string
    namespace?: string
    type: string
    version?: string
  }
  skillSpectorResult: boolean
  spawnHandler: (
    command: string,
    args: readonly string[],
  ) => Promise<{
    code: number
    exitCode: number
    stderr: string
    stdout: string
  }>
  warns: string[]
  whichResult: string | null | undefined
  win32: boolean
  zizmorResult: boolean
  zizmorTool: { version?: string | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.installersMocks')
const mockState: InstallerMockState = {
  agentShieldResult: true,
  apiTokenResult: { token: 'tok-123' },
  cargoCalls: [],
  cargoResult: true,
  checkSkillSpectorResult: true,
  checkUvResult: true,
  downloadNpmHandler: async ({ binaryName }) => ({
    binaryPath: `/dlx/bin/${binaryName}`,
    installed: true,
  }),
  errors: [],
  ghAssetOriginOverride: undefined,
  ghReleaseCalls: [],
  ghReleaseResult: true,
  ghReleaseWithTagCalls: [],
  ghReleaseWithTagResult: true,
  jactionlintResult: true,
  logs: [],
  managedFnoxPathValue: '/rack/fnox/1.0.0/fnox',
  parsePurlHandler: value => {
    if (value.startsWith('pkg:npm/@scope/pkg')) {
      return {
        name: 'pkg',
        namespace: '@scope',
        type: 'npm',
        version: value.includes('@') ? value.split('@')[2] : undefined,
      }
    }
    if (value.startsWith('pkg:pypi/')) {
      return { name: 'ruff', type: 'pypi' }
    }
    return { name: 'tool', type: 'npm' }
  },
  skillSpectorResult: true,
  spawnHandler: async () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: 'zizmor 1.26.1\n',
  }),
  warns: [],
  whichResult: '/usr/local/bin/uv',
  win32: false,
  zizmorResult: true,
  zizmorTool: { version: '1.26.1' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realToolConfigUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/tool-config.mts',
  ),
).href
const realSchemaUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/lib/external-tools-schema.mts'),
).href

const MOCK_SOURCES: Record<string, string> = {
  'mock:inst-agentshield': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runSetupAgentShield() { return state.agentShieldResult }
  `,
  'mock:inst-api-token': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function findApiToken() { return state.apiTokenResult }
  `,
  'mock:inst-cargo': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runSetupCargoInstallTool(config) {
      state.cargoCalls.push(config)
      return state.cargoResult
    }
  `,
  'mock:inst-child-process': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function spawn(command, args) {
      return state.spawnHandler(command, args)
    }
  `,
  'mock:inst-executable': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function whichSync() { return state.whichResult }
  `,
  'mock:inst-github-release': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runInstallGitHubReleaseTool(config) {
      state.ghReleaseCalls.push(config)
      return state.ghReleaseResult
    }
    export async function runInstallGitHubReleaseToolWithTag(config) {
      state.ghReleaseWithTagCalls.push(config)
      return state.ghReleaseWithTagResult
    }
  `,
  'mock:inst-jactionlint': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runSetupJactionlint() {
      return state.jactionlintResult
    }
  `,
  'mock:inst-managed-scanners': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function managedFnoxPath() { return state.managedFnoxPathValue }
  `,
  'mock:inst-npm-dlx': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function downloadNpmPackage(options) {
      return state.downloadNpmHandler(options)
    }
  `,
  'mock:inst-package-url': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function parsePackageUrl(value) {
      return state.parsePurlHandler(value)
    }
  `,
  'mock:inst-platform': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function isWin32() { return state.win32 }
  `,
  'mock:inst-run-all': `
    export async function runSetupAll() { return 0 }
  `,
  'mock:inst-schema': `
    import { isGhAssetOrigin as realIsGhAssetOrigin } from ${JSON.stringify(realSchemaUrl)}
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function isGhAssetOrigin(entry) {
      return state.ghAssetOriginOverride === undefined
        ? realIsGhAssetOrigin(entry)
        : state.ghAssetOriginOverride
    }
  `,
  'mock:inst-script-output': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export function getScriptLogger() {
      return {
        error(msg) { state.errors.push(String(msg)) },
        log(msg) { state.logs.push(String(msg)) },
        warn(msg) { state.warns.push(String(msg)) },
      }
    }
  `,
  'mock:inst-skillspector': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runCheckSkillSpectorVersion() {
      return state.checkSkillSpectorResult
    }
    export async function runSetupSkillSpector() {
      return state.skillSpectorResult
    }
  `,
  'mock:inst-tool-config': `
    import { FNOX, OPENGREP, TRIVY, TRUFFLEHOG, UV } from ${JSON.stringify(realToolConfigUrl)}
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export { FNOX, OPENGREP, TRIVY, TRUFFLEHOG, UV }
    export const ZIZMOR = state.zizmorTool
  `,
  'mock:inst-uv': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function checkPinnedUvVersion() { return state.checkUvResult }
  `,
  'mock:inst-zizmor': `
    const state = globalThis[Symbol.for('vowen.test.installersMocks')]
    export async function runSetupZizmor() { return state.zizmorResult }
  `,
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES[url]
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/installers.mts',
      )
    ) {
      const mapping: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:inst-platform',
        '../../../lib/external-tools-schema.mts': 'mock:inst-schema',
        '../../../process/script-output.mts': 'mock:inst-script-output',
        './agentshield.mts': 'mock:inst-agentshield',
        './api-token.mts': 'mock:inst-api-token',
        './cargo.mts': 'mock:inst-cargo',
        './child-process.mts': 'mock:inst-child-process',
        './executable.mts': 'mock:inst-executable',
        './github-release.mts': 'mock:inst-github-release',
        './jactionlint.mts': 'mock:inst-jactionlint',
        './managed-scanners.mts': 'mock:inst-managed-scanners',
        './npm-dlx.mts': 'mock:inst-npm-dlx',
        './package-url.mts': 'mock:inst-package-url',
        './run-all.mts': 'mock:inst-run-all',
        './skillspector.mts': 'mock:inst-skillspector',
        './tool-config.mts': 'mock:inst-tool-config',
        './uv.mts': 'mock:inst-uv',
        './zizmor.mts': 'mock:inst-zizmor',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  bareVersion,
  checkSkillSpectorVersion,
  checkZizmorVersion,
  findApiToken,
  hostPlatformKey,
  installGitHubReleaseTool,
  installGitHubReleaseToolWithTag,
  pickPlatformEntry,
  releaseTag,
  resolvePlatformEntry,
  setupAgentShield,
  setupCargoInstallTool,
  setupFnox,
  setupJactionlint,
  setupNpmTool,
  setupOpengrep,
  setupSkillSpector,
  setupTrivy,
  setupTrufflehog,
  setupUv,
  setupZizmor,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/installers.mts')
const { UV } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts')

after(() => {
  hooks.deregister()
})

describe('installers.mts', () => {
  beforeEach(() => {
    mockState.agentShieldResult = true
    mockState.apiTokenResult = { token: 'tok-123' }
    mockState.cargoCalls = []
    mockState.cargoResult = true
    mockState.checkSkillSpectorResult = true
    mockState.checkUvResult = true
    mockState.downloadNpmHandler = async ({ binaryName }) => ({
      binaryPath: `/dlx/bin/${binaryName}`,
      installed: true,
    })
    mockState.errors = []
    mockState.ghAssetOriginOverride = undefined
    mockState.ghReleaseCalls = []
    mockState.ghReleaseResult = true
    mockState.ghReleaseWithTagCalls = []
    mockState.ghReleaseWithTagResult = true
    mockState.jactionlintResult = true
    mockState.logs = []
    mockState.managedFnoxPathValue = '/rack/fnox/1.0.0/fnox'
    mockState.parsePurlHandler = value => {
      if (value.startsWith('pkg:npm/@scope/pkg')) {
        return {
          name: 'pkg',
          namespace: '@scope',
          type: 'npm',
          version: value.includes('@', 9) ? value.split('@')[2] : undefined,
        }
      }
      if (value.startsWith('pkg:pypi/')) {
        return { name: 'ruff', type: 'pypi' }
      }
      return { name: 'tool', type: 'npm' }
    }
    mockState.skillSpectorResult = true
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'zizmor 1.26.1\n',
    })
    mockState.warns = []
    mockState.whichResult = '/usr/local/bin/uv'
    mockState.win32 = false
    mockState.zizmorResult = true
    mockState.zizmorTool.version = '1.26.1'
  })

  it('normalizes releaseTag, bareVersion, hostPlatformKey, and platform entries', () => {
    assert.equal(releaseTag('1.26.1'), 'v1.26.1')
    assert.equal(releaseTag('v1.26.1'), 'v1.26.1')
    assert.equal(bareVersion('v1.26.1'), '1.26.1')
    assert.equal(bareVersion('1.26.1'), '1.26.1')

    assert.equal(hostPlatformKey(), `${process.platform}-${process.arch}`)

    assert.equal(pickPlatformEntry(undefined, 'darwin-arm64'), undefined)
    const platforms = {
      'darwin-arm64': { asset: 'tool-darwin.tar.gz', integrity: 'sha512-a' },
      'win32-x64': { asset: 'tool-win64.zip', integrity: 'sha512-b' },
    }
    assert.deepEqual(
      pickPlatformEntry(platforms as never, 'darwin-arm64'),
      platforms['darwin-arm64'],
    )
    assert.deepEqual(
      pickPlatformEntry(platforms as never, 'win32-arm64'),
      platforms['win32-x64'],
    )
    assert.equal(pickPlatformEntry({} as never, 'win32-arm64'), undefined)
    assert.equal(pickPlatformEntry(platforms as never, 'linux-x64'), undefined)

    const resolved = resolvePlatformEntry(platforms as never)
    assert.equal(resolved.platformKey, `${process.platform}-${process.arch}`)
    assert.deepEqual(
      resolved.entry,
      pickPlatformEntry(platforms as never, resolved.platformKey),
    )
  })

  it('checkZizmorVersion handles match, mismatch, missing version, and spawn error', async () => {
    mockState.zizmorTool.version = 'v1.26.1'
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'zizmor 1.26.1\n',
    })
    assert.equal(await checkZizmorVersion('/bin/zizmor'), true)

    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'zizmor 1.0.0\n',
    })
    assert.equal(await checkZizmorVersion('/bin/zizmor'), false)

    mockState.zizmorTool.version = ''
    assert.equal(await checkZizmorVersion('/bin/zizmor'), false)

    mockState.zizmorTool.version = '1.26.1'
    mockState.spawnHandler = async () => {
      throw new Error('ENOENT')
    }
    assert.equal(await checkZizmorVersion('/bin/zizmor'), false)
  })

  it('delegates token, github release, cargo, jactionlint, agentshield, zizmor, and skillspector wrappers', async () => {
    assert.equal(await findApiToken(), 'tok-123')
    mockState.apiTokenResult = { token: undefined }
    assert.equal(await findApiToken(), undefined)

    const ghConfig = {
      binaryNameInArchive: 'trivy',
      displayName: 'Trivy',
      finalBinaryName: 'trivy',
      name: 'trivy',
      tool: {} as never,
    }
    assert.equal(await installGitHubReleaseTool(ghConfig), true)
    assert.equal(mockState.ghReleaseCalls.length, 1)

    assert.equal(
      await installGitHubReleaseToolWithTag({ ...ghConfig, tag: '0.1.0' }),
      true,
    )
    assert.equal(mockState.ghReleaseWithTagCalls.length, 1)

    const cargoConfig = {
      displayName: 'zizmor',
      name: 'zizmor',
      tool: {} as never,
    }
    assert.equal(await setupCargoInstallTool(cargoConfig), true)
    assert.equal(mockState.cargoCalls.length, 1)

    assert.equal(await setupJactionlint(), true)
    assert.deepEqual(mockState.logs, ['=== jactionlint ==='])

    assert.equal(await setupAgentShield(), true)
    mockState.agentShieldResult = false
    assert.equal(await setupAgentShield(), false)

    assert.equal(await setupZizmor(), true)
    assert.equal(await checkSkillSpectorVersion('/bin/skillspector'), true)
    assert.equal(await setupSkillSpector(), true)
  })

  it('setupNpmTool validates purl, formats spec, and logs installed vs cached', async () => {
    // Missing purl
    assert.equal(
      await setupNpmTool({
        displayName: 'NoPurl',
        name: 'nopurl',
        tool: { origin: 'npm' } as never,
      }),
      false,
    )
    assert.match(mockState.warns[0] ?? '', /NoPurl: missing purl/)

    // Non-npm purl
    await assert.rejects(
      () =>
        setupNpmTool({
          displayName: 'PyTool',
          name: 'pytool',
          tool: { origin: 'npm', purl: 'pkg:pypi/ruff' } as never,
        }),
      /PyTool: unsupported PURL type "pypi"/,
    )

    // Namespaced npm package with version from tool, installed: true
    mockState.logs = []
    mockState.downloadNpmHandler = async opts => {
      assert.equal(opts.spec, '@scope/pkg@1.2.3')
      assert.equal(opts.binaryName, 'pkg')
      return { binaryPath: '/dlx/pkg', installed: true }
    }
    assert.equal(
      await setupNpmTool({
        displayName: 'ScopedPkg',
        name: 'pkg',
        tool: {
          origin: 'npm',
          purl: 'pkg:npm/@scope/pkg',
          version: '1.2.3',
        } as never,
      }),
      true,
    )
    assert.equal(mockState.logs[0], '=== ScopedPkg ===')
    assert.equal(mockState.logs[1], 'Installing @scope/pkg@1.2.3 via dlx…')
    assert.equal(mockState.logs[2], 'Installed: /dlx/pkg (1.2.3)')

    // Unscoped package with no version anywhere, installed: false (cached)
    mockState.logs = []
    mockState.downloadNpmHandler = async opts => {
      assert.equal(opts.spec, 'tool')
      return { binaryPath: '/dlx/tool', installed: false }
    }
    assert.equal(
      await setupNpmTool({
        displayName: 'PlainPkg',
        name: 'tool',
        tool: { origin: 'npm', purl: 'pkg:npm/tool' } as never,
      }),
      true,
    )
    assert.equal(mockState.logs[2], 'Cached: /dlx/tool')

    // Version from purl when tool.version is undefined, installed: false with version
    mockState.logs = []
    mockState.downloadNpmHandler = async opts => {
      assert.equal(opts.spec, '@scope/pkg@9.0.0')
      return { binaryPath: '/dlx/pkg', installed: false }
    }
    assert.equal(
      await setupNpmTool({
        displayName: 'PurlVersionPkg',
        name: 'pkg',
        tool: { origin: 'npm', purl: 'pkg:npm/@scope/pkg@9.0.0' } as never,
      }),
      true,
    )
    assert.equal(mockState.logs[2], 'Cached: /dlx/pkg (9.0.0)')
  })

  it('setupOpengrep, setupFnox, setupTrivy, and setupTrufflehog configure GitHub release installs', async () => {
    mockState.win32 = false
    assert.equal(await setupOpengrep(), true)
    assert.equal(
      (mockState.ghReleaseCalls[0] as { binaryNameInArchive: string })
        .binaryNameInArchive,
      'opengrep',
    )

    mockState.win32 = true
    assert.equal(await setupOpengrep(), true)
    assert.equal(
      (mockState.ghReleaseCalls[1] as { binaryNameInArchive: string })
        .binaryNameInArchive,
      'opengrep-core',
    )

    mockState.managedFnoxPathValue = '/rack/fnox/1.0.0/fnox'
    assert.equal(await setupFnox(), true)
    const fnoxCall = mockState.ghReleaseCalls[2] as {
      installDir: string
      skipSystemPathCheck: boolean
    }
    assert.equal(fnoxCall.installDir, '/rack/fnox/1.0.0')
    assert.equal(fnoxCall.skipSystemPathCheck, true)

    assert.equal(await setupTrivy(), true)
    assert.equal(
      (mockState.ghReleaseCalls[3] as { name: string }).name,
      'trivy',
    )

    assert.equal(await setupTrufflehog(), true)
    assert.equal(
      (mockState.ghReleaseCalls[4] as { name: string }).name,
      'trufflehog',
    )
  })

  it('setupUv checks origin, PATH presence, and pinned version', async () => {
    mockState.ghAssetOriginOverride = false
    assert.equal(await setupUv(), false)
    assert.match(mockState.errors[0] ?? '', /expected gh-asset origin/)

    mockState.ghAssetOriginOverride = undefined
    mockState.errors = []
    mockState.logs = []
    mockState.whichResult = '/usr/local/bin/uv'
    mockState.checkUvResult = true
    assert.equal(await setupUv(), true)
    assert.equal(
      mockState.logs[1],
      `Found on PATH: /usr/local/bin/uv (${UV.version})`,
    )

    mockState.errors = []
    mockState.whichResult = undefined
    assert.equal(await setupUv(), false)
    assert.match(mockState.errors[0] ?? '', /uv on PATH does not match/)

    mockState.errors = []
    mockState.whichResult = '/usr/local/bin/uv'
    mockState.checkUvResult = false
    assert.equal(await setupUv(), false)
    assert.match(mockState.errors[0] ?? '', /uv on PATH does not match/)
  })

  it('CLI entrypoint runs runSetupAll via runMain when executed directly', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-installers-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const scriptPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/setup/security/lib/installers.mts',
    )
    const preloadPath = path.join(dir, 'preload.mjs')
    const runAllMockPath = path.join(dir, 'run-all-mock.mjs')

    writeFileSync(
      runAllMockPath,
      'export async function runSetupAll() { return 0 }\n',
    )
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/security/lib/installers.mts') &&
      specifier === './run-all.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(runAllMockPath).href)},
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    )

    const run = spawnSync(
      process.execPath,
      ['--import', preloadPath, scriptPath],
      { encoding: 'utf8' },
    )
    assert.equal(run.status, 0, run.stderr)
  })
})
