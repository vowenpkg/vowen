import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockSpawnSyncResult {
  status: number | null
  stdout: string | Buffer
}

interface MockState {
  logWrites: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => MockSpawnSyncResult
  stderrWrites: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.pathsNormalizedAtCommit.state')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-paths-normalized-commit-'),
)

const state: MockState = {
  logWrites: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '' }),
  stderrWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/paths-are-normalized-before-match-at-commit.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:norm-commit-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:norm-commit-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:norm-commit-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:norm-commit-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:norm-commit-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:norm-commit-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsNormalizedAtCommit.state')]
          export function spawnSync(command, args, options) {
            return s.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:norm-commit-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsNormalizedAtCommit.state')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:norm-commit-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsNormalizedAtCommit.state')]
          export function getScriptLogger() {
            return {
              write(msg) { s.logWrites.push(String(msg)) },
            }
          }
          export function writeScriptStderr(msg) {
            s.stderrWrites.push(String(msg))
            return true
          }
        `,
      }
    }
    if (url === 'mock:norm-commit-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:norm-commit-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsNormalizedAtCommit.state')]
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
  hasNearbyNormalizeCall,
  hasNormalizeAssignment,
  isLintSuppressed,
  isPathVarNormalized,
  main,
  scan,
} =
  await import('../../../../.vowen/scripts/check/paths-are-normalized-before-match-at-commit.mts')

const savedExitCode = process.exitCode

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
  process.exitCode = savedExitCode
})

beforeEach(() => {
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
  state.logWrites = []
  state.stderrWrites = []
  state.spawnSyncImpl = () => ({ status: 0, stdout: '' })
  process.exitCode = savedExitCode
})

function writeRepoFile(relPath: string, content: string): void {
  const abs = path.join(tempRepoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

describe('helper predicates', () => {
  it('isLintSuppressed detects inline and next-line suppression comments', () => {
    const lines = [
      'const a = filePath.split("/")',
      '// oxlint-disable-next-line socket/paths-are-normalized-before-match-at-edit',
      'const b = filePath.split("/")',
      'const c = filePath.split("/") // oxlint-disable-line socket/paths-are-normalized-before-match-at-edit',
    ]
    assert.equal(isLintSuppressed(lines, 0), false)
    assert.equal(isLintSuppressed(lines, 2), true)
    assert.equal(isLintSuppressed(lines, 3), true)
  })

  it('hasNearbyNormalizeCall checks 20-line window inclusive', () => {
    const farLines = [
      'normalizePath(filePath)',
      ...Array.from({ length: 21 }, () => 'const noop = 1'),
      'filePath.endsWith("/")',
    ]
    assert.equal(
      hasNearbyNormalizeCall(farLines, farLines.length - 1, 'filePath'),
      false,
    )

    const nearLines = [
      'toUnixPath(filePath)',
      ...Array.from({ length: 19 }, () => 'const noop = 1'),
      'filePath.endsWith("/")',
    ]
    assert.equal(
      hasNearbyNormalizeCall(nearLines, nearLines.length - 1, 'filePath'),
      true,
    )
    assert.equal(
      hasNearbyNormalizeCall(nearLines, nearLines.length - 1, 'otherPath'),
      false,
    )
  })

  it('hasNormalizeAssignment and isPathVarNormalized check assignment provenance', () => {
    const lines = [
      'const clean = normalizePath(raw)',
      ...Array.from({ length: 30 }, () => 'const filler = 1'),
      'clean.startsWith("/")',
    ]
    assert.equal(hasNormalizeAssignment(lines, 'clean'), true)
    assert.equal(hasNormalizeAssignment(lines, 'raw'), false)
    assert.equal(isPathVarNormalized(lines, lines.length - 1, 'clean'), true)
    assert.equal(isPathVarNormalized(lines, lines.length - 1, 'raw'), false)
  })
})

describe('scan', () => {
  it('ignores comments, non-path variables, inline normalize idioms, and lint suppressions', () => {
    const source = [
      '// filePath.split("/")',
      '/* filePath.endsWith("/") */',
      ' * filePath.startsWith("/")',
      'import fs from "node:fs"',
      'const parts = urlText.split("/")',
      'const fixed1 = filePath.replace(/\\\\/g, "/")',
      'const fixed2 = filePath.replaceAll(/[\\/\\\\]/g, "/")',
      '// oxlint-disable-next-line socket/paths-are-normalized-before-match-at-edit',
      'const suppressed1 = filePath.split("/")',
      'const suppressed2 = filePath.includes("/") // oxlint-disable-line socket/paths-are-normalized-before-match-at-edit',
    ].join('\n')

    assert.deepEqual(scan('src/clean.mts', source), [])
  })

  it('tracks path imports, provenance, resets, and normalizations accurately', () => {
    const source = [
      'import path, { join, resolve as res, sep } from "node:path"',
      'import * as nodePath from "node:path"',
      'import { fileURLToPath } from "node:url"',
      'import defaultPath from "path"',
      'const unused = nodePath.join(inputA, "sub", "literal")',
      'const other = otherObj.join(nonPath)',
      'const mapped = customFn(nonPath)',
      'const derived: string = join(root, "x")',
      'const fromUrl = fileURLToPath(metaUrl)',
      'const cleanAssigned: string = normalizePath(rawInput)',
      'let reassignedPath = toUnixPath(rawInput)',
      'normalizePath(nearbyVar)',
      'const ok1 = cleanAssigned.endsWith("/")',
      'const ok2 = nearbyVar.startsWith("/")',
      'reassignedPath = otherRaw',
      'const bad1 = derived.split("/")',
      'const bad2 = fromUrl.includes("/")',
      'const bad3 = inputA.endsWith("/")',
      'const bad4 = reassignedPath.startsWith("/")',
      'const bad5 = defaultPath.sep && paramPath.match(/\\\\/)',
    ].join('\n')

    const findings = scan('src/mixed.mts', source)
    assert.deepEqual(
      findings.map(f => ({ line: f.line, varName: f.varName })),
      [
        { line: 16, varName: 'derived' },
        { line: 17, varName: 'fromUrl' },
        { line: 18, varName: 'inputA' },
        { line: 19, varName: 'reassignedPath' },
        { line: 20, varName: 'paramPath' },
      ],
    )
    assert.equal(findings[0]?.file, 'src/mixed.mts')
    assert.equal(findings[0]?.text, 'const bad1 = derived.split("/")')
  })

  it('handles named-only imports and bare calls without assignment', () => {
    const source = [
      'import { join, } from "node:path"',
      'join(targetArg)',
      'const bad = targetArg.split("/")',
    ].join('\n')

    const findings = scan('src/named.mts', source)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.varName, 'targetArg')
  })
})

describe('main', () => {
  it('wires runMain entrypoint and logs clean message when git ls-files returns non-zero or clean files', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    // Non-zero git status -> empty file list -> clean
    state.spawnSyncImpl = () => ({ status: 1, stdout: '' })
    process.argv = ['node', 'paths-are-normalized-before-match-at-commit.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logWrites, [
      '[paths-are-normalized-before-match-at-commit] all clean — no un-normalized path operations.\n',
    ])
    assert.deepEqual(state.stderrWrites, [])
  })

  it('handles Buffer stdout, skips excluded files/dirs, handles read errors, and honors --quiet', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    writeRepoFile(
      'src/clean.mts',
      'export const x = normalizePath(p).split("/")\n',
    )
    writeRepoFile(
      'src/paths/normalize.mts',
      'export const n = filePath.split("/")\n',
    )
    writeRepoFile(
      'src/paths-are-normalized-before-match-at-commit.mts',
      'export const self = filePath.split("/")\n',
    )
    writeRepoFile(
      'src/tests/fixture.mts',
      'export const f = filePath.split("/")\n',
    )
    writeRepoFile(
      'src/vendor/lib.mts',
      'export const v = filePath.split("/")\n',
    )
    mkdirSync(path.join(tempRepoRoot, 'src/unreadable-dir.mts'), {
      recursive: true,
    })

    state.spawnSyncImpl = () => ({
      status: 0,
      stdout: Buffer.from(
        [
          'src/clean.mts',
          'src/missing.mts',
          'src/paths/normalize.mts',
          'src/paths-are-normalized-before-match-at-commit.mts',
          'src/tests/fixture.mts',
          'src/vendor/lib.mts',
          'src/unreadable-dir.mts',
          'README.md',
          '',
        ].join('\n'),
      ),
    })

    process.argv = [
      'node',
      'paths-are-normalized-before-match-at-commit.mts',
      '--quiet',
    ]
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logWrites, [])
    assert.deepEqual(state.stderrWrites, [])
  })

  it('reports singular and plural findings to stderr with exitCode 1', t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'paths-are-normalized-before-match-at-commit.mts']

    writeRepoFile('src/one.mts', 'const a = filePath.split("/")\n')
    state.spawnSyncImpl = () => ({ status: 0, stdout: 'src/one.mts\n' })
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      state.stderrWrites[0]!,
      /1 un-normalized path operation found:/,
    )
    assert.match(state.stderrWrites[1]!, /src\/one\.mts:1\s+'filePath'/)

    state.stderrWrites = []
    writeRepoFile(
      'src/two.mts',
      'const b = dirPath.endsWith("/")\nconst c = srcPath.startsWith("/")\n',
    )
    state.spawnSyncImpl = () => ({
      status: 0,
      stdout: 'src/one.mts\nsrc/two.mts\n',
    })
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      state.stderrWrites[0]!,
      /3 un-normalized path operations found:/,
    )
  })
})
