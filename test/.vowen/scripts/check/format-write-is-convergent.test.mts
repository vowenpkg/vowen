import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { sharedScriptsVowenFormatMtsPath } from '../../../../.vowen/scripts/paths/util.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnInvocation {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface FormatConvergentMockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnCalls: SpawnInvocation[]
  spawnResults: Array<{ status: number | null }>
  stderrWrites: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.formatWriteIsConvergent')
const state: FormatConvergentMockState = {
  isMain: true,
  repoRoot: path.join(os.tmpdir(), 'vowen-format-converge-repo'),
  runMainCalls: [],
  spawnCalls: [],
  spawnResults: [],
  stderrWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/format-write-is-convergent.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:format-converge-spawn' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:format-converge-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:format-converge-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:format-converge-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:format-converge-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:format-converge-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.formatWriteIsConvergent')]
          export function spawnSync(command, args = [], options = {}) {
            s.spawnCalls.push({ command, args, options })
            return s.spawnResults.shift() ?? { status: 0 }
          }
        `,
      }
    }
    if (url === 'mock:format-converge-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.formatWriteIsConvergent')]
          export function writeScriptStderr(chunk) {
            s.stderrWrites.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === 'mock:format-converge-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.formatWriteIsConvergent')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:format-converge-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.formatWriteIsConvergent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:format-converge-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.formatWriteIsConvergent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/format-write-is-convergent.mts')

describe('format-write-is-convergent', () => {
  const expectedTmpPath = path.join(
    os.tmpdir(),
    `format-write-converges-on-repeat-${process.pid}.ts`,
  )
  const expectedFormatPath = sharedScriptsVowenFormatMtsPath(state.repoRoot)

  afterEach(() => {
    state.spawnCalls = []
    state.spawnResults = []
    state.stderrWrites = []
  })

  it('registers entrypoint with runMain and returns 0 when write and check pass', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    state.spawnResults = [{ status: 0 }, { status: 0 }]
    const code = state.runMainCalls[0]!.fn()

    assert.equal(code, 0)
    assert.equal(state.stderrWrites.length, 0)
    assert.equal(existsSync(expectedTmpPath), false)
    assert.deepEqual(state.spawnCalls, [
      {
        command: process.execPath,
        args: [expectedFormatPath, expectedTmpPath],
        options: { stdio: 'pipe' },
      },
      {
        command: process.execPath,
        args: [expectedFormatPath, '--check', expectedTmpPath],
        options: { stdio: 'pipe' },
      },
    ])
  })

  it('returns 1 and skips --check when format write fails or returns null status', () => {
    state.spawnResults = [{ status: 2 }]
    assert.equal(main(), 1)
    assert.equal(state.spawnCalls.length, 1)
    assert.match(state.stderrWrites[0]!, /--write did not converge.*\(exit 2\)/)
    assert.equal(existsSync(expectedTmpPath), false)

    state.spawnCalls = []
    state.stderrWrites = []
    state.spawnResults = [{ status: null }]
    assert.equal(main(), 1)
    assert.match(state.stderrWrites[0]!, /--write did not converge.*\(exit 1\)/)
    assert.equal(existsSync(expectedTmpPath), false)
  })

  it('returns 1 when format --check rejects the written fixture', () => {
    state.spawnResults = [{ status: 0 }, { status: 3 }]
    assert.equal(main(), 1)
    assert.equal(state.spawnCalls.length, 2)
    assert.match(state.stderrWrites[0]!, /--check rejects.*\(exit 3\)/)
    assert.equal(existsSync(expectedTmpPath), false)
  })
})
