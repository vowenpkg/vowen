import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: unknown
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<unknown>
  stderrWrites: string[]
  stdoutWrites: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.pathsAreValid.state')
const state: MockState = {
  repoRoot: '/tmp/mock-vowen-repo',
  runMainCalls: [],
  spawnCalls: [],
  spawnImpl: async () => ({ code: 0, stdout: '', stderr: '' }),
  stderrWrites: [],
  stdoutWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const TARGET_URL = pathToFileURL(
  process.cwd() + '/.vowen/scripts/check/paths-are-valid.mts',
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:paths-valid-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:paths-valid-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:paths-valid-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:paths-valid-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:paths-valid-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:paths-valid-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreValid.state')]
          export function spawn(command, args, options) {
            s.spawnCalls.push({ command, args, options })
            return s.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:paths-valid-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreValid.state')]
          export const REPO_ROOT = s.repoRoot
          export function vowenCheckScript(name) {
            return s.repoRoot + '/.vowen/scripts/check/' + name
          }
        `,
      }
    }
    if (url === 'mock:paths-valid-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreValid.state')]
          export function writeScriptStdout(chunk) {
            s.stdoutWrites.push(String(chunk))
            return true
          }
          export function writeScriptStderr(chunk) {
            s.stderrWrites.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === 'mock:paths-valid-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:paths-valid-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreValid.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { PATH_CHECKS, main } =
  await import('../../../../.vowen/scripts/check/paths-are-valid.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  state.spawnCalls = []
  state.stdoutWrites = []
  state.stderrWrites = []
  state.spawnImpl = async () => ({ code: 0, stdout: '', stderr: '' })
})

describe('paths-are-valid', () => {
  it('registers runMain entrypoint and forwards supported flags per check', async t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.equal(PATH_CHECKS.length, 4)

    process.argv = [
      'node',
      'paths-are-valid.mts',
      '--quiet',
      '--explain',
      '--show-hashes',
      '--self-test',
    ]

    const result = (await state.runMainCalls[0]!.fn()) as {
      exitCode: number
      data: { checks: Array<{ name: string; exitCode: number }> }
    }
    assert.equal(result.exitCode, 0)
    assert.equal(result.data.checks.length, 4)

    assert.deepEqual(state.spawnCalls[0]?.args, [
      `${state.repoRoot}/.vowen/scripts/check/paths-are-canonical.mts`,
      '--quiet',
      '--explain',
      '--show-hashes',
    ])
    assert.deepEqual(state.spawnCalls[1]?.args, [
      `${state.repoRoot}/.vowen/scripts/check/paths-are-constructed-once.mts`,
      '--quiet',
      '--self-test',
    ])
    assert.deepEqual(state.spawnCalls[2]?.args, [
      `${state.repoRoot}/.vowen/scripts/check/paths-are-normalized-before-match-at-commit.mts`,
      '--quiet',
    ])
    assert.deepEqual(state.spawnCalls[3]?.args, [
      `${state.repoRoot}/.vowen/scripts/check/paths-follow-source-domains.mts`,
    ])
    assert.deepEqual(state.spawnCalls[0]?.options, {
      cwd: state.repoRoot,
      stdio: 'pipe',
      stdioString: true,
    })
  })

  it('writes stdout/stderr with normalized trailing newlines when not in --json mode', async () => {
    let idx = 0
    state.spawnImpl = async () => {
      idx += 1
      if (idx === 1) {
        return { code: 0, stdout: 'ok without newline', stderr: '' }
      }
      if (idx === 2) {
        return {
          code: 0,
          stdout: 'ok with newline\n',
          stderr: 'warn without newline',
        }
      }
      if (idx === 3) {
        return { code: 2, stdout: '', stderr: 'err with newline\n' }
      }
      return { code: 0, stdout: 123, stderr: null }
    }

    const result = await main({ argv: [] })
    assert.equal(result.exitCode, 1)
    assert.deepEqual(state.stdoutWrites, [
      'ok without newline\n',
      'ok with newline\n',
    ])
    assert.deepEqual(state.stderrWrites, [
      'warn without newline\n',
      'err with newline\n',
    ])
    assert.deepEqual(result.data, {
      checks: [
        {
          name: 'canonicality',
          exitCode: 0,
          stdout: 'ok without newline',
          stderr: '',
        },
        {
          name: 'construction and inheritance',
          exitCode: 0,
          stdout: 'ok with newline\n',
          stderr: 'warn without newline',
        },
        {
          name: 'normalization',
          exitCode: 2,
          stdout: '',
          stderr: 'err with newline\n',
        },
        {
          name: 'domain layout',
          exitCode: 0,
          stdout: '',
          stderr: '',
        },
      ],
    })
  })

  it('suppresses stdout/stderr writes in --json mode and normalizes invalid codes and thrown errors', async () => {
    let idx = 0
    state.spawnImpl = async () => {
      idx += 1
      if (idx === 1) {
        throw new Error('spawn exploded')
      }
      if (idx === 2) {
        throw 'string error'
      }
      if (idx === 3) {
        return { code: 300, stdout: 'out', stderr: '' }
      }
      return { code: 'ENOENT', stdout: '', stderr: '' }
    }

    const result = await main({ argv: ['--json'] })
    assert.equal(result.exitCode, 1)
    assert.deepEqual(state.stdoutWrites, [])
    assert.deepEqual(state.stderrWrites, [])

    const checks = (
      result.data as {
        checks: Array<{
          name: string
          exitCode: number
          stdout: string
          stderr: string
        }>
      }
    ).checks
    assert.equal(checks[0]?.exitCode, 1)
    assert.match(checks[0]?.stderr ?? '', /spawn exploded/)
    assert.equal(checks[1]?.exitCode, 1)
    assert.equal(checks[1]?.stderr, 'string error')
    assert.equal(checks[2]?.exitCode, 1)
    assert.equal(checks[2]?.stdout, 'out')
    assert.ok((checks[2]?.stderr ?? '').length > 0)
    assert.equal(checks[3]?.exitCode, 1)
    assert.ok((checks[3]?.stderr ?? '').length > 0)
  })
})
