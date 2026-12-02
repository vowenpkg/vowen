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
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface DoctrineMockState {
  fails: string[]
  isMain: boolean
  manifestExists: boolean
  manifestRows: Array<{
    local?: string | undefined
    local_area?: string | undefined
    local_impl?: string | undefined
  }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.nativeSourcesDoctrineClean')
const state: DoctrineMockState = {
  fails: [],
  isMain: true,
  manifestExists: false,
  manifestRows: [],
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/native-sources-are-doctrine-clean.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:doctrine-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:doctrine-output' }
      }
      if (specifier === '../lockstep/manifest.mts') {
        return { shortCircuit: true, url: 'mock:doctrine-manifest' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:doctrine-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:doctrine-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:doctrine-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeSourcesDoctrineClean')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:doctrine-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeSourcesDoctrineClean')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:doctrine-manifest') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const s = globalThis[Symbol.for('vowen.test.nativeSourcesDoctrineClean')]
          export function resolveManifestRoot(repoRoot) {
            return path.join(repoRoot, 'lockstep.json')
          }
          export function loadManifestTree() {
            return { merged: { rows: s.manifestRows } }
          }
        `,
      }
    }
    if (url === 'mock:doctrine-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.nativeSourcesDoctrineClean')].isMain
          }
        `,
      }
    }
    if (url === 'mock:doctrine-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeSourcesDoctrineClean')]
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
  hasLineCapPragma,
  isCorpusPath,
  isGeneratedSource,
  isUnderAny,
  isVendoredOverlayPath,
  lockstepPortRoots,
  maskStringLiterals,
  runCheck,
  scanSource,
} =
  await import('../../../../.vowen/scripts/check/native-sources-are-doctrine-clean.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-doctrine-'))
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

afterEach(() => {
  state.fails = []
  state.manifestRows = []
})

describe('native-sources-are-doctrine-clean', () => {
  it('registers entrypoint with runMain when loaded as main module', t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.equal(state.runMainCalls[0]?.fn(), 0)
  })

  it('hasLineCapPragma requires pragma with reason in first 10 lines', () => {
    assert.equal(
      hasLineCapPragma([
        '// doctrine: allow max-file-lines -- mirrors upstream node',
      ]),
      true,
    )
    assert.equal(hasLineCapPragma(['// doctrine: allow max-file-lines']), false)
    const late = [
      ...Array.from({ length: 10 }, () => '// line'),
      '// doctrine: allow max-file-lines -- too late',
    ]
    assert.equal(hasLineCapPragma(late), false)
  })

  it('isGeneratedSource detects generated markers in first 5 lines', () => {
    assert.equal(isGeneratedSource(['// @generated by tool']), true)
    assert.equal(isGeneratedSource(['// Auto-Generated file']), true)
    assert.equal(isGeneratedSource(['// DO NOT HAND-EDIT']), true)
    const late = [
      ...Array.from({ length: 5 }, () => '// line'),
      '// @generated',
    ]
    assert.equal(isGeneratedSource(late), false)
  })

  it('recognizes vendored overlays, corpus paths, and root prefixes', () => {
    assert.equal(
      isVendoredOverlayPath('pkg/source-patched/deps/foo/bar.c'),
      true,
    )
    assert.equal(isVendoredOverlayPath('pkg/src/bar.c'), false)

    assert.equal(isCorpusPath('crates/foo/testdata/case.rs'), true)
    assert.equal(isCorpusPath('crates/foo/src/lib.rs'), false)

    assert.equal(isUnderAny('ports/zlib', ['ports/zlib/']), true)
    assert.equal(isUnderAny('ports/zlib/inflate.c', ['ports/zlib/']), true)
    assert.equal(isUnderAny('ports/zlib2/inflate.c', ['ports/zlib']), false)
  })

  it('maskStringLiterals masks quote, char, raw backtick, escaped, and unterminated literals', () => {
    assert.equal(
      maskStringLiterals('const s = "hello \\"✅\\""; // ❌'),
      'const s = "..........."; // ❌',
    )
    assert.equal(
      maskStringLiterals("let c = '\\''; let r = `a\\`b; // ok"),
      "let c = '..'; let r = `..`b; // ok",
    )
    assert.equal(
      maskStringLiterals('let open = "unterminated 🚀'),
      'let open = "...............',
    )
  })

  it('scanSource enforces line cap, emoji, and personal path rules with documented exemptions', () => {
    // Vendored overlay is completely skipped even with violations.
    assert.deepEqual(
      scanSource('build/source-patched/deps/lib/a.c', '// ✅ /Users/alice/x\n'),
      [],
    )

    const longBody = Array.from({ length: 1001 }, () => 'int x = 1;').join('\n')
    const lineViolations = scanSource('src/big.c', longBody)
    assert.equal(lineViolations.length, 1)
    assert.equal(lineViolations[0]?.rule, 'max-file-lines')

    // Exempt via portRoots, pragma, or generated marker.
    assert.deepEqual(
      scanSource('port/big.c', longBody, { portRoots: ['port'] }),
      [],
    )
    assert.deepEqual(
      scanSource(
        'src/big.c',
        `// doctrine: allow max-file-lines -- single compilation unit\n${longBody}`,
      ),
      [],
    )
    assert.deepEqual(scanSource('src/gen.c', `// @generated\n${longBody}`), [])

    // Emoji: flagged in comments, ignored in string literals, ignored with U+XXXX, ignored in corpus.
    const emojiText = [
      'const char* s = "✅";',
      '// ⚠ = U+26A0 warning symbol',
      '// 🚀 ready to ship',
      'const char* p = "/Users/devuser/proj/file.rs";',
    ].join('\n')
    const findings = scanSource('src/main.rs', emojiText)
    assert.equal(findings.length, 2)
    assert.equal(findings[0]?.rule, 'no-status-emoji')
    assert.equal(findings[0]?.line, 3)
    assert.equal(findings[1]?.rule, 'personal-path-placeholders')
    assert.equal(findings[1]?.line, 4)

    // Corpus exempts emoji, still checks personal path.
    const corpusFindings = scanSource(
      'tests/fixtures/sample.go',
      '// 🚀\nconst p = "/home/runner/work"\n',
    )
    assert.equal(corpusFindings.length, 1)
    assert.equal(corpusFindings[0]?.rule, 'personal-path-placeholders')
  })

  it('lockstepPortRoots returns sorted deduplicated roots when manifest exists and [] when absent', t => {
    const repo = makeTempDir(t)
    assert.deepEqual(lockstepPortRoots(repo), [])

    writeRepoFile(repo, 'lockstep.json', '{}')
    state.manifestRows = [
      { local: 'ports/b/', local_area: 'ports/a', local_impl: '' },
      { local: 'ports/a/', local_impl: 'ports/c/sub/' },
    ]
    assert.deepEqual(lockstepPortRoots(repo), [
      'ports/a',
      'ports/b',
      'ports/c/sub',
    ])
  })

  it('runCheck walks native sources, handles symlinks and skipped dirs, and reports clean vs dirty', t => {
    const repo = makeTempDir(t)
    writeRepoFile(repo, 'src/clean.rs', 'fn main() {}\n')
    writeRepoFile(repo, 'src/readme.txt', '// 🚀 /Users/alice/ignored\n')
    writeRepoFile(repo, 'target/debug/gen.rs', '// 🚀 /Users/alice/ignored\n')
    writeRepoFile(
      repo,
      '.claude/worktrees/feat/src/bad.rs',
      '// 🚀 /Users/alice/ignored\n',
    )

    // Symlinked directory, symlinked file, and dangling symlink.
    const linkedTargetDir = makeTempDir(t)
    writeRepoFile(linkedTargetDir, 'sub/ok.go', 'package sub\n')
    writeRepoFile(linkedTargetDir, 'outside.hpp', '#pragma once\n')
    symlinkSync(
      path.join(linkedTargetDir, 'sub'),
      path.join(repo, 'linked-dir'),
    )
    symlinkSync(
      path.join(linkedTargetDir, 'outside.hpp'),
      path.join(repo, 'src/linked.hpp'),
    )
    symlinkSync(
      path.join(repo, 'nonexistent.rs'),
      path.join(repo, 'src/dangling.rs'),
    )

    assert.equal(runCheck(repo), 0)
    assert.equal(state.fails.length, 0)

    // Introduce a violation in a real native source file.
    writeRepoFile(repo, 'src/bad.cpp', '// ❌ broken\n')
    assert.equal(runCheck(repo), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /1 violation\(s\)/)
    assert.match(state.fails[0]!, /no-status-emoji/)
  })
})
