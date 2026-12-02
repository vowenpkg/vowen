import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnResponse {
  status: number | null
  stderr?: string | Buffer | undefined
}

interface FuzzSoundnessMockState {
  debugCalls: Array<[string, string]>
  isMain: boolean
  logs: string[]
  fails: string[]
  errors: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnResponse
}

const MOCK_KEY = Symbol.for('vowen.test.fuzzTargetsAreSound')
const state: FuzzSoundnessMockState = {
  debugCalls: [],
  isMain: true,
  logs: [],
  fails: [],
  errors: [],
  repoRoot: '',
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/fuzz-targets-are-sound.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-sound-utils' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-sound-spawn' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-sound-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-sound-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-sound-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:fuzz-sound-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            getDefaultFormatting,
            stringifyWithFormatting,
          } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS_DIR, 'check/_shared/utils.mts')).href)}
          const s = globalThis[Symbol.for('vowen.test.fuzzTargetsAreSound')]
          export function getDefaultLogger() {
            return {
              log: msg => s.logs.push(msg),
              fail: msg => s.fails.push(msg),
              error: msg => s.errors.push(msg),
              warn: msg => s.errors.push(msg),
              step: msg => s.logs.push(msg),
              substep: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:fuzz-sound-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTargetsAreSound')]
          export function spawnSync(command, args = [], options = {}) {
            s.spawnCalls.push({ command, args, options })
            return s.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:fuzz-sound-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTargetsAreSound')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:fuzz-sound-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.fuzzTargetsAreSound')].isMain
          }
        `,
      }
    }
    if (url === 'mock:fuzz-sound-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTargetsAreSound')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  cargoAvailable,
  FUZZ_MANIFEST,
  NO_UNSAFE_SCRIPT,
  planSoundness,
  readInputs,
} = await import('../../../../.vowen/scripts/check/fuzz-targets-are-sound.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fuzz-sound-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function withGlobalDebugNs(t: { after: (fn: () => void) => void }): void {
  const hadKey = Object.hasOwn(globalThis, 'debugNs')
  const previous = (globalThis as Record<PropertyKey, unknown>)['debugNs']
  ;(globalThis as Record<PropertyKey, unknown>)['debugNs'] = (
    ns: string,
    msg: string,
  ) => {
    state.debugCalls.push([ns, msg])
  }
  t.after(() => {
    if (hadKey) {
      ;(globalThis as Record<PropertyKey, unknown>)['debugNs'] = previous
    } else {
      delete (globalThis as Record<PropertyKey, unknown>)['debugNs']
    }
  })
}

describe('fuzz-targets-are-sound', () => {
  const originalExitCode = process.exitCode
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.debugCalls = []
    state.logs = []
    state.fails = []
    state.errors = []
    state.spawnCalls = []
    state.spawnHandler = () => ({ status: 0, stderr: '' })
    process.exitCode = originalExitCode
    process.argv = [...originalArgv]
  })

  it('plans soundness checks across missing manifest, missing script, and cargo availability', () => {
    assert.deepEqual(
      planSoundness({
        hasCargo: true,
        hasFuzzManifest: false,
        hasNoUnsafeScript: false,
      }),
      {
        gaps: [],
        skipReason: `no ${FUZZ_MANIFEST} — this repo does not fuzz Rust.`,
        steps: [],
      },
    )

    assert.deepEqual(
      planSoundness({
        hasCargo: false,
        hasFuzzManifest: true,
        hasNoUnsafeScript: false,
      }),
      {
        gaps: [
          `${FUZZ_MANIFEST} exists but ${NO_UNSAFE_SCRIPT} does not — the Rust fuzz contract requires it.`,
        ],
        steps: [],
      },
    )

    assert.deepEqual(
      planSoundness({
        hasCargo: true,
        hasFuzzManifest: true,
        hasNoUnsafeScript: true,
      }),
      {
        gaps: [],
        steps: ['no-unsafe', 'cargo-lock'],
      },
    )
  })

  it('probes cargo availability and reads filesystem inputs without spawning cargo when manifest is absent', t => {
    const emptyRoot = makeTempDir(t)
    assert.deepEqual(readInputs(emptyRoot), {
      hasCargo: false,
      hasFuzzManifest: false,
      hasNoUnsafeScript: false,
    })
    assert.equal(state.spawnCalls.length, 0)

    const fuzzRoot = makeTempDir(t)
    writeFile(path.join(fuzzRoot, FUZZ_MANIFEST), '[package]\nname = "fuzz"\n')
    writeFile(path.join(fuzzRoot, NO_UNSAFE_SCRIPT), '#!/usr/bin/env bash\n')
    state.spawnHandler = () => ({ status: 0, stderr: '' })

    assert.deepEqual(readInputs(fuzzRoot), {
      hasCargo: true,
      hasFuzzManifest: true,
      hasNoUnsafeScript: true,
    })
    assert.equal(state.spawnCalls.length, 1)
    assert.equal(state.spawnCalls[0]!.command, 'cargo')

    state.spawnHandler = () => ({ status: 1, stderr: '' })
    assert.equal(cargoAvailable(fuzzRoot), false)
  })

  it('skips cleanly and emits --json output via runMain entrypoint', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')
    const runEntry = state.runMainCalls[0]!.fn

    const emptyRoot = makeTempDir(t)
    state.setRepoRoot!(emptyRoot)
    process.argv = ['node', 'fuzz-targets-are-sound.mts']

    runEntry()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [
      `fuzz-targets-are-sound: skipped (no ${FUZZ_MANIFEST} — this repo does not fuzz Rust.)`,
    ])

    const writes: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: unknown) => {
      writes.push(String(chunk))
      return true
    })
    process.argv = ['node', 'fuzz-targets-are-sound.mts', '--json']
    runEntry()
    assert.equal(process.exitCode, 0)
    const parsed = JSON.parse(writes.join('')) as {
      failures: string[]
      plan: { skipReason?: string }
    }
    assert.deepEqual(parsed.failures, [])
    assert.match(parsed.plan.skipReason!, /does not fuzz Rust/)
  })

  it('passes with cargo or notes missing cargo when fuzz checks succeed', t => {
    withGlobalDebugNs(t)
    const runEntry = state.runMainCalls[0]!.fn
    const root = makeTempDir(t)
    writeFile(path.join(root, FUZZ_MANIFEST), '[package]\nname = "fuzz"\n')
    writeFile(path.join(root, NO_UNSAFE_SCRIPT), '#!/usr/bin/env bash\n')
    state.setRepoRoot!(root)

    // With cargo present and both steps passing
    state.spawnHandler = () => ({ status: 0, stderr: '' })
    process.argv = ['node', 'fuzz-targets-are-sound.mts']
    runEntry()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.debugCalls, [
      [
        'vowen:check',
        '[fuzz-targets-are-sound] Rust fuzz targets are sound (2 check(s) ran).',
      ],
    ])
    assert.equal(state.logs.length, 0)

    // Without cargo on PATH
    state.debugCalls = []
    state.spawnHandler = command =>
      command === 'cargo'
        ? { status: 1, stderr: '' }
        : { status: 0, stderr: '' }
    runEntry()
    assert.equal(process.exitCode, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.match(state.logs[0]!, /cargo is not on PATH/)
  })

  it('reports step failures and gaps in both text and --json modes', t => {
    const runEntry = state.runMainCalls[0]!.fn
    const root = makeTempDir(t)
    writeFile(path.join(root, FUZZ_MANIFEST), '[package]\nname = "fuzz"\n')
    writeFile(path.join(root, NO_UNSAFE_SCRIPT), '#!/usr/bin/env bash\n')
    state.setRepoRoot!(root)

    state.spawnHandler = (command, args) => {
      if (command === 'cargo' && args[0] === '--version') {
        return { status: 0, stderr: '' }
      }
      if (command === 'bash') {
        return { status: 1, stderr: 'unannotated unsafe found\n' }
      }
      return { status: 2, stderr: undefined }
    }

    process.argv = ['node', 'fuzz-targets-are-sound.mts']
    runEntry()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /unannotated unsafe found/)
    assert.match(state.fails[1]!, /Cargo\.lock is out of date.*exit 2/)
    assert.match(state.errors[0]!, /Wanted: fuzz targets/)

    const writes: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: unknown) => {
      writes.push(String(chunk))
      return true
    })
    process.argv = ['node', 'fuzz-targets-are-sound.mts', '--json']
    runEntry()
    assert.equal(process.exitCode, 1)
    const parsed = JSON.parse(writes.join('')) as { failures: string[] }
    assert.equal(parsed.failures.length, 2)
  })
})
