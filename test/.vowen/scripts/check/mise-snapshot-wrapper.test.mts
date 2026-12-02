import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

type SpawnResult = {
  error?: Error | undefined
  signal?: NodeJS.Signals | null | undefined
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.miseSnapshotMocks')
const mockState = {
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
  spawnCalls: [] as Array<{
    args: readonly string[]
    cmd: string
    options: Record<string, unknown>
  }>,
  spawnHandler: null as
    | ((
        cmd: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => SpawnResult)
    | null,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mise-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.miseSnapshotMocks')]
          export function spawnSync(cmd, args, options) {
            state.spawnCalls.push({ cmd, args, options })
            return state.spawnHandler(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:mise-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:mise-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.miseSnapshotMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/mise-snapshot-wrapper.mts',
      )
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:mise-child-process' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mise-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mise-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const prevTestMiseBin = process.env['VOWEN_TEST_MISE_BIN']
process.env['VOWEN_TEST_MISE_BIN'] = 'custom-mise-bin'

await import('../../../../.vowen/scripts/check/mise-snapshot-wrapper.mts')

after(() => {
  if (prevTestMiseBin === undefined) {
    delete process.env['VOWEN_TEST_MISE_BIN']
  } else {
    process.env['VOWEN_TEST_MISE_BIN'] = prevTestMiseBin
  }
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('mise-snapshot-wrapper', () => {
  it('builds, probes, forwards args, and cleans up its temp root on success', t => {
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      assert.equal(mockState.runMainCalls.length, 1)
      assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

      let observedRoot = ''
      let observedToml = ''
      mockState.spawnCalls.length = 0
      mockState.spawnHandler = (_cmd, args, options) => {
        const cwd = String(options['cwd'])
        observedRoot = cwd
        if (args[0] === 'exec') {
          observedToml = readFileSync(path.join(cwd, 'mise.toml'), 'utf8')
          assert.equal(existsSync(path.join(cwd, 'mise.lock')), true)
          assert.equal(existsSync(path.join(cwd, 'entry.cjs')), true)
          return { status: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'reshim') {
          return { status: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'VOWEN_SNAPSHOT_PROBE') {
          assert.equal(options['argv0'], 'vowen-hook-snapshot')
          return { status: 0, stdout: 'VOWEN_SNAPSHOT_OK\n', stderr: '' }
        }
        assert.deepEqual(args, ['PreToolUse', 'probe'])
        assert.equal(options['argv0'], 'vowen-hook-snapshot')
        return { status: 0, stdout: 'PreToolUse probe\n', stderr: '' }
      }

      const code = mockState.runMainCalls[0]!.fn()
      assert.equal(code, 0)
      assert.equal(mockState.spawnCalls.length, 4)
      assert.equal(mockState.spawnCalls[0]?.cmd, 'custom-mise-bin')
      assert.match(observedToml, /\[wrappers\.vowen-hook-snapshot\]/)
      assert.equal(existsSync(observedRoot), false)
      assert.match(
        stdoutChunks.join(''),
        /build, probe, and argument forwarding passed/,
      )
      assert.deepEqual(stderrChunks, [])
    } finally {
      mockState.spawnHandler = null
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })

  it('returns 1 and cleans up on build, reshim, probe, and dispatch failures', t => {
    const stderrChunks: string[] = []
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      const runEntry = mockState.runMainCalls[0]!.fn

      // 1. Build failure via error + status fallback.
      let root = ''
      mockState.spawnHandler = (_cmd, _args, options) => {
        root = String(options['cwd'])
        return { error: new Error('spawn failed'), status: null }
      }
      assert.equal(runEntry(), 1)
      assert.equal(existsSync(root), false)
      assert.match(stderrChunks.join(''), /snapshot build failed: spawn failed/)

      stderrChunks.length = 0
      mockState.spawnHandler = () => ({ status: 2 })
      assert.equal(runEntry(), 1)
      assert.match(stderrChunks.join(''), /snapshot build failed: 2/)

      // 2. Reshim failure.
      stderrChunks.length = 0
      mockState.spawnHandler = (_cmd, args) => {
        if (args[0] === 'exec') {
          return { status: 0, stdout: '', stderr: '' }
        }
        return { status: 1, stderr: 'reshim failed' }
      }
      assert.equal(runEntry(), 1)
      assert.match(stderrChunks.join(''), /shim creation failed: reshim failed/)

      // 3. Probe failure (unexpected stdout).
      stderrChunks.length = 0
      mockState.spawnHandler = (_cmd, args) => {
        if (args[0] === 'exec' || args[0] === 'reshim') {
          return { status: 0, stdout: '', stderr: '' }
        }
        return { status: 0, stdout: 'NOT_OK\n', stderr: '' }
      }
      assert.equal(runEntry(), 1)
      assert.match(stderrChunks.join(''), /wrapper probe failed/)

      // 4. Dispatch argument forwarding failure.
      stderrChunks.length = 0
      mockState.spawnHandler = (_cmd, args) => {
        if (args[0] === 'exec' || args[0] === 'reshim') {
          return { status: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'VOWEN_SNAPSHOT_PROBE') {
          return { status: 0, stdout: 'VOWEN_SNAPSHOT_OK\n', stderr: '' }
        }
        return { status: 1, stdout: 'wrong', stderr: 'bad args' }
      }
      assert.equal(runEntry(), 1)
      assert.match(stderrChunks.join(''), /wrapper did not pass arguments/)
    } finally {
      mockState.spawnHandler = null
      stderrMock.mock.restore()
    }
  })
})
