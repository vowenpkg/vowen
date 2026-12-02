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

interface HeadersMockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.lockStepHeadersMatch')
const state: HeadersMockState = {
  isMain: true,
  repoRoot: os.tmpdir(),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/lock-step-headers-match.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-headers-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-headers-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-headers-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:lock-step-headers-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lockStepHeadersMatch')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:lock-step-headers-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.lockStepHeadersMatch')].isMain
          }
        `,
      }
    }
    if (url === 'mock:lock-step-headers-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lockStepHeadersMatch')]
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
  bodyEqual,
  collectHeaderDiffs,
  collectLockStepScanFiles,
  extractHeader,
  formatDiff,
  loadConfig,
  main,
  resolveRefPath,
  stripCommentPrefix,
  walk,
} = await import('../../../../.vowen/scripts/check/lock-step-headers-match.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-step-headers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(root: string, rel: string, content: string): string {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return full
}

function writeConfig(
  root: string,
  config: {
    roots: Record<string, string[]>
    scan: string[]
    extensions: string[]
  },
): void {
  writeRepoFile(
    root,
    '.config/repo/lock-step-refs.json',
    JSON.stringify(config, null, 2),
  )
}

describe('lock-step-headers-match', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    state.setRepoRoot?.(os.tmpdir())
  })

  it('registers entrypoint with runMain when imported as main module', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'native')
    assert.match(entry.meta.help ?? '', /--root <dir>/)

    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    process.argv = ['node', 'lock-step-headers-match.mts', '--quiet']
    entry.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('loadConfig returns undefined when absent and parses JSON when present', t => {
    const root = makeTempDir(t)
    assert.equal(loadConfig(root), undefined)

    const cfg = {
      roots: { Go: ['packages/go/src'] },
      scan: ['packages'],
      extensions: ['.ts', '.go'],
    }
    writeConfig(root, cfg)
    assert.deepEqual(loadConfig(root), cfg)
  })

  it('walk skips missing dirs, SKIP_DIRS, broken symlinks, and non-matching extensions', t => {
    const root = makeTempDir(t)
    assert.deepEqual(walk(path.join(root, 'missing'), ['.ts']), [])

    const kept = writeRepoFile(root, 'src/nested/a.ts', '// a\n')
    writeRepoFile(root, 'src/ignored.md', '# doc\n')
    writeRepoFile(root, 'src/node_modules/skip.ts', '// skip\n')
    writeRepoFile(root, 'src/.git/skip.ts', '// skip\n')
    symlinkSync(
      path.join(root, 'does-not-exist'),
      path.join(root, 'src/broken.ts'),
    )

    assert.deepEqual(walk(path.join(root, 'src'), ['.ts']), [kept])
  })

  it('stripCommentPrefix handles empty, spaced, unspaced, and non-comment lines', () => {
    assert.equal(stripCommentPrefix('//'), '')
    assert.equal(stripCommentPrefix('   //'), '')
    assert.equal(stripCommentPrefix('  // hello world'), 'hello world')
    assert.equal(stripCommentPrefix('//tight'), 'tight')
    assert.equal(stripCommentPrefix('not a comment'), '')
  })

  it('extractHeader handles unreadable files, missing markers, and valid blocks', t => {
    const root = makeTempDir(t)
    assert.equal(extractHeader(path.join(root, 'missing.ts')), undefined)

    const noBegin = writeRepoFile(root, 'no-begin.ts', '// plain file\n')
    assert.equal(extractHeader(noBegin), undefined)

    const noEnd = writeRepoFile(
      root,
      'no-end.ts',
      '// BEGIN LOCK-STEP HEADER\n// body\n',
    )
    assert.equal(extractHeader(noEnd), undefined)

    const valid = writeRepoFile(
      root,
      'valid.ts',
      [
        '// preamble',
        '// BEGIN LOCK-STEP HEADER',
        '// Contract line',
        '//',
        '// Lock-step with Go: src/a.go',
        '// Lock-step with C++: src/a.cpp',
        '// END LOCK-STEP HEADER',
      ].join('\r\n'),
    )
    assert.deepEqual(extractHeader(valid), {
      file: valid,
      bodyLines: [
        'Contract line',
        '',
        'Lock-step with Go: src/a.go',
        'Lock-step with C++: src/a.cpp',
      ],
      withRefs: [
        { lang: 'Go', refPath: 'src/a.go' },
        { lang: 'C++', refPath: 'src/a.cpp' },
      ],
    })
  })

  it('resolveRefPath checks roots and repo-relative or lang-relative paths', t => {
    const root = makeTempDir(t)
    const config = {
      roots: { Go: ['lang/go'], Rust: ['lang/rust'] },
      scan: ['lang'],
      extensions: ['.ts', '.go', '.rs'],
    }
    const repoRel = writeRepoFile(root, 'shared/util.go', '// util\n')
    const rootRel = writeRepoFile(root, 'lang/rust/src/lib.rs', '// lib\n')

    assert.equal(resolveRefPath(config, root, 'Zig', 'a.zig'), undefined)
    assert.equal(resolveRefPath(config, root, 'Go', 'shared/util.go'), repoRel)
    assert.equal(resolveRefPath(config, root, 'Rust', 'src/lib.rs'), rootRel)
    assert.equal(resolveRefPath(config, root, 'Go', 'missing.go'), undefined)
  })

  it('bodyEqual compares length and line-by-line contents', () => {
    assert.equal(bodyEqual(['a', 'b'], ['a']), false)
    assert.equal(bodyEqual(['a', 'b'], ['a', 'c']), false)
    assert.equal(bodyEqual(['a', 'b'], ['a', 'b']), true)
  })

  it('formatDiff renders peer-not-found, peer-missing-header, and body-mismatch', () => {
    const root = '/repo'
    const missingText = formatDiff(
      {
        canonical: '/repo/a.ts',
        peer: '/repo/b.go',
        lang: 'Go',
        canonicalBody: ['x'],
        peerBody: [],
        reason: 'peer-not-found',
      },
      root,
    )
    assert.match(missingText, /a\.ts \(canonical\) ↔ b\.go \(Go peer\):/)
    assert.match(missingText, /peer path doesn't exist on disk: b\.go/)

    const missingHeaderText = formatDiff(
      {
        canonical: '/repo/a.ts',
        peer: '/repo/b.go',
        lang: 'Go',
        canonicalBody: ['x'],
        peerBody: [],
        reason: 'peer-missing-header',
      },
      root,
    )
    assert.match(
      missingHeaderText,
      /peer is missing its BEGIN LOCK-STEP HEADER block/,
    )

    const mismatchText = formatDiff(
      {
        canonical: '/repo/a.ts',
        peer: '/repo/b.go',
        lang: 'Go',
        canonicalBody: ['line 1'],
        peerBody: ['line 2'],
        reason: 'body-mismatch',
      },
      root,
    )
    assert.match(mismatchText, /canonical header body:\n {4}\| line 1/)
    assert.match(mismatchText, /peer header body:\n {4}\| line 2/)
  })

  it('collectLockStepScanFiles skips missing scan dirs and walks existing ones', t => {
    const root = makeTempDir(t)
    const file = writeRepoFile(root, 'packages/ts/a.ts', '// a\n')
    const config = {
      roots: { TS: ['packages/ts'] },
      scan: ['packages/absent', 'packages/ts'],
      extensions: ['.ts'],
    }
    assert.deepEqual(collectLockStepScanFiles(config, root), [file])
  })

  it('collectHeaderDiffs records peer-not-found, peer-missing-header, body-mismatch, and clean matches', t => {
    const root = makeTempDir(t)
    const config = {
      roots: {
        TS: ['lang/ts'],
        Go: ['lang/go'],
        Rust: ['lang/rust'],
        'C++': ['lang/cpp'],
      },
      scan: ['lang'],
      extensions: ['.ts', '.go', '.rs', '.cpp'],
    }

    const sharedHeader = [
      '// BEGIN LOCK-STEP HEADER',
      '// Parser Contract',
      '// Lock-step with Go: ok.go',
      '// Lock-step with Rust: no-header.rs',
      '// Lock-step with C++: mismatch.cpp',
      '// Lock-step with Go: missing.go',
      '// END LOCK-STEP HEADER',
    ].join('\n')

    const canonical = writeRepoFile(root, 'lang/ts/canon.ts', sharedHeader)
    const portOnly = writeRepoFile(root, 'lang/go/ok.go', sharedHeader)
    writeRepoFile(root, 'lang/rust/no-header.rs', '// no markers\n')
    writeRepoFile(
      root,
      'lang/cpp/mismatch.cpp',
      [
        '// BEGIN LOCK-STEP HEADER',
        '// Drifted Contract',
        '// END LOCK-STEP HEADER',
      ].join('\n'),
    )
    const plain = writeRepoFile(root, 'lang/ts/plain.ts', '// plain\n')

    const scan = collectHeaderDiffs(config, root, [canonical, portOnly, plain])
    assert.equal(scan.canonicalCount, 2)
    assert.equal(scan.diffs.length, 6)
    assert.deepEqual(
      scan.diffs.slice(0, 3).map(d => d.reason),
      ['peer-missing-header', 'body-mismatch', 'peer-not-found'],
    )
  })

  it('main handles absent config, invalid config, clean runs, and diffs with --json/--quiet/--root', t => {
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    // 1. Config absent without --quiet (uses mocked REPO_ROOT fallback)
    const emptyRoot = makeTempDir(t)
    state.setRepoRoot?.(emptyRoot)
    process.argv = ['node', 'lock-step-headers-match.mts']
    main()
    assert.match(stdoutChunks.join(''), /opt-in gate disabled, exiting clean/)
    assert.equal(process.exitCode, undefined)

    // 2. Invalid JSON config -> stderr + exitCode 2
    stdoutChunks.length = 0
    stderrChunks.length = 0
    const badRoot = makeTempDir(t)
    writeRepoFile(badRoot, '.config/repo/lock-step-refs.json', '{bad json')
    process.argv = ['node', 'lock-step-headers-match.mts', '--root', badRoot]
    main()
    assert.equal(process.exitCode, 2)
    assert.match(stderrChunks.join(''), /check-lock-step-headers-match:/)

    // 3. Clean repo without --quiet, then with --quiet, then with --json
    process.exitCode = undefined
    stdoutChunks.length = 0
    stderrChunks.length = 0
    const cleanRoot = makeTempDir(t)
    writeConfig(cleanRoot, {
      roots: { TS: ['src/ts'], Go: ['src/go'] },
      scan: ['src'],
      extensions: ['.ts', '.go'],
    })
    const cleanHeader = [
      '// BEGIN LOCK-STEP HEADER',
      '// Contract',
      '// Lock-step with Go: impl.go',
      '// END LOCK-STEP HEADER',
    ].join('\n')
    writeRepoFile(cleanRoot, 'src/ts/impl.ts', cleanHeader)
    writeRepoFile(
      cleanRoot,
      'src/go/impl.go',
      [
        '// BEGIN LOCK-STEP HEADER',
        '// Contract',
        '// Lock-step with Go: impl.go',
        '// END LOCK-STEP HEADER',
      ].join('\n'),
    )

    process.argv = ['node', 'lock-step-headers-match.mts', '--root', cleanRoot]
    main()
    assert.equal(process.exitCode, undefined)
    assert.match(
      stdoutChunks.join(''),
      /validated 2 canonical header\(s\) — clean/,
    )

    stdoutChunks.length = 0
    process.argv = [
      'node',
      'lock-step-headers-match.mts',
      '--root',
      cleanRoot,
      '--quiet',
    ]
    main()
    assert.equal(stdoutChunks.length, 0)

    stdoutChunks.length = 0
    process.argv = [
      'node',
      'lock-step-headers-match.mts',
      '--root',
      cleanRoot,
      '--json',
    ]
    main()
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), [])

    // 4. Diffs in text mode and --json mode -> exitCode 1
    const diffRoot = makeTempDir(t)
    writeConfig(diffRoot, {
      roots: { TS: ['src/ts'], Go: ['src/go'] },
      scan: ['src'],
      extensions: ['.ts', '.go'],
    })
    writeRepoFile(
      diffRoot,
      'src/ts/a.ts',
      [
        '// BEGIN LOCK-STEP HEADER',
        '// Contract A',
        '// Lock-step with Go: b.go',
        '// END LOCK-STEP HEADER',
      ].join('\n'),
    )
    writeRepoFile(
      diffRoot,
      'src/go/b.go',
      [
        '// BEGIN LOCK-STEP HEADER',
        '// Contract B',
        '// END LOCK-STEP HEADER',
      ].join('\n'),
    )

    stderrChunks.length = 0
    process.exitCode = undefined
    process.argv = ['node', 'lock-step-headers-match.mts', '--root', diffRoot]
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      stderrChunks.join(''),
      /1 quadruplet diff\(s\) across 1 canonical header\(s\)/,
    )
    assert.match(stderrChunks.join(''), /canonical header body:/)

    stdoutChunks.length = 0
    stderrChunks.length = 0
    process.exitCode = undefined
    process.argv = [
      'node',
      'lock-step-headers-match.mts',
      '--root',
      diffRoot,
      '--json',
    ]
    main()
    assert.equal(process.exitCode, 1)
    const parsedDiffs = JSON.parse(stdoutChunks.join('')) as Array<{
      canonical: string
      peer: string
      lang: string
      reason: string
    }>
    assert.equal(parsedDiffs.length, 1)
    assert.equal(parsedDiffs[0]!.canonical, 'src/ts/a.ts')
    assert.equal(parsedDiffs[0]!.peer, 'src/go/b.go')
    assert.equal(parsedDiffs[0]!.lang, 'Go')
    assert.equal(parsedDiffs[0]!.reason, 'body-mismatch')
  })
})
