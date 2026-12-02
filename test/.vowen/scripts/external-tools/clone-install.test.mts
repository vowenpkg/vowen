import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import type { ClonedToolSpec } from '../../../../.vowen/scripts/external-tools/clone-install.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface ChildProcessMockState {
  calls: SpawnCall[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => Promise<{ code: number; stderr: string; stdout: string }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.cloneInstall.childProcessState')
const globals = globalThis as Record<symbol, unknown>

const mockState: ChildProcessMockState = {
  calls: [],
  handler: async () => ({ code: 0, stderr: '', stdout: '' }),
}
globals[STATE_SYMBOL] = mockState

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.cloneInstall.childProcessState')
export function spawn(command, args, options) {
  const state = globalThis[sym]
  state.calls.push({ command, args: [...args], options })
  return state.handler(command, args, options)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/clone-install.mts',
      ) &&
      specifier === './child-process.mts'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const { CLONE_FLAGS, cloneAtPinnedSha, installerEnv, readHeadSha } =
  await import('../../../../.vowen/scripts/external-tools/clone-install.mts')

const SAMPLE_SPEC: ClonedToolSpec = {
  ref: 'v1.2.3',
  repository: 'https://github.com/example/tool.git',
  sha: '1111111111111111111111111111111111111111',
  sourceEnvVar: 'TOOL_REPO_URL',
}

test('CLONE_FLAGS enforces shallow single-branch clones', () => {
  assert.deepEqual(CLONE_FLAGS, ['--depth=1', '--single-branch'])
})

test('readHeadSha runs git rev-parse HEAD and trims whitespace', async () => {
  mockState.calls = []
  mockState.handler = async () => ({
    code: 0,
    stderr: '',
    stdout: `  ${SAMPLE_SPEC.sha}\n`,
  })

  const sha = await readHeadSha('/tmp/example-clone')
  assert.equal(sha, SAMPLE_SPEC.sha)
  assert.deepEqual(mockState.calls, [
    {
      args: ['-C', '/tmp/example-clone', 'rev-parse', 'HEAD'],
      command: 'git',
      options: undefined,
    },
  ])
})

test('cloneAtPinnedSha clears stale dir, clones shallowly, and accepts matching HEAD SHA', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clone-install-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const dest = path.join(dir, 'tool-clone')
  mkdirSync(dest, { recursive: true })
  const staleFile = path.join(dest, 'stale.txt')
  writeFileSync(staleFile, 'stale')

  mockState.calls = []
  mockState.handler = async (_cmd, args) => {
    if (args[0] === 'clone') {
      assert.equal(existsSync(staleFile), false)
      mkdirSync(dest, { recursive: true })
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: `${SAMPLE_SPEC.sha}\n` }
  }

  await cloneAtPinnedSha(SAMPLE_SPEC, dest)

  assert.equal(existsSync(dest), true)
  assert.deepEqual(mockState.calls, [
    {
      args: [
        'clone',
        '--depth=1',
        '--single-branch',
        '--branch',
        SAMPLE_SPEC.ref,
        SAMPLE_SPEC.repository,
        dest,
      ],
      command: 'git',
      options: { stdio: 'ignore' },
    },
    {
      args: ['-C', dest, 'rev-parse', 'HEAD'],
      command: 'git',
      options: undefined,
    },
  ])
})

test('cloneAtPinnedSha removes failed clone and throws when HEAD SHA differs from pin', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clone-mismatch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const dest = path.join(dir, 'tool-clone')
  const wrongSha = '2222222222222222222222222222222222222222'

  mockState.calls = []
  mockState.handler = async (_cmd, args) => {
    if (args[0] === 'clone') {
      mkdirSync(dest, { recursive: true })
      writeFileSync(path.join(dest, 'payload.txt'), 'untrusted')
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: `${wrongSha}\n` }
  }

  await assert.rejects(
    () => cloneAtPinnedSha(SAMPLE_SPEC, dest),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /Pinned ref does not match/)
      assert.match(err.message, new RegExp(SAMPLE_SPEC.sha))
      assert.match(err.message, new RegExp(wrongSha))
      assert.match(err.message, new RegExp(SAMPLE_SPEC.ref))
      return true
    },
  )
  assert.equal(existsSync(dest), false)
})

test('cloneAtPinnedSha propagates git clone errors without reading HEAD', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clone-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const dest = path.join(dir, 'tool-clone')
  mockState.calls = []
  mockState.handler = async () => {
    throw new Error('git exited with code 128')
  }

  await assert.rejects(
    () => cloneAtPinnedSha(SAMPLE_SPEC, dest),
    /git exited with code 128/,
  )
  assert.equal(mockState.calls.length, 1)
})

test('installerEnv overrides sourceEnvVar with resolved cloneDir without mutating base', () => {
  const base: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    [SAMPLE_SPEC.sourceEnvVar]: 'https://upstream.invalid/repo.git',
  }
  const relativeCloneDir = path.join('staged', 'tool-clone')
  const env = installerEnv(SAMPLE_SPEC, relativeCloneDir, base)

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    [SAMPLE_SPEC.sourceEnvVar]: path.resolve(relativeCloneDir),
  })
  assert.equal(
    base[SAMPLE_SPEC.sourceEnvVar],
    'https://upstream.invalid/repo.git',
  )
})
