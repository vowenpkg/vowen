import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  Config,
  GhCommit,
  GhRelease,
  PlatformKey,
} from '../../../../../.vowen/scripts/setup/security/lib/update-shared.mts'

interface MockRegistryPolicy {
  soakSkipReason: (release: {
    latestVersion: string
    publishedAt: string
  }) => string | undefined
  updateSoakBypass: (
    tool: Record<string, unknown>,
    version: string,
    publishedAt: string,
  ) => void
}

interface UpdateMockState {
  commitHandler: (repo: string, ref: string) => Promise<GhCommit>
  config: Config
  downloadAndHashCalls: string[]
  downloadSriHandler: (url: string) => Promise<string>
  errors: string[]
  files: Map<string, string>
  logs: string[]
  manifestHandler: (release: GhRelease) => Promise<Map<string, string>>
  npmHandler: (
    config: Config,
    toolName: string,
    policy: MockRegistryPolicy,
  ) => Promise<{
    failed?: boolean | undefined
    reason: string
    skipped: boolean
    tool: string
    updated: boolean
  }>
  pypiHandler: (
    config: Config,
    toolName: string,
    policy: MockRegistryPolicy,
  ) => Promise<{
    failed?: boolean | undefined
    reason: string
    skipped: boolean
    tool: string
    updated: boolean
  }>
  readFileErrorPaths: Set<string>
  releaseHandler: (repo: string) => Promise<GhRelease>
  setSoakBypass: (value: boolean) => void
  spawnCalls: Array<{ args: readonly string[]; command: string }>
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
  writeConfigCalls: Config[]
}

const MOCK_KEY = Symbol.for('vowen.test.securityUpdateMocks')
const mockState: UpdateMockState = {
  commitHandler: async () => ({
    commit: { committer: { date: '2020-01-01T00:00:00Z' } },
    sha: 'sha-1',
  }),
  config: { tools: {} },
  downloadAndHashCalls: [],
  downloadSriHandler: async () => 'sha512-downloaded',
  errors: [],
  files: new Map<string, string>(),
  logs: [],
  manifestHandler: async () => new Map<string, string>(),
  npmHandler: async (_config, tool) => ({
    reason: 'already current',
    skipped: false,
    tool,
    updated: false,
  }),
  pypiHandler: async (_config, tool) => ({
    reason: 'already current',
    skipped: false,
    tool,
    updated: false,
  }),
  readFileErrorPaths: new Set<string>(),
  releaseHandler: async () => ({
    assets: [],
    published_at: '2020-01-01T00:00:00Z',
    tag_name: 'v1.0.0',
  }),
  setSoakBypass: () => {},
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  warns: [],
  writeConfigCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realUpdateSharedUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/update-shared.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sec-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityUpdateMocks')]
          export default {
            async readFile(filePath) {
              if (state.readFileErrorPaths.has(filePath)) {
                throw new Error('ENOENT: ' + filePath)
              }
              if (!state.files.has(filePath)) {
                throw new Error('Missing mock file: ' + filePath)
              }
              return state.files.get(filePath)
            },
            async writeFile(filePath, content) {
              state.files.set(filePath, String(content))
            },
          }
        `,
      }
    }
    if (url === 'mock:sec-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityUpdateMocks')]
          const logger = {
            log(msg) { state.logs.push(String(msg)) },
            warn(msg) { state.warns.push(String(msg)) },
            error(msg) { state.errors.push(String(msg)) },
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:sec-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityUpdateMocks')]
          export async function spawn(command, args) {
            state.spawnCalls.push({ command, args })
            return state.spawnHandler(command, args)
          }
        `,
      }
    }
    if (url === 'mock:sec-update-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityUpdateMocks')]
          export function updateNpmRegistryTool(config, toolName, policy) {
            return state.npmHandler(config, toolName, policy)
          }
          export function updatePypiRegistryTool(config, toolName, policy) {
            return state.pypiHandler(config, toolName, policy)
          }
        `,
      }
    }
    if (url === 'mock:sec-update-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            computeSha256,
            DEDICATED_BRANCH_TOOLS,
            formatSoakWindow,
            isOlderThanSoakWindow,
            readSoakWindowMs,
            retargetAssetName,
            SOAK_WINDOW_MS,
            updateSoakWindowMs,
            versionFromTag,
          } from ${JSON.stringify(realUpdateSharedUrl)}
          const state = globalThis[Symbol.for('vowen.test.securityUpdateMocks')]
          export let SOAK_TIME_BYPASS = false
          state.setSoakBypass = value => {
            SOAK_TIME_BYPASS = Boolean(value)
          }
          export async function downloadAndHash(targetUrl) {
            state.downloadAndHashCalls.push(targetUrl)
            return 'hash'
          }
          export async function downloadAndSri(targetUrl) {
            return state.downloadSriHandler(targetUrl)
          }
          export async function fetchChecksumManifest(release) {
            return state.manifestHandler(release)
          }
          export async function ghApiCommit(repo, ref) {
            return state.commitHandler(repo, ref)
          }
          export async function ghApiLatestRelease(repo) {
            return state.releaseHandler(repo)
          }
          export function readConfig() {
            return state.config
          }
          export async function writeConfig(config) {
            state.writeConfigCalls.push(JSON.parse(JSON.stringify(config)))
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/security/update.mts')) {
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:sec-fs-promises' }
      }
      if (specifier === '../../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:sec-logger' }
      }
      if (specifier === './lib/child-process.mts') {
        return { shortCircuit: true, url: 'mock:sec-child-process' }
      }
      if (specifier === './lib/update-registry.mts') {
        return { shortCircuit: true, url: 'mock:sec-update-registry' }
      }
      if (specifier === './lib/update-shared.mts') {
        return { shortCircuit: true, url: 'mock:sec-update-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const {
  findUvLockSoakViolations,
  main,
  reportMainFailure,
  setUvPackageSoakCutoff,
  updateAgentshield,
  updateGithubReleaseTool,
  updateJactionlint,
  updateNpmTool,
  updatePypiWheelTool,
  updateSkillspector,
  updateZizmor,
} = await import('../../../../../.vowen/scripts/setup/security/update.mts')

const securityDir = path.resolve(process.cwd(), '.vowen/scripts/setup/security')
const skillspectorPyproject = path.join(
  securityDir,
  'skillspector',
  'pyproject.toml',
)
const skillspectorLock = path.join(securityDir, 'skillspector', 'uv.lock')
const jactionlintPyproject = path.join(
  securityDir,
  'jactionlint',
  'pyproject.toml',
)
const jactionlintLock = path.join(securityDir, 'jactionlint', 'uv.lock')

const SAMPLE_SKILLSPECTOR_TOML = `[project]
name = "socket-skillspector-pin"
dependencies = ["skillspector"]

[tool.uv]
exclude-newer = "7d"

[tool.uv.sources]
skillspector = { git = "https://github.com/NVIDIA/skillspector.git", rev = "old-sha" }
`

const SAMPLE_JACTIONLINT_TOML = `[project]
name = "socket-jactionlint-pin"
dependencies = ["jactionlint==1.0.0"]

[tool.uv]
exclude-newer = "7d"
`

const OLD_LOCK = `[[package]]
name = "jactionlint"
version = "2.0.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://example.com/a.tar.gz", upload-time = "2020-01-01T00:00:00Z" }
wheels = [{ url = "https://example.com/a.whl", upload-time = "2020-01-01T00:00:00Z" }]
`

function resetMocks(): void {
  mockState.setSoakBypass(false)
  mockState.logs = []
  mockState.warns = []
  mockState.errors = []
  mockState.spawnCalls = []
  mockState.writeConfigCalls = []
  mockState.downloadAndHashCalls = []
  mockState.readFileErrorPaths.clear()
  mockState.files.clear()
  mockState.files.set(skillspectorPyproject, SAMPLE_SKILLSPECTOR_TOML)
  mockState.files.set(skillspectorLock, OLD_LOCK)
  mockState.files.set(jactionlintPyproject, SAMPLE_JACTIONLINT_TOML)
  mockState.files.set(jactionlintLock, OLD_LOCK)
  mockState.config = { tools: {} }
  mockState.commitHandler = async () => ({
    commit: { committer: { date: '2020-01-01T00:00:00Z' } },
    sha: 'sha-1',
  })
  mockState.releaseHandler = async () => ({
    assets: [],
    published_at: '2020-01-01T00:00:00Z',
    tag_name: 'v1.0.0',
  })
  mockState.manifestHandler = async () => new Map<string, string>()
  mockState.downloadSriHandler = async () => 'sha512-downloaded'
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
  mockState.npmHandler = async (_config, tool) => ({
    reason: 'already current',
    skipped: false,
    tool,
    updated: false,
  })
  mockState.pypiHandler = async (_config, tool) => ({
    reason: 'already current',
    skipped: false,
    tool,
    updated: false,
  })
}

test('updateNpmTool and updatePypiWheelTool wire registry policy soak checks and bypass', async () => {
  resetMocks()
  const config: Config = {
    tools: {
      agentshield: {
        origin: 'npm',
        purl: 'pkg:npm/ecc-agentshield@1.0.0',
        soakBypass: {
          published: '2026-01-01',
          removable: '2026-01-08',
          version: '1.0.0',
        },
        version: '1.0.0',
      },
      jactionlint: {
        origin: 'pypi',
        purl: 'pkg:pypi/jactionlint@1.0.0',
        version: '1.0.0',
      },
    },
  }

  const recentIso = new Date(Date.now() - 60_000).toISOString()
  const oldIso = '2020-01-01T00:00:00Z'

  mockState.npmHandler = async (cfg, toolName, policy) => {
    assert.equal(
      policy.soakSkipReason({ latestVersion: '1.1.0', publishedAt: oldIso }),
      undefined,
    )
    const skip = policy.soakSkipReason({
      latestVersion: '1.1.0',
      publishedAt: recentIso,
    })
    assert.match(skip ?? '', /^inside soak time/)

    mockState.setSoakBypass(true)
    assert.equal(
      policy.soakSkipReason({ latestVersion: '1.1.0', publishedAt: recentIso }),
      undefined,
    )
    const tool = cfg.tools[toolName]!
    policy.updateSoakBypass(tool, '1.1.0', recentIso)
    assert.equal(tool.soakBypass?.version, '1.1.0')

    policy.updateSoakBypass(tool, '1.1.0', oldIso)
    assert.equal(tool.soakBypass, undefined)
    return {
      reason: '1.0.0 -> 1.1.0',
      skipped: false,
      tool: toolName,
      updated: true,
    }
  }

  const npmResult = await updateNpmTool(config, 'agentshield')
  assert.equal(npmResult.updated, true)

  mockState.pypiHandler = async (_cfg, toolName, policy) => {
    assert.equal(
      policy.soakSkipReason({ latestVersion: '2.0.0', publishedAt: oldIso }),
      undefined,
    )
    return {
      reason: 'already current',
      skipped: false,
      tool: toolName,
      updated: false,
    }
  }
  const pypiResult = await updatePypiWheelTool(config, 'jactionlint')
  assert.equal(pypiResult.updated, false)
})

test('updateSkillspector handles missing config, current, soak skip, errors, rollback, and success', async () => {
  resetMocks()
  assert.deepEqual(await updateSkillspector({ tools: {} }), {
    reason: 'not in config',
    skipped: true,
    tool: 'skillspector',
    updated: false,
  })

  const config: Config = {
    tools: {
      skillspector: {
        version: 'old-sha',
      },
    },
  }

  // Already current.
  mockState.commitHandler = async () => ({
    commit: { committer: { date: '2020-01-01T00:00:00Z' } },
    sha: 'old-sha',
  })
  assert.deepEqual(await updateSkillspector(config), {
    reason: 'already current',
    skipped: false,
    tool: 'skillspector',
    updated: false,
  })

  // Inside soak time.
  const recentIso = new Date(Date.now() - 60_000).toISOString()
  mockState.commitHandler = async () => ({
    commit: { committer: { date: recentIso } },
    sha: 'new-sha',
  })
  const soakSkipped = await updateSkillspector(config)
  assert.equal(soakSkipped.skipped, true)
  assert.equal(soakSkipped.updated, false)
  assert.match(soakSkipped.reason, /^inside soak time/)

  // Missing rev pin in pyproject.toml.
  mockState.commitHandler = async () => ({
    commit: { committer: { date: '2020-01-01T00:00:00Z' } },
    sha: 'new-sha',
  })
  mockState.files.set(skillspectorPyproject, '[project]\nname = "no-pin"\n')
  const noPinResult = await updateSkillspector(config)
  assert.equal(noPinResult.failed, true)
  assert.match(noPinResult.reason, /rev pin was not found/)

  // uv lock failure rolls back pyproject.toml and uv.lock.
  mockState.files.set(skillspectorPyproject, SAMPLE_SKILLSPECTOR_TOML)
  mockState.files.set(skillspectorLock, 'original-lock')
  mockState.spawnHandler = async () => {
    mockState.files.set(skillspectorLock, 'mutated-lock')
    throw new Error('uv lock failed')
  }
  const spawnFailed = await updateSkillspector(config)
  assert.equal(spawnFailed.failed, true)
  assert.match(spawnFailed.reason, /uv lock failed/)
  assert.equal(
    mockState.files.get(skillspectorPyproject),
    SAMPLE_SKILLSPECTOR_TOML,
  )
  assert.equal(mockState.files.get(skillspectorLock), 'original-lock')

  // uv.lock soak violation triggers rollback too.
  const freshLock = `[[package]]
name = "skillspector"
source = { registry = "https://pypi.org/simple" }
sdist = { upload-time = "${recentIso}" }
`
  mockState.files.set(skillspectorLock, OLD_LOCK)
  mockState.spawnHandler = async () => {
    mockState.files.set(skillspectorLock, freshLock)
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }
  const soakViolated = await updateSkillspector(config)
  assert.equal(soakViolated.failed, true)
  assert.match(soakViolated.reason, /category soak windows/)
  assert.equal(mockState.files.get(skillspectorLock), OLD_LOCK)

  // Success path.
  mockState.spawnHandler = async () => {
    mockState.files.set(skillspectorLock, OLD_LOCK)
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }
  const updated = await updateSkillspector(config)
  assert.deepEqual(updated, {
    reason: 'old-sha -> new-sha',
    skipped: false,
    tool: 'skillspector',
    updated: true,
  })
  assert.equal(config.tools['skillspector']!.version, 'new-sha')
  assert.equal(config.tools['skillspector']!.versionDate, '2020-01-01')
  assert.match(mockState.files.get(skillspectorPyproject)!, /rev = "new-sha"/)
})

test('updateJactionlint handles missing config, noop, pin errors, read failures, rollback, and success', async () => {
  resetMocks()
  assert.deepEqual(await updateJactionlint({ tools: {} }), {
    reason: 'not in config',
    skipped: true,
    tool: 'jactionlint',
    updated: false,
  })

  const config: Config = {
    tools: {
      jactionlint: {
        origin: 'pypi',
        purl: 'pkg:pypi/jactionlint@1.0.0',
        version: '1.0.0',
      },
    },
  }

  // Not updated -> returned directly.
  assert.deepEqual(await updateJactionlint(config), {
    reason: 'already current',
    skipped: false,
    tool: 'jactionlint',
    updated: false,
  })

  mockState.pypiHandler = async cfg => {
    cfg.tools['jactionlint']!.version = '2.0.0'
    return {
      reason: '1.0.0 -> 2.0.0',
      skipped: false,
      tool: 'jactionlint',
      updated: true,
    }
  }

  // Missing pyproject file (originalPyproject and originalLock stay undefined on catch).
  mockState.readFileErrorPaths.add(jactionlintPyproject)
  const readFailed = await updateJactionlint(config)
  assert.equal(readFailed.failed, true)
  assert.match(readFailed.reason, /locked project update failed/)
  assert.equal(config.tools['jactionlint']!.version, '1.0.0')
  mockState.readFileErrorPaths.clear()

  // Missing jactionlint== pin restores toolConfig.
  mockState.files.set(
    jactionlintPyproject,
    '[project]\n[tool.uv]\nexclude-newer = "7d"\n',
  )
  const noPin = await updateJactionlint(config)
  assert.equal(noPin.failed, true)
  assert.match(noPin.reason, /pyproject pin was not found/)
  assert.equal(config.tools['jactionlint']!.version, '1.0.0')

  // Spawn error restores pyproject, lock, and toolConfig.
  mockState.files.set(jactionlintPyproject, SAMPLE_JACTIONLINT_TOML)
  mockState.files.set(jactionlintLock, 'lock-before')
  mockState.spawnHandler = async () => {
    mockState.files.set(jactionlintLock, 'lock-mutated')
    throw new Error('uv crashed')
  }
  const spawnFailed = await updateJactionlint(config)
  assert.equal(spawnFailed.failed, true)
  assert.match(spawnFailed.reason, /uv crashed/)
  assert.equal(
    mockState.files.get(jactionlintPyproject),
    SAMPLE_JACTIONLINT_TOML,
  )
  assert.equal(mockState.files.get(jactionlintLock), 'lock-before')
  assert.equal(config.tools['jactionlint']!.version, '1.0.0')

  // Success with SOAK_TIME_BYPASS = false.
  mockState.files.set(jactionlintLock, OLD_LOCK)
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
  const ok = await updateJactionlint(config)
  assert.equal(ok.updated, true)
  assert.match(
    mockState.files.get(jactionlintPyproject)!,
    /jactionlint==2\.0\.0/,
  )
  assert.match(
    mockState.files.get(jactionlintPyproject)!,
    /exclude-newer-package = \{ jactionlint = "/,
  )

  // Success with SOAK_TIME_BYPASS = true (bypasses jactionlint in uv.lock check).
  mockState.setSoakBypass(true)
  const freshLock = `[[package]]
name = "jactionlint"
source = { registry = "https://pypi.org/simple" }
wheels = [{ upload-time = "${new Date().toISOString()}" }]
`
  mockState.files.set(jactionlintLock, freshLock)
  mockState.pypiHandler = async cfg => {
    cfg.tools['jactionlint']!.version = '3.0.0'
    return {
      reason: '2.0.0 -> 3.0.0',
      skipped: false,
      tool: 'jactionlint',
      updated: true,
    }
  }
  const okBypass = await updateJactionlint(config)
  assert.equal(okBypass.updated, true)
  assert.equal(config.tools['jactionlint']!.version, '3.0.0')
})

test('findUvLockSoakViolations inspects registry packages, timestamps, and bypasses', () => {
  const nowMs = Date.parse('2026-10-20T00:00:00Z')

  assert.deepEqual(findUvLockSoakViolations('version = 1\n'), [])

  const lock = `
[[package]]
name = "local-pkg"
source = { editable = "." }

[[package]]
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "no-artifacts"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "bad-time"
source = { registry = "https://pypi.org/simple" }
sdist = {}

[[package]]
name = "jactionlint"
source = { registry = "https://pypi.org/simple" }
wheels = [{ upload-time = "2026-10-19T12:00:00Z" }]

[[package]]
name = "old-pkg"
source = { registry = "https://pypi.org/simple" }
sdist = { upload-time = "2026-10-01T00:00:00Z" }
`
  const violations = findUvLockSoakViolations(lock, nowMs)
  assert.equal(violations.length, 3)
  assert.match(violations[0]!, /no-artifacts has no registry upload-time/)
  assert.match(violations[1]!, /bad-time has no registry upload-time/)
  assert.match(
    violations[2]!,
    /jactionlint is 0\.50 days old; its category requires 1 days/,
  )

  const bypassed = findUvLockSoakViolations(
    `[[package]]
name = "jactionlint"
source = { registry = "https://pypi.org/simple" }
wheels = [{ upload-time = "2026-10-19T12:00:00Z" }]
`,
    nowMs,
    ['jactionlint'],
  )
  assert.deepEqual(bypassed, [])
})

test('setUvPackageSoakCutoff validates inputs and updates or inserts exclude-newer-package', () => {
  assert.throws(
    () => setUvPackageSoakCutoff('[tool.uv]\n', 'pkg', 'not-a-date'),
    /Invalid uv package soak cutoff/,
  )
  assert.throws(
    () =>
      setUvPackageSoakCutoff(
        '[project]\nname = "x"\n',
        'pkg',
        '2026-10-20T00:00:00Z',
      ),
    /missing its \[tool\.uv\] section/,
  )
  assert.throws(
    () =>
      setUvPackageSoakCutoff(
        '[tool.uv]\nexclude-newer-package = "invalid"\n',
        'pkg',
        '2026-10-20T00:00:00Z',
      ),
    /is not an inline table/,
  )
  assert.throws(
    () => setUvPackageSoakCutoff('[tool.uv]\n', 'pkg', '2026-10-20T00:00:00Z'),
    /missing its exclude-newer setting/,
  )
  assert.throws(
    () =>
      setUvPackageSoakCutoff(
        '[tool.uv]\n[a]]\nexclude-newer = "7d"\n',
        'pkg',
        '2026-10-20T00:00:00Z',
      ),
    /missing its exclude-newer setting/,
  )

  // Updates existing inline table with trailing comment and stops at next section.
  const existingToml = `[tool.uv]
exclude-newer = "7d"
exclude-newer-package = { zed = "2026-01-01T00:00:00Z" } # keep sorted

[tool.uv.sources]
pkg = { git = "https://example.com/pkg.git" }
`
  const updatedExisting = setUvPackageSoakCutoff(
    existingToml,
    'alpha',
    '2026-10-20T00:00:00Z',
  )
  assert.match(
    updatedExisting,
    /exclude-newer-package = \{ alpha = "2026-10-20T00:00:00Z", zed = "2026-01-01T00:00:00Z" \}/,
  )

  // Inserts after exclude-newer when exclude-newer-package is absent.
  const insertToml = `[tool.uv]
exclude-newer = "7d"
`
  const inserted = setUvPackageSoakCutoff(
    insertToml,
    'jactionlint',
    '2026-10-20T00:00:00Z',
  )
  assert.equal(
    inserted,
    `[tool.uv]
exclude-newer = "7d"
exclude-newer-package = { jactionlint = "2026-10-20T00:00:00Z" }
`,
  )
})

test('updateGithubReleaseTool handles missing config, API errors, current, soak skip, missing assets, and updates', async () => {
  resetMocks()
  assert.deepEqual(
    await updateGithubReleaseTool({ tools: {} }, 'zizmor', 'zizmorcore/zizmor'),
    {
      reason: 'not in config',
      skipped: true,
      tool: 'zizmor',
      updated: false,
    },
  )

  // API error.
  mockState.releaseHandler = async () => {
    throw new Error('rate limited')
  }
  const apiErr = await updateGithubReleaseTool(
    {
      tools: {
        zizmor: {
          repository: 'github:zizmorcore/zizmor',
          version: '1.0.0',
        },
      },
    },
    'zizmor',
    'fallback/repo',
  )
  assert.equal(apiErr.failed, true)
  assert.match(apiErr.reason, /API error: rate limited/)

  // Already current.
  mockState.releaseHandler = async () => ({
    assets: [],
    published_at: '2020-01-01T00:00:00Z',
    tag_name: 'v1.0.0',
  })
  const currentConfig: Config = {
    tools: {
      zizmor: { version: '1.0.0' },
    },
  }
  const current = await updateZizmor(currentConfig)
  assert.equal(current.updated, false)
  assert.equal(current.reason, 'already current')
  assert.equal(currentConfig.tools['zizmor']!.tag, 'v1.0.0')
  assert.equal(currentConfig.tools['zizmor']!.versionDate, '2020-01-01')

  // Inside soak window.
  const recentIso = new Date(Date.now() - 60_000).toISOString()
  mockState.releaseHandler = async () => ({
    assets: [],
    published_at: recentIso,
    tag_name: 'v1.1.0',
  })
  const soakSkipped = await updateZizmor({
    tools: { zizmor: { version: '1.0.0' } },
  })
  assert.equal(soakSkipped.skipped, true)
  assert.match(soakSkipped.reason, /^inside soak time/)

  // Incomplete asset integrity (missing platform entry, missing release asset, download error).
  mockState.releaseHandler = async () => ({
    assets: [
      {
        browser_download_url: 'https://example.com/tool-1.1.0-linux.tar.gz',
        name: 'tool-1.1.0-linux.tar.gz',
      },
    ],
    published_at: '2020-01-01T00:00:00Z',
    tag_name: 'v1.1.0',
  })
  mockState.downloadSriHandler = async () => {
    throw new Error('network timeout')
  }
  const badPlatforms = {
    'darwin-arm64': undefined,
    'darwin-x64': {
      asset: 'tool-1.0.0-darwin.tar.gz',
      integrity: 'sha512-old',
    },
    'linux-x64': {
      asset: 'tool-1.0.0-linux.tar.gz',
      integrity: 'sha512-old',
    },
  } as unknown as Partial<
    Record<PlatformKey, { asset: string; integrity: string }>
  >
  const incomplete = await updateGithubReleaseTool(
    {
      tools: {
        fnox: {
          platforms: badPlatforms,
          version: '1.0.0',
        },
      },
    },
    'fnox',
    'jdx/fnox',
  )
  assert.equal(incomplete.failed, true)
  assert.equal(incomplete.reason, 'incomplete asset integrity')
  assert.ok(
    mockState.warns.some(w => w.includes('Platform configuration missing')),
  )
  assert.ok(mockState.warns.some(w => w.includes('Asset not found in release')))
  assert.ok(mockState.warns.some(w => w.includes('Failed to download')))

  // Success with manifest adoption (unchanged) + fallback download (changed).
  mockState.releaseHandler = async () => ({
    assets: [
      {
        browser_download_url: 'https://example.com/tool-1.1.0-darwin.tar.gz',
        name: 'tool-1.1.0-darwin.tar.gz',
      },
      {
        browser_download_url: 'https://example.com/tool-1.1.0-linux.tar.gz',
        name: 'tool-1.1.0-linux.tar.gz',
      },
    ],
    published_at: '2020-01-01T00:00:00Z',
    tag_name: 'v1.1.0',
  })
  mockState.manifestHandler = async () =>
    new Map([['tool-1.1.0-darwin.tar.gz', 'sha256-same']])
  mockState.downloadSriHandler = async () => 'sha512-new-linux-integrity'

  const fullConfig: Config = {
    tools: {
      fnox: {
        platforms: {
          'darwin-arm64': {
            asset: 'tool-1.0.0-darwin.tar.gz',
            integrity: 'sha256-same',
          },
          'linux-x64': {
            asset: 'tool-1.0.0-linux.tar.gz',
            integrity: 'sha512-old-linux',
          },
        },
        version: '1.0.0',
      },
    },
  }
  const ok = await updateGithubReleaseTool(fullConfig, 'fnox', 'jdx/fnox')
  assert.deepEqual(ok, {
    reason: '1.0.0 -> 1.1.0',
    skipped: false,
    tool: 'fnox',
    updated: true,
  })
  assert.equal(fullConfig.tools['fnox']!.version, '1.1.0')
  assert.equal(
    fullConfig.tools['fnox']!.platforms!['darwin-arm64']!.asset,
    'tool-1.1.0-darwin.tar.gz',
  )
  assert.equal(
    fullConfig.tools['fnox']!.platforms!['linux-x64']!.integrity,
    'sha512-new-linux-integrity',
  )

  // Tool with no platforms field (`platforms ?? {}`) also succeeds.
  const noPlatformsConfig: Config = {
    tools: {
      minimal: { version: '1.0.0' },
    },
  }
  const minimalOk = await updateGithubReleaseTool(
    noPlatformsConfig,
    'minimal',
    'org/minimal',
  )
  assert.equal(minimalOk.updated, true)
})

test('main orchestrates all tool lanes, writes config on update, and sets exitCode on failure', async t => {
  resetMocks()
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // Case 1: Nothing updated, nothing failed -> does not writeConfig, logs "No updates needed."
  process.exitCode = undefined
  mockState.config = {
    tools: {
      agentshield: {
        origin: 'npm',
        purl: 'pkg:npm/ecc-agentshield@1.0.0',
        version: '1.0.0',
      },
      jactionlint: {
        origin: 'pypi',
        purl: 'pkg:pypi/jactionlint@1.0.0',
        version: '1.0.0',
      },
      skillspector: { version: 'sha-1' },
      zizmor: {
        origin: 'gh-asset',
        repository: 'github:zizmorcore/zizmor',
        version: '1.0.0',
      },
    },
  }
  await main()
  assert.equal(mockState.writeConfigCalls.length, 0)
  assert.equal(process.exitCode, undefined)
  assert.ok(mockState.logs.includes('No updates needed.'))

  // Case 2: Generic gh-asset + generic npm updated, plus skipped & failed entries.
  resetMocks()
  process.exitCode = undefined
  mockState.config = {
    tools: {
      agentshield: {
        origin: 'npm',
        purl: 'pkg:npm/ecc-agentshield@1.0.0',
        version: '1.0.0',
      },
      'extra-npm': {
        origin: 'npm',
        purl: 'pkg:npm/extra@1.0.0',
        version: '1.0.0',
      },
      fnox: {
        origin: 'gh-asset',
        repository: 'github:jdx/fnox',
        version: '1.0.0',
      },
      'gh-no-repo': { origin: 'gh-asset', version: '1.0.0' },
      jactionlint: {
        origin: 'pypi',
        purl: 'pkg:pypi/jactionlint@1.0.0',
        version: '1.0.0',
      },
      skillspector: { version: 'sha-1' },
      zizmor: {
        origin: 'gh-asset',
        repository: 'github:zizmorcore/zizmor',
        version: '1.0.0',
      },
    },
  }
  mockState.releaseHandler = async repo => {
    if (repo === 'zizmorcore/zizmor') {
      return {
        assets: [],
        published_at: new Date(Date.now() - 60_000).toISOString(),
        tag_name: 'v2.0.0',
      }
    }
    return {
      assets: [],
      published_at: '2020-01-01T00:00:00Z',
      tag_name: 'v1.1.0',
    }
  }
  mockState.npmHandler = async (_cfg, tool) => {
    if (tool === 'extra-npm') {
      return {
        reason: '1.0.0 -> 1.2.0',
        skipped: false,
        tool,
        updated: true,
      }
    }
    return {
      failed: true,
      reason: 'registry timeout',
      skipped: true,
      tool,
      updated: false,
    }
  }
  await main()
  assert.equal(mockState.writeConfigCalls.length, 1)
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.some(l => l.includes('zizmor: SKIPPED')))
  assert.ok(mockState.logs.some(l => l.includes('agentshield: FAILED')))
  assert.ok(mockState.logs.some(l => l.includes('fnox: UPDATED')))
  assert.ok(mockState.logs.some(l => l.includes('extra-npm: UPDATED')))
  assert.ok(mockState.logs.some(l => l.includes('skillspector: CURRENT')))

  // Case 3: Updated without failures clears "No updates needed." and leaves exitCode unset.
  resetMocks()
  process.exitCode = undefined
  mockState.config = {
    tools: {
      agentshield: {
        origin: 'npm',
        purl: 'pkg:npm/ecc-agentshield@1.0.0',
        version: '1.0.0',
      },
      jactionlint: {
        origin: 'pypi',
        purl: 'pkg:pypi/jactionlint@1.0.0',
        version: '1.0.0',
      },
      skillspector: { version: 'sha-1' },
      zizmor: {
        origin: 'gh-asset',
        repository: 'github:zizmorcore/zizmor',
        version: '1.0.0',
      },
    },
  }
  mockState.npmHandler = async (_cfg, tool) => ({
    reason: '1.0.0 -> 1.1.0',
    skipped: false,
    tool,
    updated: true,
  })
  const agentshieldOnly = await updateAgentshield(mockState.config)
  assert.equal(agentshieldOnly.updated, true)
  await main()
  assert.equal(mockState.writeConfigCalls.length, 1)
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.includes('No updates needed.'), false)
})

test('reportMainFailure logs error message and sets exitCode 1', t => {
  resetMocks()
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })
  process.exitCode = undefined
  reportMainFailure(new Error('boom'))
  assert.deepEqual(mockState.errors, ['boom'])
  assert.equal(process.exitCode, 1)
})

test('CLI entrypoint runs main via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sec-update-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/update.mts',
  )
  const sharedMockPath = path.join(dir, 'mock-shared.mjs')
  writeFileSync(
    sharedMockPath,
    `export {
  computeSha256,
  DEDICATED_BRANCH_TOOLS,
  formatSoakWindow,
  isOlderThanSoakWindow,
  readSoakWindowMs,
  retargetAssetName,
  SOAK_WINDOW_MS,
  updateSoakWindowMs,
  versionFromTag,
} from ${JSON.stringify(realUpdateSharedUrl)}
export const SOAK_TIME_BYPASS = false
export async function downloadAndHash() { return '' }
export async function downloadAndSri() { return '' }
export async function fetchChecksumManifest() { return new Map() }
export async function ghApiCommit() {
  return { commit: { committer: { date: '2020-01-01T00:00:00Z' } }, sha: 'sha-1' }
}
export async function ghApiLatestRelease() {
  return { assets: [], published_at: '2020-01-01T00:00:00Z', tag_name: 'v1.0.0' }
}
export function readConfig() {
  return { tools: {} }
}
export async function writeConfig() {}
`,
  )
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/security/update.mts') && specifier === './lib/update-shared.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(sharedMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /No updates needed\./)
})
