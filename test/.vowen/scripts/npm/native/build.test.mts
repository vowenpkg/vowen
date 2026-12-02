import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'

interface RunInheritCall {
  cmd: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv | undefined
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'npm-native-build-root-'))

const MOCK_KEY = Symbol.for('vowen.test.npmNativeBuildMocks')
const mockState: {
  config: Record<string, unknown> | undefined
  matrix: {
    include: Array<{
      customBuild: boolean
      platformId: string
      runner: string
      target: string
    }>
  }
  rootPath: string
  runInheritCalls: RunInheritCall[]
  runInheritImpl: (
    cmd: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv | undefined,
  ) => Promise<number>
} = {
  config: undefined,
  matrix: { include: [] },
  rootPath: tempRoot,
  runInheritCalls: [],
  runInheritImpl: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-build-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeBuildMocks')]
          export function loadVowenConfig() {
            return state.config === undefined ? undefined : { value: state.config }
          }
        `,
      }
    }
    if (url === 'mock:native-build-matrix') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeBuildMocks')]
          export function resolveRepoNapiMatrix() {
            return state.matrix
          }
        `,
      }
    }
    if (url === 'mock:native-build-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeBuildMocks')]
          export const rootPath = state.rootPath
          export async function runInherit(cmd, args, cwd, env) {
            state.runInheritCalls.push({ cmd, args, cwd, env })
            return await state.runInheritImpl(cmd, args, cwd, env)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/npm/native/build.mts')) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:native-build-paths' }
      }
      if (specifier === '../../registry/napi-matrix.mts') {
        return { shortCircuit: true, url: 'mock:native-build-matrix' }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:native-build-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  main,
  resolveNativeBuildPlan,
  runNativeProducer,
  validateNativeBuildOutputs,
} = await import('../../../../../.vowen/scripts/npm/native/build.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function setupRepoScript(
  repoRoot: string,
  relPath = 'scripts/repo/build-native.mts',
): string {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, 'export {}\n')
  return realpathSync(fullPath)
}

test('resolveNativeBuildPlan resolves valid plan and validates target, matrix, config, and script paths', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-native-plan-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const scriptPath = setupRepoScript(dir)
  const matrix = [
    {
      customBuild: true,
      platformId: 'darwin-arm64',
      runner: 'macos-15',
      target: 'darwin-arm64' as const,
    },
    {
      customBuild: false,
      platformId: 'linux-x64',
      runner: 'ubuntu-24.04',
      target: 'linux-x64-gnu' as const,
    },
  ]
  const validConfig = {
    napi: {
      artifactFiles: {
        'addon.node': 'npm/{platformId}/addon.node',
      },
      buildScript: 'scripts/repo/build-native.mts',
    },
  }

  const plan = resolveNativeBuildPlan({
    config: validConfig,
    matrix,
    repoRoot: dir,
    target: 'darwin-arm64',
  })
  assert.deepEqual(plan, {
    outputDirectory: path.join(
      dir,
      '.cache',
      'vowen',
      'native-addons',
      'build',
      'darwin-arm64',
    ),
    outputFiles: ['addon.node'],
    platformId: 'darwin-arm64',
    scriptPath,
    target: 'darwin-arm64',
  })

  // Target validation errors
  for (const badTarget of ['', 'unknown-target', 'wasm32-wasi']) {
    assert.throws(
      () =>
        resolveNativeBuildPlan({
          config: validConfig,
          matrix,
          repoRoot: dir,
          target: badTarget,
        }),
      /Native target is invalid/u,
    )
  }

  // Matrix customBuild validation errors
  for (const target of ['win32-x64-msvc', 'linux-x64-gnu']) {
    assert.throws(
      () =>
        resolveNativeBuildPlan({
          config: validConfig,
          matrix,
          repoRoot: dir,
          target,
        }),
      /Native target is not configured for a custom build/u,
    )
  }

  // Missing or malformed napi config
  for (const badConfig of [
    undefined,
    {},
    { napi: null },
    { napi: [] },
    { napi: 'bad' },
  ]) {
    assert.throws(
      () =>
        resolveNativeBuildPlan({
          config: badConfig as Record<string, unknown> | undefined,
          matrix,
          repoRoot: dir,
          target: 'darwin-arm64',
        }),
      /Native build config is missing/u,
    )
  }

  // Invalid buildScript values
  for (const badScript of [
    undefined,
    123,
    'scripts/other/build.mts',
    'scripts/repo/../escape.mts',
    'scripts/repo/build.js',
  ]) {
    assert.throws(
      () =>
        resolveNativeBuildPlan({
          config: {
            napi: {
              artifactFiles: { 'addon.node': 'npm/{platformId}/addon.node' },
              buildScript: badScript,
            },
          },
          matrix,
          repoRoot: dir,
          target: 'darwin-arm64',
        }),
      /Native build script path is invalid/u,
    )
  }

  // Invalid artifactFiles values
  for (const badArtifacts of [undefined, null, [], {}]) {
    assert.throws(
      () =>
        resolveNativeBuildPlan({
          config: {
            napi: {
              artifactFiles: badArtifacts,
              buildScript: 'scripts/repo/build-native.mts',
            },
          },
          matrix,
          repoRoot: dir,
          target: 'darwin-arm64',
        }),
      /Native artifact names are missing/u,
    )
  }

  // Missing script file on disk
  assert.throws(
    () =>
      resolveNativeBuildPlan({
        config: {
          napi: {
            artifactFiles: { 'addon.node': 'npm/{platformId}/addon.node' },
            buildScript: 'scripts/repo/missing.mts',
          },
        },
        matrix,
        repoRoot: dir,
        target: 'darwin-arm64',
      }),
    /Native build script is unavailable/u,
  )

  // Directory instead of file at buildScript path
  mkdirSync(path.join(dir, 'scripts', 'repo', 'dir-entry.mts'), {
    recursive: true,
  })
  assert.throws(
    () =>
      resolveNativeBuildPlan({
        config: {
          napi: {
            artifactFiles: { 'addon.node': 'npm/{platformId}/addon.node' },
            buildScript: 'scripts/repo/dir-entry.mts',
          },
        },
        matrix,
        repoRoot: dir,
        target: 'darwin-arm64',
      }),
    /Native build script is unavailable/u,
  )

  // Symlink escaping scripts/repo
  const outsideFile = path.join(dir, 'outside.mts')
  writeFileSync(outsideFile, 'export {}\n')
  symlinkSync(outsideFile, path.join(dir, 'scripts', 'repo', 'escape.mts'))
  assert.throws(
    () =>
      resolveNativeBuildPlan({
        config: {
          napi: {
            artifactFiles: { 'addon.node': 'npm/{platformId}/addon.node' },
            buildScript: 'scripts/repo/escape.mts',
          },
        },
        matrix,
        repoRoot: dir,
        target: 'darwin-arm64',
      }),
    /Native build script is unavailable/u,
  )
})

test('validateNativeBuildOutputs enforces exact nonempty file set', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-native-outputs-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const plan = {
    outputDirectory: dir,
    outputFiles: ['a.node', 'b.node'],
    platformId: 'darwin-arm64',
    scriptPath: '/unused',
    target: 'darwin-arm64' as const,
  }

  // Wrong count
  writeFileSync(path.join(dir, 'a.node'), 'data')
  assert.throws(
    () => validateNativeBuildOutputs(plan),
    /Native build output is incomplete/u,
  )

  // Unexpected filename
  writeFileSync(path.join(dir, 'wrong.node'), 'data')
  assert.throws(
    () => validateNativeBuildOutputs(plan),
    /Native build output is invalid/u,
  )
  rmSync(path.join(dir, 'wrong.node'))

  // Empty file
  writeFileSync(path.join(dir, 'b.node'), '')
  assert.throws(
    () => validateNativeBuildOutputs(plan),
    /Native build output is invalid/u,
  )

  // Non-file entry (directory)
  rmSync(path.join(dir, 'b.node'))
  mkdirSync(path.join(dir, 'b.node'))
  assert.throws(
    () => validateNativeBuildOutputs(plan),
    /Native build output is invalid/u,
  )

  // Valid nonempty files
  rmSync(path.join(dir, 'b.node'), { recursive: true })
  writeFileSync(path.join(dir, 'b.node'), 'binary-bytes')
  validateNativeBuildOutputs(plan)
})

test('main executes producer, validates outputs, and handles producer failure and missing NAPI_TARGET', async () => {
  const scriptPath = setupRepoScript(tempRoot)
  mockState.config = {
    napi: {
      artifactFiles: {
        'addon.node': 'npm/{platformId}/addon.node',
      },
      buildScript: 'scripts/repo/build-native.mts',
    },
  }
  mockState.matrix = {
    include: [
      {
        customBuild: true,
        platformId: 'darwin-arm64',
        runner: 'macos-15',
        target: 'darwin-arm64',
      },
    ],
  }

  // Missing NAPI_TARGET fails
  mockState.runInheritCalls.length = 0
  await withEnv({ NAPI_TARGET: undefined }, async () => {
    await assert.rejects(() => main(), /Native target is invalid/u)
  })

  // Non-zero exit code fails with structured error
  mockState.runInheritCalls.length = 0
  mockState.runInheritImpl = async () => 2
  await withEnv({ NAPI_TARGET: 'darwin-arm64' }, async () => {
    await assert.rejects(
      () => main(),
      new RegExp(
        `Native producer failed\\. Where: ${scriptPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`,
        'u',
      ),
    )
  })
  assert.equal(mockState.runInheritCalls.length, 1)
  assert.equal(mockState.runInheritCalls[0]!.cmd, process.execPath)
  assert.equal(mockState.runInheritCalls[0]!.cwd, tempRoot)
  assert.deepEqual(mockState.runInheritCalls[0]!.env, { MBX_REMOTE_URL: '' })

  // Zero exit code + produced artifact passes
  mockState.runInheritCalls.length = 0
  mockState.runInheritImpl = async (_cmd, args) => {
    writeFileSync(path.join(args[2]!, 'addon.node'), 'compiled')
    return 0
  }
  await withEnv({ NAPI_TARGET: 'darwin-arm64' }, async () => {
    await main()
  })
  const expectedOut = path.join(
    tempRoot,
    '.cache',
    'vowen',
    'native-addons',
    'build',
    'darwin-arm64',
    'addon.node',
  )
  assert.equal(readFileSync(expectedOut, 'utf8'), 'compiled')

  // Direct runNativeProducer check
  mockState.runInheritImpl = async () => 0
  const code = await runNativeProducer({
    outputDirectory: path.dirname(expectedOut),
    outputFiles: ['addon.node'],
    platformId: 'darwin-arm64',
    scriptPath,
    target: 'darwin-arm64',
  })
  assert.equal(code, 0)
})

test('native/build.mts CLI handles --describe, --help, and entrypoint execution via --import hooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-native-build-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const cliPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/npm/native/build.mts',
  )
  const cliUrl = pathToFileURL(cliPath).href

  const describeRun = spawnSync(
    process.execPath,
    [cliPath, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'build.mts')

  const helpRun = spawnSync(process.execPath, [cliPath, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: native\/build\.mts/u)

  const repoDir = path.join(dir, 'repo')
  setupRepoScript(repoDir)
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(cliUrl)}
const repoDir = ${JSON.stringify(repoDir)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function loadVowenConfig() {
          return {
            value: {
              napi: {
                buildScript: 'scripts/repo/build-native.mts',
                artifactFiles: { 'addon.node': 'npm/{platformId}/addon.node' },
              },
            },
          }
        }\`,
      }
    }
    if (url === 'mock:cli-matrix') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function resolveRepoNapiMatrix() {
          return {
            include: [{
              customBuild: true,
              platformId: 'darwin-arm64',
              runner: 'macos-15',
              target: 'darwin-arm64',
            }],
          }
        }\`,
      }
    }
    if (url === 'mock:cli-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`import { writeFileSync } from 'node:fs'
import path from 'node:path'
export const rootPath = \${JSON.stringify(repoDir)}
export async function runInherit(_cmd, args) {
  writeFileSync(path.join(args[2], 'addon.node'), 'cli-built')
  return 0
}\`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl) {
      if (specifier === '../../paths.mts') return { shortCircuit: true, url: 'mock:cli-paths' }
      if (specifier === '../../registry/napi-matrix.mts') return { shortCircuit: true, url: 'mock:cli-matrix' }
      if (specifier === '../../registry/shared.mts') return { shortCircuit: true, url: 'mock:cli-shared' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, cliPath],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, NAPI_TARGET: 'darwin-arm64' },
    },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.equal(
    existsSync(
      path.join(
        repoDir,
        '.cache/vowen/native-addons/build/darwin-arm64/addon.node',
      ),
    ),
    true,
  )
})
