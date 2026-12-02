import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RustPinMockState {
  debugCalls: Array<{ ns: string; msg: string }>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  scriptArgs: string[]
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.rustToolchainPinsAreSynced')
const state: RustPinMockState = {
  debugCalls: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/rust-toolchain-pins-are-synced.mts'),
).href
const REAL_PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:rust-pins-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rust-pins-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:rust-pins-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rust-pins-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rust-pins-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:rust-pins-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { repoCompilesRust as realRepoCompilesRust } from '${REAL_PATHS_URL}'
          const s = globalThis[Symbol.for('vowen.test.rustToolchainPinsAreSynced')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
          export const repoCompilesRust = realRepoCompilesRust
        `,
      }
    }
    if (url === 'mock:rust-pins-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rustToolchainPinsAreSynced')]
          export function getScriptArgs() {
            return s.scriptArgs
          }
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:rust-pins-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rustToolchainPinsAreSynced')]
          export function debugNs(ns, msg) {
            s.debugCalls.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:rust-pins-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.rustToolchainPinsAreSynced')].isMain
          }
        `,
      }
    }
    if (url === 'mock:rust-pins-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rustToolchainPinsAreSynced')]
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
  main,
  missingPinExitCode,
  parseRustChannel,
  parseUpdaterToolchain,
  runCheck,
  withRustChannel,
  withUpdaterToolchain,
} =
  await import('../../../../.vowen/scripts/check/rust-toolchain-pins-are-synced.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-pins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): string {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

const TEMPLATE_TOML_REL = 'template/base/conditional/rust/rust-toolchain.toml'
const TEMPLATE_CARGO_REL =
  'template/base/universal/scripts/vowen/update/cargo.mts'
const ROOT_CARGO_REL = 'scripts/vowen/update/cargo.mts'

afterEach(() => {
  state.debugCalls = []
  state.fails = []
  state.scriptArgs = []
  process.exitCode = undefined
})

describe('rust-toolchain-pins-are-synced', () => {
  it('registers entrypoint with runMain when loaded as main module', t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 0)
  })

  it('parses and rewrites rust-toolchain.toml channels and updater constants', () => {
    const toml = '[toolchain]\n  channel = "1.85.0"\ncomponents = ["clippy"]\n'
    assert.equal(parseRustChannel(toml), '1.85.0')
    assert.equal(parseRustChannel('[toolchain]\ncomponents = []\n'), undefined)
    assert.equal(
      withRustChannel(toml, '1.86.0'),
      '[toolchain]\n  channel = "1.86.0"\ncomponents = ["clippy"]\n',
    )
    assert.equal(withRustChannel('no channel\n', '1.86.0'), 'no channel\n')

    const cargo = "const RUST_UPDATER_TOOLCHAIN = '1.85.0'\nexport default 1\n"
    assert.equal(parseUpdaterToolchain(cargo), '1.85.0')
    assert.equal(parseUpdaterToolchain('export default 1\n'), undefined)
    assert.equal(
      withUpdaterToolchain(cargo, '1.86.0'),
      "const RUST_UPDATER_TOOLCHAIN = '1.86.0'\nexport default 1\n",
    )
    assert.equal(withUpdaterToolchain('no pin\n', '1.86.0'), 'no pin\n')
  })

  it('missingPinExitCode returns 0 for JS-only repo and 1 with guidance for Rust repo', t => {
    const jsRepo = makeTempDir(t)
    assert.equal(missingPinExitCode(jsRepo), 0)
    assert.deepEqual(state.fails, [])

    const rustRepo = makeTempDir(t)
    writeRepoFile(
      rustRepo,
      '.config/repo/vowen.json',
      JSON.stringify({ build: { type: 'rust' } }),
    )
    assert.equal(missingPinExitCode(rustRepo), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0] ?? '', /compiles Rust but pins no toolchain/)
  })

  it('runCheck fails when canonical rust-toolchain.toml has no channel', t => {
    const repo = makeTempDir(t)
    writeRepoFile(repo, 'rust-toolchain.toml', '[toolchain]\ncomponents = []\n')
    assert.equal(runCheck(repo), 1)
    assert.match(
      state.fails[0] ?? '',
      /Canonical rust-toolchain\.toml has no `channel`/,
    )
  })

  it('runCheck handles template-canonical repos for JS-only, missing root pin, malformed root pin, and drifted pins with --fix', t => {
    // JS-only repo with template toml and no root toml or cargo.mts passes cleanly.
    const jsRepo = makeTempDir(t)
    writeRepoFile(
      jsRepo,
      TEMPLATE_TOML_REL,
      '[toolchain]\nchannel = "1.86.0"\n',
    )
    assert.equal(runCheck(jsRepo), 0)

    // Rust repo with template toml, missing root toml, and drifted template cargo.mts fails check and repairs with --fix.
    const rustRepo = makeTempDir(t)
    writeRepoFile(
      rustRepo,
      '.config/repo/vowen.json',
      JSON.stringify({ capabilities: { cargo: ['crates/core'] } }),
    )
    writeRepoFile(
      rustRepo,
      TEMPLATE_TOML_REL,
      '[toolchain]\nchannel = "1.86.0"\n',
    )
    const templateCargoAbs = writeRepoFile(
      rustRepo,
      TEMPLATE_CARGO_REL,
      "export const RUST_UPDATER_TOOLCHAIN = '1.84.0'\n",
    )
    chmodSync(templateCargoAbs, 0o444)

    assert.equal(runCheck(rustRepo), 1)
    assert.match(
      state.fails[0] ?? '',
      /rust-toolchain\.toml \(root copy\) — absent/,
    )
    assert.match(state.fails[0] ?? '', /RUST_UPDATER_TOOLCHAIN/)

    assert.equal(runCheck(rustRepo, { fix: true }), 0)
    assert.equal(
      readFileSync(path.join(rustRepo, 'rust-toolchain.toml'), 'utf8'),
      '[toolchain]\nchannel = "1.86.0"\n',
    )
    assert.equal(
      readFileSync(templateCargoAbs, 'utf8'),
      "export const RUST_UPDATER_TOOLCHAIN = '1.86.0'\n",
    )
    // Mirror lock mode (0444) is preserved after writeThroughMirrorLock.
    assert.equal(statSync(templateCargoAbs).mode & 0o777, 0o444)

    // Now everything matches -> returns 0 cleanly.
    assert.equal(runCheck(rustRepo), 0)

    // Malformed root toml & malformed updater file are ignored (no saw -> []).
    writeRepoFile(rustRepo, 'rust-toolchain.toml', '[toolchain]\n')
    chmodSync(templateCargoAbs, 0o644)
    writeFileSync(templateCargoAbs, 'export const OTHER = 1\n', 'utf8')
    assert.equal(runCheck(rustRepo), 0)

    // Drifted root toml channel is detected and fixed.
    writeRepoFile(
      rustRepo,
      'rust-toolchain.toml',
      '[toolchain]\nchannel = "1.80.0"\n',
    )
    assert.equal(runCheck(rustRepo), 1)
    assert.equal(runCheck(rustRepo, { fix: true }), 0)
    assert.equal(
      parseRustChannel(
        readFileSync(path.join(rustRepo, 'rust-toolchain.toml'), 'utf8'),
      ),
      '1.86.0',
    )
  })

  it('runCheck handles member repos (root canonical) with synced and drifted root cargo.mts', t => {
    const member = makeTempDir(t)
    writeRepoFile(
      member,
      'rust-toolchain.toml',
      '[toolchain]\nchannel = "1.87.0"\n',
    )
    writeRepoFile(
      member,
      ROOT_CARGO_REL,
      "export const RUST_UPDATER_TOOLCHAIN = '1.87.0'\n",
    )
    assert.equal(runCheck(member), 0)

    writeRepoFile(
      member,
      ROOT_CARGO_REL,
      "export const RUST_UPDATER_TOOLCHAIN = '1.85.0'\n",
    )
    assert.equal(runCheck(member), 1)
    assert.equal(runCheck(member, { fix: true }), 0)
    assert.equal(
      parseUpdaterToolchain(
        readFileSync(path.join(member, ROOT_CARGO_REL), 'utf8'),
      ),
      '1.87.0',
    )
  })

  it('main parses --fix flag and sets process.exitCode', t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    writeRepoFile(
      repo,
      'rust-toolchain.toml',
      '[toolchain]\nchannel = "1.88.0"\n',
    )
    writeRepoFile(
      repo,
      ROOT_CARGO_REL,
      "export const RUST_UPDATER_TOOLCHAIN = '1.82.0'\n",
    )

    state.scriptArgs = []
    main()
    assert.equal(process.exitCode, 1)

    state.scriptArgs = ['--fix']
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.match(
      state.debugCalls[0]?.msg ?? '',
      /Synced 1 Rust pin\(s\) to "1\.88\.0"/,
    )
  })
})
