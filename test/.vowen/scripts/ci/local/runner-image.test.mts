import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  spawnCalls: SpawnCall[]
  spawnResult: { code: number | null }
}

const MOCK_KEY = Symbol.for('vowen.test.runnerImageMocks')
const mockState: MockState = {
  spawnCalls: [],
  spawnResult: { code: 0 },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:runner-image-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.runnerImageMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return { ...state.spawnResult, signal: null, stdout: '', stderr: '' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ci/local/runner-image.mts',
      ) &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:runner-image-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { prepareLocalCiRunnerImage } =
  await import('../../../../../.vowen/scripts/ci/local/runner-image.mts')

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-image-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('prepareLocalCiRunnerImage skips when env override, directory Dockerfile, missing Dockerfile, or no COPY lines', async t => {
  const root = makeTempDir(t)
  const baseEnv: NodeJS.ProcessEnv = { PATH: '/usr/bin' }

  // 1. Env override
  const overridden = { LOCAL_CI_RUNNER_IMAGE: 'custom:1' }
  assert.equal(await prepareLocalCiRunnerImage(root, overridden), overridden)

  // 2. Missing .github/local-ci.Dockerfile
  assert.equal(await prepareLocalCiRunnerImage(root, baseEnv), baseEnv)

  // 3. .github/local-ci/Dockerfile exists
  mkdirSync(path.join(root, '.github/local-ci'), { recursive: true })
  writeFileSync(
    path.join(root, '.github/local-ci/Dockerfile'),
    'FROM node:22\n',
  )
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\nCOPY package.json /app/package.json\n',
  )
  assert.equal(await prepareLocalCiRunnerImage(root, baseEnv), baseEnv)

  // 4. .github/local-ci.Dockerfile has no COPY directives
  rmSync(path.join(root, '.github/local-ci'), { recursive: true, force: true })
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\nRUN echo ok\n',
  )
  assert.equal(await prepareLocalCiRunnerImage(root, baseEnv), baseEnv)
})

test('prepareLocalCiRunnerImage rejects unsupported COPY lines and invalid source paths', async t => {
  const root = makeTempDir(t)
  mkdirSync(path.join(root, '.github'), { recursive: true })

  const badDockerfiles = [
    'FROM node:22\nCOPY a b c\n',
    'FROM node:22\nCOPY bad$name /dst\n',
    'FROM node:22\nCOPY ok.txt relative-dst\n',
    'FROM node:22\nCOPY -flag /dst\n',
    'FROM node:22\nCOPY /abs/path /dst\n',
    'FROM node:22\nCOPY ../escape /dst\n',
  ]
  for (const content of badDockerfiles) {
    writeFileSync(path.join(root, '.github/local-ci.Dockerfile'), content)
    await assert.rejects(
      () => prepareLocalCiRunnerImage(root, {}),
      /Local CI build input is unsupported\./,
    )
  }

  // Source pointing to a directory rather than a regular file
  mkdirSync(path.join(root, 'subdir'), { recursive: true })
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\nCOPY subdir /app/subdir\n',
  )
  await assert.rejects(
    () => prepareLocalCiRunnerImage(root, {}),
    /Local CI build input is invalid\./,
  )

  // Symlink escaping repository root
  const outsideDir = makeTempDir(t)
  const outsideFile = path.join(outsideDir, 'secret.txt')
  writeFileSync(outsideFile, 'secret')
  symlinkSync(outsideFile, path.join(root, 'escape.txt'))
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\nCOPY escape.txt /app/escape.txt\n',
  )
  await assert.rejects(
    () => prepareLocalCiRunnerImage(root, {}),
    /Local CI build input is invalid\./,
  )
})

test('prepareLocalCiRunnerImage inspects existing image and skips build when found', async t => {
  const root = makeTempDir(t)
  mkdirSync(path.join(root, '.github'), { recursive: true })
  writeFileSync(path.join(root, 'a.txt'), 'alpha')
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\ncopy a.txt /app/a.txt\nCOPY a.txt /app/a-copy.txt\n',
  )

  const calls: Array<{ args: string[]; stdio: string }> = []
  const env = await prepareLocalCiRunnerImage(
    root,
    { PATH: '/usr/bin' },
    {
      command: async (args, opts) => {
        calls.push({ args, stdio: opts.stdio })
        return { code: 0 }
      },
    },
  )

  assert.equal(Object.getPrototypeOf(env), null)
  assert.match(
    env['LOCAL_CI_RUNNER_IMAGE'] ?? '',
    /^local-ci-runner:[0-9a-f]{24}$/,
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.args[0], 'image')
  assert.equal(calls[0]!.args[1], 'inspect')
  assert.equal(calls[0]!.stdio, 'ignore')
})

test('prepareLocalCiRunnerImage builds image in scratch context and handles build failure', async t => {
  const root = makeTempDir(t)
  mkdirSync(path.join(root, '.github'), { recursive: true })
  mkdirSync(path.join(root, 'nested'), { recursive: true })
  writeFileSync(path.join(root, 'nested/file.txt'), 'content')
  writeFileSync(
    path.join(root, '.github/local-ci.Dockerfile'),
    'FROM node:22\nCOPY nested/file.txt /app/file.txt\n',
  )

  const seenCommands: string[][] = []
  const builtEnv = await prepareLocalCiRunnerImage(
    root,
    { PATH: '/usr/bin' },
    {
      command: async args => {
        seenCommands.push(args)
        return { code: args[0] === 'image' ? 1 : 0 }
      },
    },
  )
  assert.match(
    builtEnv['LOCAL_CI_RUNNER_IMAGE'] ?? '',
    /^local-ci-runner:[0-9a-f]{24}$/,
  )
  assert.equal(seenCommands.length, 2)
  assert.equal(seenCommands[1]![0], 'build')
  assert.equal(seenCommands[1]![1], '-t')
  assert.equal(seenCommands[1]![2], builtEnv['LOCAL_CI_RUNNER_IMAGE'])

  // Build failure throws structured error and cleans up scratch
  await assert.rejects(
    () =>
      prepareLocalCiRunnerImage(
        root,
        {},
        { command: async () => ({ code: 1 }) },
      ),
    /Local CI runner build failed\./,
  )

  // Default command path invokes spawn('docker', ...)
  mockState.spawnCalls = []
  mockState.spawnResult = { code: 0 }
  const defaultEnv = await prepareLocalCiRunnerImage(root, { PATH: '/usr/bin' })
  assert.equal(
    defaultEnv['LOCAL_CI_RUNNER_IMAGE'],
    builtEnv['LOCAL_CI_RUNNER_IMAGE'],
  )
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.command, 'docker')
  assert.equal(mockState.spawnCalls[0]!.options['throws'], false)
})
