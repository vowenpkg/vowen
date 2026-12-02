import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, describe } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface DockerMockState {
  spawnCalls: SpawnCall[]
  spawnResult: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.ci.local.docker.test.mocks')
const mockState: DockerMockState = {
  spawnCalls: [],
  spawnResult: async () => ({ stdout: 'Name: default\nDriver: docker\n' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ci/local/docker.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?local-ci-docker-mock=1'

const childProcessMockSource = `
const state = globalThis[Symbol.for('vowen.ci.local.docker.test.mocks')]
export async function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return await state.spawnResult(command, args, options)
}
`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: childProcessMockSource,
      }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { withLocalDockerBuilder } =
  await import('../../../../../.vowen/scripts/ci/local/docker.mts')

function createDockerConfigDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-docker-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

describe('withLocalDockerBuilder', () => {
  test.beforeEach(() => {
    mockState.spawnCalls.length = 0
    mockState.spawnResult = async () => ({
      stdout: 'Name: default\nDriver: docker\n',
    })
  })

  test('passes through env unchanged when config is missing, homedir fallback is used, or builder alias is unset/buildx', async t => {
    const fakeHome = createDockerConfigDir(t)
    t.mock.method(os, 'homedir', () => fakeHome)

    // Missing DOCKER_CONFIG falls back to os.homedir()/.docker, ENOENT returns {}
    const originalEnv = process.env
    const observedNoConfig = await withLocalDockerBuilder(async env => env)
    assert.equal(observedNoConfig, originalEnv)

    // No builder alias
    const dir = createDockerConfigDir(t)
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ aliases: 'not-an-object' }),
      'utf8',
    )
    const envUnset = { DOCKER_CONFIG: dir }
    assert.equal(
      await withLocalDockerBuilder(async env => env, { env: envUnset }),
      envUnset,
    )

    // builder === 'buildx'
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ aliases: { builder: 'buildx' } }),
      'utf8',
    )
    const envBuildx = { DOCKER_CONFIG: dir }
    assert.equal(
      await withLocalDockerBuilder(async env => env, { env: envBuildx }),
      envBuildx,
    )
  })

  test('rejects invalid config.json contents and non-string builder aliases', async t => {
    const dir = createDockerConfigDir(t)

    // Invalid JSON
    writeFileSync(path.join(dir, 'config.json'), '{bad json', 'utf8')
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
        }),
      /Cannot read Docker configuration/,
    )

    // Valid JSON array instead of object
    writeFileSync(path.join(dir, 'config.json'), '[]', 'utf8')
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
        }),
      /Cannot read Docker configuration/,
    )

    // Non-ENOENT filesystem error (config.json is a directory)
    rmSync(path.join(dir, 'config.json'))
    mkdirSync(path.join(dir, 'config.json'))
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
        }),
      /Cannot read Docker configuration/,
    )

    // Non-string builder alias
    rmSync(path.join(dir, 'config.json'), { recursive: true })
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ aliases: { builder: 42 } }),
      'utf8',
    )
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
        }),
      /Invalid Docker builder alias/,
    )
  })

  test('isolates config, copies contexts, uses default spawn inspect, and cleans scratch', async t => {
    const dir = createDockerConfigDir(t)
    mkdirSync(path.join(dir, 'contexts', 'meta'), { recursive: true })
    writeFileSync(
      path.join(dir, 'contexts', 'meta', 'ctx.json'),
      '{"ok":true}',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        aliases: { builder: 'depot', other: 'keep' },
        cliPluginsExtraDirs: ['/custom/plugins', 123],
        currentContext: 'desktop-linux',
      }),
      'utf8',
    )

    let capturedScratch: string | undefined
    const result = await withLocalDockerBuilder(
      async isolatedEnv => {
        capturedScratch = isolatedEnv['DOCKER_CONFIG']
        assert.ok(capturedScratch && capturedScratch !== dir)
        assert.equal(isolatedEnv['AI_AGENT'], '1')
        assert.equal(
          isolatedEnv['BUILDX_CONFIG'],
          path.join(capturedScratch, 'buildx'),
        )
        assert.equal(isolatedEnv['BUILDX_BUILDER'], 'desktop-linux')

        const writtenConfig = JSON.parse(
          readFileSync(path.join(capturedScratch, 'config.json'), 'utf8'),
        )
        assert.deepEqual(writtenConfig.aliases, { other: 'keep' })
        assert.deepEqual(writtenConfig.cliPluginsExtraDirs, [
          '/custom/plugins',
          path.join(dir, 'cli-plugins'),
        ])
        assert.equal(
          readFileSync(
            path.join(capturedScratch, 'contexts', 'meta', 'ctx.json'),
            'utf8',
          ),
          '{"ok":true}',
        )
        return 'isolated-ok'
      },
      { env: { DOCKER_CONFIG: dir } },
    )

    assert.equal(result, 'isolated-ok')
    assert.ok(capturedScratch)
    assert.equal(existsSync(capturedScratch), false)
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]?.command, 'docker')
    assert.deepEqual(mockState.spawnCalls[0]?.args, [
      'buildx',
      'inspect',
      'desktop-linux',
    ])
  })

  test('supports explicit DOCKER_CONTEXT/BUILDX_BUILDER, missing cliPluginsExtraDirs, and custom inspect', async t => {
    const dir = createDockerConfigDir(t)
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ aliases: { builder: 'cloud' } }),
      'utf8',
    )

    const inspectCalls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
    const result = await withLocalDockerBuilder(
      async isolatedEnv => {
        const scratch = isolatedEnv['DOCKER_CONFIG']!
        const writtenConfig = JSON.parse(
          readFileSync(path.join(scratch, 'config.json'), 'utf8'),
        )
        assert.deepEqual(writtenConfig.cliPluginsExtraDirs, [
          path.join(dir, 'cli-plugins'),
        ])
        return isolatedEnv['BUILDX_BUILDER']
      },
      {
        env: {
          BUILDX_BUILDER: 'custom-builder',
          DOCKER_CONFIG: dir,
          DOCKER_CONTEXT: 'custom-context',
        },
        inspect: async (args, env) => {
          inspectCalls.push({ args, env })
          return 'Name:\tcustom-builder\nDriver:\tdocker \n'
        },
      },
    )

    assert.equal(result, 'custom-builder')
    assert.equal(inspectCalls.length, 1)
    assert.deepEqual(inspectCalls[0]?.args, [
      'buildx',
      'inspect',
      'custom-builder',
    ])
  })

  test('rejects symlinked Docker contexts, inspect failures, and non-docker drivers', async t => {
    const dir = createDockerConfigDir(t)
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ aliases: { builder: 'depot' } }),
      'utf8',
    )
    mkdirSync(path.join(dir, 'contexts'), { recursive: true })
    const targetFile = path.join(dir, 'target.txt')
    writeFileSync(targetFile, 'data', 'utf8')
    symlinkSync(targetFile, path.join(dir, 'contexts', 'link.txt'))
    chmodSync(targetFile, 0o600)

    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
          inspect: async () => 'Driver: docker\n',
        }),
      /Cannot isolate Docker contexts/,
    )

    rmSync(path.join(dir, 'contexts'), { recursive: true })

    // Inspect failure -> default builderName 'default'
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
          inspect: async args => {
            assert.deepEqual(args, ['buildx', 'inspect', 'default'])
            throw new Error('docker failed')
          },
        }),
      /Cannot verify a local Docker builder/,
    )

    // Wrong driver
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
          inspect: async () => 'Driver: docker-container\n',
        }),
      /Local CI requires the current context Docker builder/,
    )

    // Multiple drivers
    await assert.rejects(
      () =>
        withLocalDockerBuilder(async () => 'ok', {
          env: { DOCKER_CONFIG: dir },
          inspect: async () => 'Driver: docker\nDriver: docker\n',
        }),
      /Local CI requires the current context Docker builder/,
    )
  })
})
