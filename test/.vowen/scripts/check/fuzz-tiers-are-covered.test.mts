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
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface FuzzMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.fuzzTiersAreCovered')
const state: FuzzMockState = {
  debugCalls: [],
  errors: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/fuzz-tiers-are-covered.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fuzz-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:fuzz-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTiersAreCovered')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:fuzz-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTiersAreCovered')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.errors.push(msg),
              warn: msg => s.errors.push(msg),
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:fuzz-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTiersAreCovered')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:fuzz-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.fuzzTiersAreCovered')].isMain
          }
        `,
      }
    }
    if (url === 'mock:fuzz-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fuzzTiersAreCovered')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  detectBun,
  detectFuzzTierSurfaces,
  detectRustFuzz,
  findFuzzTierGaps,
  INFRA_TS_PREFIXES,
  main,
  readFuzzExemption,
} = await import('../../../../.vowen/scripts/check/fuzz-tiers-are-covered.mts')

import type { FuzzTierSurfaces } from '../../../../.vowen/scripts/check/fuzz-tiers-are-covered.mts'

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fuzz-tiers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function baseSurfaces(
  overrides: Partial<FuzzTierSurfaces> = {},
): FuzzTierSurfaces {
  return {
    exempt: false,
    exemptReason: undefined,
    hasCppFuzz: false,
    hasFastCheck: false,
    hasGoFuzz: false,
    hasRustFuzz: false,
    hasVitiate: false,
    isBun: false,
    isCpp: false,
    isGo: false,
    isJsTs: false,
    isRust: false,
    ...overrides,
  }
}

describe('fuzz-tiers-are-covered', () => {
  afterEach(() => {
    state.debugCalls = []
    state.errors = []
  })

  describe('findFuzzTierGaps', () => {
    it('allows exempt repos with a non-blank reason and rejects missing/blank reasons', () => {
      assert.deepEqual(
        findFuzzTierGaps(
          baseSurfaces({
            exempt: true,
            exemptReason: 'pure static metadata repo',
            isJsTs: true,
          }),
        ),
        [],
      )

      const missingReason = findFuzzTierGaps(
        baseSurfaces({ exempt: true, exemptReason: undefined }),
      )
      assert.equal(missingReason.length, 1)
      assert.match(missingReason[0]!, /reason is missing\/blank/)

      const blankReason = findFuzzTierGaps(
        baseSurfaces({ exempt: true, exemptReason: '   \t\n ' }),
      )
      assert.equal(blankReason.length, 1)
      assert.match(blankReason[0]!, /reason is missing\/blank/)
    })

    it('enforces JS/TS tiers separately for bun and node/vitest repos', () => {
      const bunMissing = findFuzzTierGaps(
        baseSurfaces({ isJsTs: true, isBun: true, hasVitiate: true }),
      )
      assert.equal(bunMissing.length, 1)
      assert.match(bunMissing[0]!, /JS\/TS \(bun\)/)

      assert.deepEqual(
        findFuzzTierGaps(
          baseSurfaces({ isJsTs: true, isBun: true, hasFastCheck: true }),
        ),
        [],
      )

      const nodeMissing = findFuzzTierGaps(
        baseSurfaces({ isJsTs: true, isBun: false, hasFastCheck: true }),
      )
      assert.equal(nodeMissing.length, 1)
      assert.match(nodeMissing[0]!, /vitiate coverage-guided lane/)

      assert.deepEqual(
        findFuzzTierGaps(
          baseSurfaces({ isJsTs: true, isBun: false, hasVitiate: true }),
        ),
        [],
      )
    })

    it('reports gaps for Rust, C++, and Go when their fuzz targets are absent', () => {
      const gaps = findFuzzTierGaps(
        baseSurfaces({ isRust: true, isCpp: true, isGo: true }),
      )
      assert.equal(gaps.length, 3)
      assert.match(gaps[0]!, /^Rust:/)
      assert.match(gaps[1]!, /^C\+\+:/)
      assert.match(gaps[2]!, /^Go:/)

      assert.deepEqual(
        findFuzzTierGaps(
          baseSurfaces({
            isRust: true,
            hasRustFuzz: true,
            isCpp: true,
            hasCppFuzz: true,
            isGo: true,
            hasGoFuzz: true,
          }),
        ),
        [],
      )
    })
  })

  describe('readFuzzExemption', () => {
    it('reads valid exemptions and falls back on missing or malformed config', t => {
      const missingRoot = makeTempDir(t)
      assert.deepEqual(readFuzzExemption(missingRoot), {
        exempt: false,
        reason: undefined,
      })

      const invalidRoot = makeTempDir(t)
      writeFile(path.join(invalidRoot, '.config/repo/vowen.json'), '{not-json')
      assert.deepEqual(readFuzzExemption(invalidRoot), {
        exempt: false,
        reason: undefined,
      })

      const nonExemptRoot = makeTempDir(t)
      writeFile(
        path.join(nonExemptRoot, '.config/repo/vowen.json'),
        JSON.stringify({ fuzz: { exempt: 'yes', reason: 123 } }),
      )
      assert.deepEqual(readFuzzExemption(nonExemptRoot), {
        exempt: false,
        reason: undefined,
      })

      const exemptRoot = makeTempDir(t)
      writeFile(
        path.join(exemptRoot, '.config/repo/vowen.json'),
        JSON.stringify({ fuzz: { exempt: true, reason: 'no parser' } }),
      )
      assert.deepEqual(readFuzzExemption(exemptRoot), {
        exempt: true,
        reason: 'no parser',
      })
    })
  })

  describe('detectBun', () => {
    it('detects bunfig.toml, bun test scripts, and ignores invalid or non-bun packages', t => {
      const bunfigRoot = makeTempDir(t)
      writeFile(path.join(bunfigRoot, 'bunfig.toml'), '[test]\n')
      assert.equal(detectBun(bunfigRoot, false), true)

      const noPkgRoot = makeTempDir(t)
      assert.equal(detectBun(noPkgRoot, false), false)

      const bunScriptRoot = makeTempDir(t)
      writeFile(
        path.join(bunScriptRoot, 'package.json'),
        JSON.stringify({ scripts: { test: 'bun test --coverage' } }),
      )
      assert.equal(detectBun(bunScriptRoot, true), true)

      const vitestRoot = makeTempDir(t)
      writeFile(
        path.join(vitestRoot, 'package.json'),
        JSON.stringify({ scripts: { test: 'vitest run' } }),
      )
      assert.equal(detectBun(vitestRoot, true), false)

      const badJsonRoot = makeTempDir(t)
      writeFile(path.join(badJsonRoot, 'package.json'), '{broken')
      assert.equal(detectBun(badJsonRoot, true), false)
    })
  })

  describe('detectRustFuzz', () => {
    it('detects cargo-fuzz targets, proptest deps, and tolerates unreadable Cargo.toml', t => {
      const cargoFuzzRoot = makeTempDir(t)
      writeFile(
        path.join(cargoFuzzRoot, 'fuzz/fuzz_targets/parse.rs'),
        'fn main() {}',
      )
      assert.equal(detectRustFuzz(cargoFuzzRoot), true)

      const proptestRoot = makeTempDir(t)
      writeFile(path.join(proptestRoot, 'fuzz/fuzz_targets/README.md'), 'none')
      writeFile(
        path.join(proptestRoot, 'crates/core/Cargo.toml'),
        '[dev-dependencies]\nproptest = "1.0"\n',
      )
      assert.equal(detectRustFuzz(proptestRoot), true)

      const noProptestRoot = makeTempDir(t)
      writeFile(
        path.join(noProptestRoot, 'Cargo.toml'),
        '[package]\nname = "demo"\n',
      )
      symlinkSync(
        path.join(noProptestRoot, 'missing.toml'),
        path.join(noProptestRoot, 'crates-Cargo.toml'),
      )
      mkdirSync(path.join(noProptestRoot, 'crates/broken'), { recursive: true })
      symlinkSync(
        path.join(noProptestRoot, 'does-not-exist'),
        path.join(noProptestRoot, 'crates/broken/Cargo.toml'),
      )
      assert.equal(detectRustFuzz(noProptestRoot), false)

      assert.equal(
        detectRustFuzz(path.join(noProptestRoot, 'nonexistent-dir')),
        false,
      )
    })
  })

  describe('detectFuzzTierSurfaces', () => {
    it('ignores infra TS prefixes, declaration files, and SKIP_DIRS', t => {
      const root = makeTempDir(t)
      writeFile(path.join(root, 'package.json'), '{}')
      writeFile(path.join(root, 'src/types.d.ts'), 'export type X = string\n')
      writeFile(
        path.join(root, 'node_modules/pkg/index.ts'),
        'export const x = 1\n',
      )
      for (const prefix of INFRA_TS_PREFIXES) {
        writeFile(path.join(root, prefix, 'tool.mts'), 'export const t = 1\n')
      }

      const surfaces = detectFuzzTierSurfaces(root)
      assert.equal(surfaces.isJsTs, false)
      assert.equal(surfaces.isRust, false)
      assert.equal(surfaces.isCpp, false)
      assert.equal(surfaces.isGo, false)
    })

    it('detects JS/TS, C++, Go, Rust, and fuzz targets while handling unreadable files', t => {
      const root = makeTempDir(t)
      writeFile(path.join(root, 'package.json'), '{}')
      writeFile(path.join(root, 'src/index.mts'), 'export const x = 1\n')
      writeFile(path.join(root, 'test/a.fuzz.test.mts'), 'export {}\n')
      writeFile(path.join(root, 'test/b.fuzz.mts'), 'export {}\n')
      writeFile(path.join(root, 'Cargo.toml'), '[package]\nname = "a"\n')
      writeFile(path.join(root, 'go.mod'), 'module example.com/a\n')
      writeFile(
        path.join(root, 'pkg/parser_test.go'),
        'package pkg\nfunc TestPlain(t *testing.T) {}\n',
      )
      writeFile(
        path.join(root, 'pkg/fuzz_test.go'),
        'package pkg\nfunc FuzzParse(f *testing.F) {}\n',
      )
      symlinkSync(
        path.join(root, 'missing_test.go'),
        path.join(root, 'pkg/broken_test.go'),
      )
      writeFile(path.join(root, 'native/lib.cppm'), 'export module lib;\n')
      writeFile(path.join(root, 'native/fuzz_empty.cc'), 'int x = 0;\n')
      writeFile(
        path.join(root, 'native/fuzz_target.cxx'),
        'extern "C" int LLVMFuzzerTestOneInput(const uint8_t*, size_t) { return 0; }\n',
      )
      symlinkSync(
        path.join(root, 'missing.cpp'),
        path.join(root, 'native/fuzz_broken.cpp'),
      )

      const surfaces = detectFuzzTierSurfaces(root)
      assert.equal(surfaces.isJsTs, true)
      assert.equal(surfaces.hasFastCheck, true)
      assert.equal(surfaces.hasVitiate, true)
      assert.equal(surfaces.isRust, true)
      assert.equal(surfaces.hasRustFuzz, false)
      assert.equal(surfaces.isGo, true)
      assert.equal(surfaces.hasGoFuzz, true)
      assert.equal(surfaces.isCpp, true)
      assert.equal(surfaces.hasCppFuzz, true)
    })
  })

  describe('main and entrypoint', () => {
    it('registers runMain on import and logs debug success unless --quiet is set', t => {
      assert.equal(state.runMainCalls.length, 1)
      assert.equal(state.runMainCalls[0]!.meta.json, 'result')

      const root = makeTempDir(t)
      writeFile(path.join(root, 'package.json'), '{}')
      writeFile(path.join(root, 'src/app.mts'), 'export const a = 1\n')
      writeFile(path.join(root, 'test/app.fuzz.mts'), 'export {}\n')
      state.setRepoRoot!(root)

      const prevArgv = process.argv
      t.after(() => {
        process.argv = prevArgv
      })

      process.argv = ['node', 'fuzz-tiers-are-covered.mts']
      state.runMainCalls[0]!.fn()
      assert.equal(state.errors.length, 0)
      assert.equal(state.debugCalls.length, 1)
      assert.equal(state.debugCalls[0]!.ns, 'vowen:check')

      state.debugCalls = []
      process.argv = ['node', 'fuzz-tiers-are-covered.mts', '--quiet']
      main()
      assert.equal(state.debugCalls.length, 0)
    })

    it('logs gaps and sets exitCode = 1 when fuzz coverage is missing', t => {
      const root = makeTempDir(t)
      writeFile(path.join(root, 'package.json'), '{}')
      writeFile(path.join(root, 'src/app.mts'), 'export const a = 1\n')
      state.setRepoRoot!(root)

      const prevArgv = process.argv
      const prevExitCode = process.exitCode
      t.after(() => {
        process.argv = prevArgv
        process.exitCode = prevExitCode
      })

      process.argv = ['node', 'fuzz-tiers-are-covered.mts']
      process.exitCode = undefined
      main()

      assert.equal(process.exitCode, 1)
      assert.equal(state.errors.length, 3)
      assert.match(state.errors[0]!, /Missing fuzz coverage/)
      assert.match(state.errors[1]!, /JS\/TS: no `\*\.fuzz\.mts`/)
      assert.match(state.errors[2]!, /Fix:/)
    })
  })
})
